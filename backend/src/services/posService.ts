import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { AppError } from '../middleware/errorHandler';
import { randomUUID } from 'node:crypto';
import { calculateSaleAmounts, currency, validateTender } from '../utils/money';
import { assertResourceCapacity } from '../middleware/usage';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PosProduct {
  id: string;
  name: string;
  sku: string | null;
  categoryName: string;
  basePrice: number;
  image: string | null;
  garmentType: string;
  printMethod: string;
  priceTiers: Array<{ minQty: number; price: number }> | null;
  sizeUpcharges: Array<{ size: string; upcharge: number }> | null;
}

export interface SaleItem {
  productId: string;
  quantity: number;
  unitPrice: number;
}

export type PaymentMethod = 'CASH' | 'CARD' | 'SPLIT';

export interface Discount {
  type: 'FLAT' | 'PERCENT';
  value: number;
}

export interface CompleteSaleInput {
  orgId: string;
  userId: string;
  items: SaleItem[];
  paymentMethod: PaymentMethod;
  amountTendered: number;
  discount: Discount;
  shippingAmount?: number;
  paymentReference?: string;
  cardAmount?: number;
  allowPriceOverride?: boolean;
}

export interface SaleResult {
  order: {
    id: string;
    orderNumber: string;
    status: string;
    subtotal: number;
    taxAmount: number;
    discountAmount: number;
    shippingAmount: number;
    total: number;
    notes: string | null;
    createdAt: Date;
    items: Array<{
      id: string;
      productType: string;
      quantity: number;
      unitPrice: number;
      lineTotal: number;
    }>;
  };
  changeDue: number;
  taxAmount: number;
}

export interface SaleHistoryResult {
  data: Array<{
    id: string;
    orderNumber: string;
    status: string;
    total: number;
    notes: string | null;
    createdAt: Date;
    items: Array<{
      id: string;
      productType: string;
      quantity: number;
      unitPrice: number;
      lineTotal: number;
    }>;
  }>;
  total: number;
  limit: number;
  offset: number;
}

// ─── Walk-In Customer Sentinel ────────────────────────────────────────────────

/**
 * Returns (or creates) a walk-in customer for the given org.
 * The Order schema requires a customerId, so POS sales use a sentinel record.
 */
async function getOrCreateWalkInCustomer(orgId: string, tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]): Promise<string> {
  const WALKIN_EMAIL = '__walkin__@pos.internal';

  const existing = await tx.customer.findUnique({
    where: { email_organizationId: { email: WALKIN_EMAIL, organizationId: orgId } },
    select: { id: true },
  });

  if (existing) return existing.id;

  const created = await tx.customer.create({
    data: {
      firstName: 'Walk-In',
      lastName: 'Customer',
      email: WALKIN_EMAIL,
      organizationId: orgId,
    },
    select: { id: true },
  });

  return created.id;
}

// ─── getProducts ──────────────────────────────────────────────────────────────

export async function getProducts(
  orgId: string,
  search?: string,
  category?: string,
): Promise<PosProduct[]> {
  const items = await prisma.product.findMany({
    where: {
      organizationId: orgId,
      isActive: true,
      ...(category ? { category: { name: { contains: category, mode: 'insensitive' } } } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { sku: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      name: true,
      sku: true,
      basePrice: true,
      image: true,
      garmentType: true,
      printMethod: true,
      priceTiers: true,
      sizeUpcharges: true,
      category: { select: { name: true } },
    },
    orderBy: { name: 'asc' },
  });

  // Fetch primary images from the image management system (one extra query)
  const productIds = items.map((p) => p.id);
  const primaryImages = await prisma.image.findMany({
    where: {
      organizationId: orgId,
      entityType: 'product',
      entityId: { in: productIds },
      isPrimary: true,
    },
    select: { entityId: true, url: true, thumbnailUrl: true },
  });
  const imageMap = new Map(primaryImages.map((img) => [img.entityId, img.thumbnailUrl ?? img.url]));

  return items.map((item) => ({
    id: item.id,
    name: item.name,
    sku: item.sku ?? null,
    categoryName: item.category.name,
    basePrice: Number(item.basePrice),
    image: imageMap.get(item.id) ?? item.image ?? null,
    garmentType: item.garmentType,
    printMethod: item.printMethod,
    priceTiers: item.priceTiers as Array<{ minQty: number; price: number }> | null,
    sizeUpcharges: item.sizeUpcharges as Array<{ size: string; upcharge: number }> | null,
  }));
}

// ─── completeSale ─────────────────────────────────────────────────────────────

export async function completeSale(input: CompleteSaleInput): Promise<SaleResult> {
  const { orgId, userId, items, paymentMethod, amountTendered, discount, shippingAmount = 0 } = input;

  if (items.length === 0) {
    throw new AppError(400, 'Sale must have at least one item', 'EMPTY_SALE');
  }

  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { taxRate: true },
  });

  const taxRate = org?.taxRate ? Number(org.taxRate) : 0;

  const { subtotal, discountAmount, taxAmount, shippingAmount: customerShipping, total } = calculateSaleAmounts(items, discount, taxRate, shippingAmount);
  const changeDue = validateTender(paymentMethod, total, amountTendered, input.paymentReference, input.cardAmount);
  const orderNumber = `POS-${randomUUID()}`;

  const order = await prisma.$transaction(async (tx) => {
    await assertResourceCapacity(tx, orgId, 'orders');
    const walkInCustomerId = await getOrCreateWalkInCustomer(orgId, tx);

    // Verify all products belong to org and are active
    const productNames: Record<string, string> = {};
    for (const saleItem of items) {
      if (saleItem.quantity <= 0) {
        throw new AppError(400, 'Item quantity must be positive', 'INVALID_QUANTITY');
      }

      const product = await tx.product.findUnique({
        where: { id: saleItem.productId },
        select: { id: true, organizationId: true, name: true, isActive: true, basePrice: true },
      });

      if (!product || product.organizationId !== orgId || !product.isActive) {
        throw new AppError(404, `Product ${saleItem.productId} not found`, 'PRODUCT_NOT_FOUND');
      }

      if (currency(saleItem.unitPrice) !== currency(product.basePrice) && !input.allowPriceOverride) {
        throw new AppError(409, 'Product price changed. Refresh the cart or request an authorized price override.', 'PRICE_MISMATCH');
      }

      productNames[saleItem.productId] = product.name;
    }

    // Create order
    const created = await tx.order.create({
      data: {
        orderNumber,
        organizationId: orgId,
        customerId: walkInCustomerId,
        status: 'COMPLETED',
        priority: 'NORMAL',
        subtotal,
        taxAmount,
        discount: discountAmount,
        shippingAmount: customerShipping,
        total,
        notes: `POS walk-in sale | Payment: ${paymentMethod}`,
        paymentMethod,
        paymentReference: paymentMethod === 'CASH' ? null : input.paymentReference?.trim(),
        cardAmount: paymentMethod === 'CARD' ? total : paymentMethod === 'SPLIT' ? currency(input.cardAmount!) : 0,
        amountTendered: currency(amountTendered),
        items: {
          create: items.map((saleItem) => ({
            productType: productNames[saleItem.productId] ?? 'POS Item',
            quantity: saleItem.quantity,
            unitPrice: currency(saleItem.unitPrice),
            lineTotal: currency(saleItem.quantity * currency(saleItem.unitPrice)),
            organizationId: orgId,
          })),
        },
      },
      include: {
        items: {
          select: {
            id: true,
            productType: true,
            quantity: true,
            unitPrice: true,
            lineTotal: true,
          },
        },
      },
    });

    await tx.activityLog.create({
      data: {
        action: 'CREATED',
        entityType: 'Order',
        entityId: created.id,
        entityLabel: orderNumber,
        description: `POS sale ${orderNumber} completed. Total: ${total.toFixed(2)}`,
        metadata: { paymentMethod, amountTendered, cardAmount: input.cardAmount ?? 0, priceOverrideAuthorized: input.allowPriceOverride ?? false },
        performedBy: userId,
        organizationId: orgId,
      },
    });

    return created;
  });

  logger.info('POS sale completed', { orderNumber, orgId, userId, total });

  return {
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      subtotal,
      taxAmount,
      discountAmount,
      shippingAmount: customerShipping,
      total,
      notes: order.notes,
      createdAt: order.createdAt,
      items: order.items.map((item) => ({
        id: item.id,
        productType: item.productType,
        quantity: item.quantity,
        unitPrice: Number(item.unitPrice),
        lineTotal: Number(item.lineTotal),
      })),
    },
    changeDue,
    taxAmount,
  };
}

// ─── getSaleHistory ───────────────────────────────────────────────────────────

export async function getSaleHistory(
  orgId: string,
  limit = 25,
  offset = 0,
): Promise<SaleHistoryResult> {
  const where = {
    organizationId: orgId,
    orderNumber: { startsWith: 'POS-' },
  };

  const [orders, total] = await prisma.$transaction([
    prisma.order.findMany({
      where,
      skip: offset,
      take: limit,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        total: true,
        notes: true,
        createdAt: true,
        items: {
          select: {
            id: true,
            productType: true,
            quantity: true,
            unitPrice: true,
            lineTotal: true,
          },
        },
      },
    }),
    prisma.order.count({ where }),
  ]);

  return {
    data: orders.map((order) => ({
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      total: Number(order.total),
      notes: order.notes,
      createdAt: order.createdAt,
      items: order.items.map((item) => ({
        id: item.id,
        productType: item.productType,
        quantity: item.quantity,
        unitPrice: Number(item.unitPrice),
        lineTotal: Number(item.lineTotal),
      })),
    })),
    total,
    limit,
    offset,
  };
}
