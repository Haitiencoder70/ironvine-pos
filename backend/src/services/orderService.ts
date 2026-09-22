import { Prisma, Order, OrderStatus, OrderItem, OrderPriority, StockMovementType } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { emitToOrg } from '../lib/socket';
import { getCurrentOrganizationId } from '../utils/tenantContext';
import { AppError } from '../middleware/errorHandler';
import { generateOrderNumber } from '../utils/generators';
import { calculateSaleAmounts, currency } from '../utils/money';
import { assertResourceCapacity } from '../middleware/usage';
import { sendOrderStatusEmail, sendOrderReadySMS } from './notificationService';
import type {
  CreateOrderInput,
  UpdateOrderStatusInput,
  GetOrdersInput,
  UseMaterialsInput,
  PaginatedResult,
} from '../types/services';

// ─── Workflow ─────────────────────────────────────────────────────────────────

const ORDER_WORKFLOW: OrderStatus[] = [
  'QUOTE',
  'PENDING_APPROVAL',
  'APPROVED',
  'MATERIALS_ORDERED',
  'MATERIALS_RECEIVED',
  'IN_PRODUCTION',
  'QUALITY_CHECK',
  'READY_TO_SHIP',
  'SHIPPED',
  'DELIVERED',
  'COMPLETED',
];

const TERMINAL_STATUSES: OrderStatus[] = ['COMPLETED', 'CANCELLED'];

const VALID_TRANSITIONS: Partial<Record<OrderStatus, OrderStatus[]>> = {
  QUOTE: ['PENDING_APPROVAL', 'APPROVED', 'CANCELLED'],
  PENDING_APPROVAL: ['APPROVED', 'CANCELLED', 'ON_HOLD'],
  APPROVED: ['MATERIALS_ORDERED', 'CANCELLED', 'ON_HOLD'],
  MATERIALS_ORDERED: ['MATERIALS_RECEIVED', 'CANCELLED', 'ON_HOLD'],
  MATERIALS_RECEIVED: ['IN_PRODUCTION', 'CANCELLED', 'ON_HOLD'],
  IN_PRODUCTION: ['QUALITY_CHECK', 'CANCELLED', 'ON_HOLD'],
  QUALITY_CHECK: ['READY_TO_SHIP', 'IN_PRODUCTION', 'CANCELLED', 'ON_HOLD'],
  READY_TO_SHIP: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['DELIVERED'],
  DELIVERED: ['COMPLETED'],
  ON_HOLD: ['APPROVED', 'MATERIALS_ORDERED', 'IN_PRODUCTION', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

// ─── Create ───────────────────────────────────────────────────────────────────

export async function createOrder(input: CreateOrderInput): Promise<Order & { items: OrderItem[] }> {
  const {
    organizationId,
    customerId,
    orderNumberPrefix = 'ORD',
    priority = 'NORMAL',
    dueDate,
    notes,
    internalNotes,
    designNotes,
    designFiles = [],
    shippingAmount = 0,
    items,
    performedBy,
  } = input;

  // Verify customer belongs to org
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { id: true, organizationId: true },
  });

  if (!customer || customer.organizationId !== organizationId) {
    throw new AppError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }

  if (items.length === 0) {
    throw new AppError(400, 'Order must have at least one item', 'EMPTY_ORDER');
  }

  // Note: sequence number is reserved before the transaction. Gaps can occur on rollback.
  // This is intentional — gaps in order numbers are acceptable and expected.
  const orderNumber = await generateOrderNumber(organizationId, orderNumberPrefix);

  // Calculate totals

  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { taxRate: true },
  });

  const taxRate = org?.taxRate ? Number(org.taxRate) : 0;
  const { subtotal, taxAmount, total, shippingAmount: customerShipping } = calculateSaleAmounts(items, { type: 'FLAT', value: 0 }, taxRate, shippingAmount);

  const order = await prisma.$transaction(async (tx) => {
    await assertResourceCapacity(tx, organizationId, 'orders');
    // Validate all required-material inventory links belong to this org
    const matInventoryIds = items
      .flatMap(i => i.requiredMaterials ?? [])
      .map(m => m.inventoryItemId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);

    if (matInventoryIds.length > 0) {
      const count = await tx.inventoryItem.count({
        where: { id: { in: matInventoryIds }, organizationId },
      });
      if (count !== new Set(matInventoryIds).size) {
        throw new AppError(400, 'One or more inventory items not found', 'INVALID_INVENTORY_ITEM');
      }
    }

    const created = await tx.order.create({
      data: {
        orderNumber,
        organizationId,
        customerId,
        priority,
        status: 'QUOTE',
        dueDate,
        notes,
        internalNotes,
        designNotes,
        designFiles,
        subtotal,
        taxAmount,
        shippingAmount: customerShipping,
        total,
        items: {
          create: items.map((item) => ({
            productType: item.productType,
            attributes: item.attributes ?? {},
            quantity: item.quantity,
            unitPrice: currency(item.unitPrice),
            lineTotal: currency(new Prisma.Decimal(currency(item.unitPrice)).times(item.quantity)),
            printMethod: item.printMethod,
            printLocations: item.printLocations ?? [],
            description: item.description,
            organizationId,
            ...(item.requiredMaterials && item.requiredMaterials.length > 0
              ? {
                  requiredMaterials: {
                    create: item.requiredMaterials.map((mat) => ({
                      inventoryItemId: mat.inventoryItemId,
                      description: mat.description,
                      quantityRequired: mat.quantityRequired,
                      quantityUnit: mat.quantityUnit ?? 'units',
                      organizationId,
                      attributes: {
                        ...(mat.materialCategory ? { materialCategory: mat.materialCategory } : {}),
                        ...(typeof mat.unitCost === 'number' ? { unitCost: mat.unitCost } : {}),
                      },
                    })),
                  },
                }
              : {}),
          })),
        },
      },
      include: { items: true },
    });

    await tx.orderStatusHistory.create({
      data: {
        orderId: created.id,
        fromStatus: null,
        toStatus: 'QUOTE',
        changedBy: performedBy,
        notes: 'Order created',
        organizationId,
      },
    });

    await tx.activityLog.create({
      data: {
        action: 'CREATED',
        entityType: 'Order',
        entityId: created.id,
        entityLabel: orderNumber,
        description: `Order ${orderNumber} created`,
        performedBy,
        organizationId,
      },
    });

    return created;
  }) as Order & { items: OrderItem[] };

  logger.info('Order created', { orderId: order.id, orderNumber: order.orderNumber, organizationId });
  emitToOrg(getCurrentOrganizationId(), 'order:created', order);
  return order;
}

// ─── Status Updates ───────────────────────────────────────────────────────────

export async function updateOrderStatus(input: UpdateOrderStatusInput): Promise<Order> {
  const { organizationId, orderId, newStatus, notes, performedBy } = input;

  const { order: updated, prevStatus, prevOrderNumber, prevCustomer } = await prisma.$transaction(async (tx) => {
    // Lock the row so two concurrent requests cannot both pass transition validation
    const [locked] = await tx.$queryRaw<Array<{
      id: string;
      organizationId: string;
      status: string;
      orderNumber: string;
    }>>`
      SELECT id, "organizationId", status::text, "orderNumber"
      FROM orders
      WHERE id = ${orderId}
      FOR UPDATE
    `;

    if (!locked || locked.organizationId !== organizationId) {
      throw new AppError(404, 'Order not found', 'ORDER_NOT_FOUND');
    }

    const currentStatus = locked.status as OrderStatus;
    const allowedNext = VALID_TRANSITIONS[currentStatus] ?? [];
    if (!allowedNext.includes(newStatus)) {
      throw new AppError(
        400,
        `Cannot transition order from ${currentStatus} to ${newStatus}`,
        'INVALID_STATUS_TRANSITION',
      );
    }

    if (newStatus === 'MATERIALS_RECEIVED' || newStatus === 'IN_PRODUCTION') {
      const [requiredCount, unfulfilledCount] = await Promise.all([
        tx.requiredMaterial.count({
          where: { organizationId, orderItem: { orderId } },
        }),
        tx.requiredMaterial.count({
          where: {
            organizationId,
            isFulfilled: false,
            orderItem: { orderId },
          },
        }),
      ]);

      if (requiredCount > 0 && unfulfilledCount > 0) {
        throw new AppError(
          400,
          newStatus === 'MATERIALS_RECEIVED'
            ? 'Receive all required materials before marking materials received.'
            : 'All required materials must be received before production can start.',
          'MATERIALS_NOT_FULFILLED',
        );
      }
    }

    if (newStatus === 'QUALITY_CHECK') {
      const [requiredMaterials, materialUsage] = await Promise.all([
        tx.requiredMaterial.findMany({
          where: { organizationId, orderItem: { orderId } },
          select: { inventoryItemId: true, quantityRequired: true, description: true },
        }),
        tx.materialUsage.groupBy({
          by: ['inventoryItemId'],
          where: { organizationId, orderId },
          _sum: { quantityUsed: true },
        }),
      ]);

      const usageByInventoryItem = new Map(
        materialUsage.map((usage) => [
          usage.inventoryItemId,
          Number(usage._sum.quantityUsed ?? 0),
        ]),
      );
      const missingUsage = requiredMaterials.find((material) => {
        if (!material.inventoryItemId) return true;
        const used = usageByInventoryItem.get(material.inventoryItemId) ?? 0;
        return used < Number(material.quantityRequired);
      });

      if (missingUsage) {
        throw new AppError(
          400,
          `Record material usage for "${missingUsage.description}" before sending the order to quality check.`,
          'MATERIAL_USAGE_REQUIRED',
        );
      }
    }

    const withCustomer = await tx.order.findUnique({
      where: { id: orderId },
      select: { customer: { select: { email: true, phone: true } } },
    });

    const result = await tx.order.update({
      where: { id: orderId },
      data: { status: newStatus },
    });

    await tx.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: currentStatus,
        toStatus: newStatus,
        changedBy: performedBy,
        notes,
        organizationId,
      },
    });

    await tx.activityLog.create({
      data: {
        action: 'STATUS_CHANGED',
        entityType: 'Order',
        entityId: orderId,
        entityLabel: locked.orderNumber,
        description: `Status changed from ${currentStatus} to ${newStatus}`,
        metadata: { from: currentStatus, to: newStatus },
        performedBy,
        organizationId,
      },
    });

    // When order is cancelled, unreserve all materials reserved for this order
    if (newStatus === 'CANCELLED') {
      const linkedPOs = await tx.purchaseOrder.findMany({
        where: {
          organizationId,
          linkedOrderId: orderId,
          status: { in: ['DRAFT', 'SENT'] },
        },
        select: { id: true, poNumber: true, status: true },
      });

      if (linkedPOs.length > 0) {
        await tx.purchaseOrder.updateMany({
          where: {
            organizationId,
            linkedOrderId: orderId,
            status: { in: ['DRAFT', 'SENT'] },
          },
          data: { status: 'CANCELLED' },
        });

        await tx.activityLog.createMany({
          data: linkedPOs.map((po) => ({
            action: 'STATUS_CHANGED',
            entityType: 'PurchaseOrder',
            entityId: po.id,
            entityLabel: po.poNumber,
            description: `PO ${po.poNumber} cancelled because linked order ${locked.orderNumber} was cancelled`,
            metadata: { from: po.status, to: 'CANCELLED', linkedOrderId: orderId },
            performedBy,
            organizationId,
          })),
        });
      }

      const reservationIds = await tx.$queryRaw<Array<{ inventoryItemId: string }>>`
        SELECT DISTINCT sm."inventoryItemId"
        FROM stock_movements sm
        WHERE sm."orderId" = ${orderId}
          AND sm."organizationId" = ${organizationId}
          AND sm.type IN ('RESERVED'::"StockMovementType", 'UNRESERVED'::"StockMovementType")
      `;

      const ids = reservationIds.map(row => row.inventoryItemId).sort();
      if (ids.length) await tx.$queryRaw`SELECT id FROM inventory_items WHERE id IN (${Prisma.join(ids)}) AND "organizationId" = ${organizationId} ORDER BY id FOR UPDATE`;
      const reservedItems = ids.length ? await tx.$queryRaw<
        Array<{ inventoryItemId: string; totalReserved: bigint; currentReserved: number }>
      >`
        SELECT sm."inventoryItemId",
          SUM(CASE WHEN sm.type = 'RESERVED'::"StockMovementType" THEN sm.quantity ELSE -sm.quantity END) AS "totalReserved",
          ii."quantityReserved" AS "currentReserved"
        FROM stock_movements sm JOIN inventory_items ii ON ii.id = sm."inventoryItemId"
        WHERE sm."orderId" = ${orderId} AND sm."organizationId" = ${organizationId}
          AND sm.type IN ('RESERVED'::"StockMovementType", 'UNRESERVED'::"StockMovementType")
        GROUP BY sm."inventoryItemId", ii."quantityReserved"
        HAVING SUM(CASE WHEN sm.type = 'RESERVED'::"StockMovementType" THEN sm.quantity ELSE -sm.quantity END) > 0
      ` : [];

      for (const reserved of reservedItems) {
        const toUnreserve = Math.min(Number(reserved.totalReserved), reserved.currentReserved);
        if (toUnreserve > 0) {
          await tx.inventoryItem.update({
            where: { id: reserved.inventoryItemId },
            data: { quantityReserved: { decrement: toUnreserve } },
          });
          await tx.stockMovement.create({
            data: {
              inventoryItemId: reserved.inventoryItemId,
              type: StockMovementType.UNRESERVED,
              quantity: toUnreserve,
              reason: `${performedBy}: Order cancelled`,
              orderId,
              organizationId,
            },
          });
        }
      }
    }

    return {
      order: result,
      prevStatus: currentStatus,
      prevOrderNumber: locked.orderNumber,
      prevCustomer: (withCustomer?.customer ?? null) as { email: string | null; phone: string | null } | null,
    };
  });

  logger.info('Order status updated', { orderId, from: prevStatus, to: newStatus });
  emitToOrg(getCurrentOrganizationId(), 'order:status-changed', updated);

  if (prevCustomer?.email) {
    void sendOrderStatusEmail(organizationId, prevCustomer.email, prevOrderNumber, newStatus);
  }
  if (newStatus === 'READY_TO_SHIP' && prevCustomer?.phone) {
    void sendOrderReadySMS(organizationId, prevCustomer.phone, prevOrderNumber);
  }

  return updated;
}

// ─── Queries ──────────────────────────────────────────────────────────────────

export async function getOrders(input: GetOrdersInput): Promise<PaginatedResult<Order & {
  customer: { id: string; firstName: string; lastName: string; company: string | null };
  _count: { items: number };
}>> {
  const {
    organizationId,
    status,
    excludeCancelled,
    customerId,
    priority,
    search,
    dateFrom,
    dateTo,
    sortKey = 'createdAt',
    sortDir = 'desc',
    page = 1,
    limit = 25,
  } = input;

  const skip = (page - 1) * limit;

  const where: Prisma.OrderWhereInput = {
    organizationId,
    ...(status
      ? { status: Array.isArray(status) ? { in: status } : status }
      : excludeCancelled
      ? { status: { not: 'CANCELLED' } }
      : {}),
    ...(customerId ? { customerId } : {}),
    ...(priority ? { priority } : {}),
    ...(dateFrom || dateTo
      ? {
          createdAt: {
            ...(dateFrom ? { gte: dateFrom } : {}),
            ...(dateTo ? { lte: dateTo } : {}),
          },
        }
      : {}),
    ...(search
      ? {
          OR: [
            { orderNumber: { contains: search, mode: 'insensitive' } },
            { customer: { firstName: { contains: search, mode: 'insensitive' } } },
            { customer: { lastName: { contains: search, mode: 'insensitive' } } },
            { customer: { company: { contains: search, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };

  const allowedSortKeys: Record<string, Prisma.OrderOrderByWithRelationInput> = {
    createdAt: { createdAt: sortDir },
    orderNumber: { orderNumber: sortDir },
    total: { total: sortDir },
    dueDate: { dueDate: sortDir },
    customerName: { customer: { lastName: sortDir } },
  };

  const orderBy = allowedSortKeys[sortKey] ?? { createdAt: 'desc' as const };

  const [data, total] = await prisma.$transaction([
    prisma.order.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: {
        customer: { select: { id: true, firstName: true, lastName: true, company: true } },
        _count: { select: { items: true } },
      },
    }),
    prisma.order.count({ where }),
  ]);

  return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
}

export async function getOrderById(organizationId: string, orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      customer: true,
      items: {
        include: {
          requiredMaterials: {
            include: { inventoryItem: true },
          },
        },
      },
      statusHistory: { orderBy: { createdAt: 'desc' } },
      purchaseOrders: {
        include: { vendor: true, items: true },
        orderBy: { createdAt: 'desc' },
      },
      shipments: { orderBy: { createdAt: 'desc' } },
      materialUsages: {
        include: { inventoryItem: true },
        orderBy: { createdAt: 'desc' },
      },
    },
  });

  if (!order || order.organizationId !== organizationId) {
    throw new AppError(404, 'Order not found', 'ORDER_NOT_FOUND');
  }

  return order;
}

// ─── Update Order Details ─────────────────────────────────────────────────────

export interface UpdateOrderInput {
  organizationId: string;
  orderId: string;
  priority?: OrderPriority;
  dueDate?: Date | null;
  notes?: string;
  internalNotes?: string;
  designNotes?: string;
  designFiles?: string[];
  discount?: number;
  shippingAmount?: number;
  performedBy: string;
}

export async function updateOrder(input: UpdateOrderInput): Promise<Order> {
  const { organizationId, orderId, performedBy, ...updates } = input;

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, organizationId: true, orderNumber: true },
  });

  if (!order || order.organizationId !== organizationId) {
    throw new AppError(404, 'Order not found', 'ORDER_NOT_FOUND');
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} AND "organizationId" = ${organizationId} FOR UPDATE`;
    const current = await tx.order.findFirstOrThrow({ where: { id: orderId, organizationId } });
    let amounts: { taxAmount: number; total: number; discount: number; shippingAmount: number } | undefined;
    if (updates.discount !== undefined || updates.shippingAmount !== undefined) {
      if (TERMINAL_STATUSES.includes(current.status)) throw new AppError(400, 'Completed or cancelled order amounts cannot be edited', 'ORDER_FINALIZED');
      const taxable = Number(current.subtotal) - Number(current.discount);
      const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { taxRate: true } });
      const rate = taxable > 0 ? Number(current.taxAmount) / taxable : Number(org.taxRate);
      const next = calculateSaleAmounts([{ quantity: 1, unitPrice: Number(current.subtotal) }], { type: 'FLAT', value: updates.discount ?? Number(current.discount) }, rate, updates.shippingAmount ?? Number(current.shippingAmount));
      amounts = { taxAmount: next.taxAmount, total: next.total, discount: next.discountAmount, shippingAmount: next.shippingAmount };
    }
    const result = await tx.order.update({
      where: { id: orderId },
      data: { ...updates, ...amounts },
    });

    await tx.activityLog.create({
      data: {
        action: 'UPDATED',
        entityType: 'Order',
        entityId: orderId,
        entityLabel: order.orderNumber,
        description: `Order ${order.orderNumber} details updated`,
        performedBy,
        organizationId,
      },
    });

    return result;
  });

  logger.info('Order updated', { orderId, organizationId });
  emitToOrg(getCurrentOrganizationId(), 'order:updated', updated);
  return updated;
}

// ─── Material Usage ───────────────────────────────────────────────────────────

export async function useMaterials(input: UseMaterialsInput): Promise<void> {
  const { organizationId, orderId, materials, performedBy } = input;

  if (materials.length === 0) {
    throw new AppError(400, 'Must provide at least one material', 'EMPTY_MATERIALS');
  }

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, organizationId: true, status: true, orderNumber: true },
  });

  if (!order || order.organizationId !== organizationId) {
    throw new AppError(404, 'Order not found', 'ORDER_NOT_FOUND');
  }

  if (order.status !== 'IN_PRODUCTION') {
    throw new AppError(
      400,
      `Materials can only be used when order is IN_PRODUCTION. Current status: ${order.status}`,
      'INVALID_ORDER_STATUS',
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} AND "organizationId" = ${organizationId} FOR UPDATE`;
    const currentOrder = await tx.order.findFirstOrThrow({ where: { id: orderId, organizationId } });
    if (currentOrder.status !== 'IN_PRODUCTION') throw new AppError(400, 'Order is no longer in production', 'INVALID_ORDER_STATUS');
    for (const mat of [...materials].sort((a, b) => a.inventoryItemId.localeCompare(b.inventoryItemId))) {
      if (mat.quantityUsed <= 0) {
        throw new AppError(400, 'Material quantity used must be positive', 'INVALID_QUANTITY');
      }

      const [item] = await tx.$queryRaw<Array<{ id: string; organizationId: string; quantityOnHand: number; quantityReserved: number; name: string }>>`SELECT id, "organizationId", "quantityOnHand", "quantityReserved", name FROM inventory_items WHERE id = ${mat.inventoryItemId} AND "organizationId" = ${organizationId} FOR UPDATE`;

      if (!item || item.organizationId !== organizationId) {
        throw new AppError(404, `Inventory item ${mat.inventoryItemId} not found`, 'INVENTORY_NOT_FOUND');
      }

      const reservations = await tx.stockMovement.groupBy({ by: ['type'], where: { organizationId, inventoryItemId: mat.inventoryItemId, orderId, type: { in: ['RESERVED', 'UNRESERVED'] } }, _sum: { quantity: true } });
      const ownReserved = Math.max(0, reservations.reduce((sum, row) => sum + (row.type === 'RESERVED' ? 1 : -1) * (row._sum.quantity ?? 0), 0));
      const available = item.quantityOnHand - item.quantityReserved + Math.min(ownReserved, item.quantityReserved);
      if (available < mat.quantityUsed) {
        throw new AppError(
          400,
          `Insufficient stock for "${item.name}". Available: ${available}, needed: ${mat.quantityUsed}`,
          'INSUFFICIENT_STOCK',
        );
      }

      const reservedToDeduct = Math.min(mat.quantityUsed, item.quantityReserved, ownReserved);

      await tx.inventoryItem.update({
        where: { id: mat.inventoryItemId },
        data: {
          quantityOnHand: { decrement: mat.quantityUsed },
          quantityReserved: { decrement: reservedToDeduct },
        },
      });

      await tx.stockMovement.create({
        data: {
          inventoryItemId: mat.inventoryItemId,
          type: StockMovementType.OUT,
          quantity: mat.quantityUsed,
          reason: `${performedBy}: Used in order ${order.orderNumber}${mat.notes ? ` - ${mat.notes}` : ''}`,
          orderId,
          organizationId,
        },
      });

      if (reservedToDeduct > 0) await tx.stockMovement.create({ data: { organizationId, orderId, inventoryItemId: mat.inventoryItemId, type: 'UNRESERVED', quantity: reservedToDeduct, reason: 'Reservation consumed in production' } });

      await tx.materialUsage.create({
        data: {
          orderId,
          inventoryItemId: mat.inventoryItemId,
          quantityUsed: mat.quantityUsed,
          quantityUnit: mat.quantityUnit ?? 'units',
          notes: mat.notes,
          usedBy: performedBy,
          organizationId,
        },
      });
    }

    await tx.activityLog.create({
      data: {
        action: 'UPDATED',
        entityType: 'Order',
        entityId: orderId,
        entityLabel: order.orderNumber,
        description: `Materials used: ${materials.length} item(s) deducted from inventory`,
        performedBy,
        organizationId,
      },
    });
  });

  logger.info('Materials used for order', { orderId, materialCount: materials.length });
}

// ─── Workflow Progress ────────────────────────────────────────────────────────

export function getOrderWorkflow(currentStatus: OrderStatus): {
  steps: { status: OrderStatus; label: string; isCompleted: boolean; isCurrent: boolean }[];
  currentIndex: number;
  nextStatus: OrderStatus | null;
  canProgress: boolean;
} {
  // Side-states are not part of the linear workflow
  if (currentStatus === 'ON_HOLD' || currentStatus === 'CANCELLED') {
    const STATUS_LABELS_SIDE: Record<OrderStatus, string> = {
      QUOTE: 'Quote',
      PENDING_APPROVAL: 'Pending Approval',
      APPROVED: 'Approved',
      MATERIALS_ORDERED: 'Materials Ordered',
      MATERIALS_RECEIVED: 'Materials Received',
      IN_PRODUCTION: 'In Production',
      QUALITY_CHECK: 'Quality Check',
      READY_TO_SHIP: 'Ready to Ship',
      SHIPPED: 'Shipped',
      DELIVERED: 'Delivered',
      COMPLETED: 'Completed',
      CANCELLED: 'Cancelled',
      ON_HOLD: 'On Hold',
    };
    return {
      steps: ORDER_WORKFLOW.map((status) => ({
        status,
        label: STATUS_LABELS_SIDE[status],
        isCompleted: false,
        isCurrent: false,
      })),
      currentIndex: -1,
      nextStatus: null,
      canProgress: false,
    };
  }

  const STATUS_LABELS: Record<OrderStatus, string> = {
    QUOTE: 'Quote',
    PENDING_APPROVAL: 'Pending Approval',
    APPROVED: 'Approved',
    MATERIALS_ORDERED: 'Materials Ordered',
    MATERIALS_RECEIVED: 'Materials Received',
    IN_PRODUCTION: 'In Production',
    QUALITY_CHECK: 'Quality Check',
    READY_TO_SHIP: 'Ready to Ship',
    SHIPPED: 'Shipped',
    DELIVERED: 'Delivered',
    COMPLETED: 'Completed',
    CANCELLED: 'Cancelled',
    ON_HOLD: 'On Hold',
  };

  const currentIndex = ORDER_WORKFLOW.indexOf(currentStatus);
  const isTerminal = TERMINAL_STATUSES.includes(currentStatus);

  const steps = ORDER_WORKFLOW.map((status, index) => ({
    status,
    label: STATUS_LABELS[status],
    isCompleted: index < currentIndex,
    isCurrent: status === currentStatus,
  }));

  const allowedNext = VALID_TRANSITIONS[currentStatus] ?? [];
  const nextInWorkflow = ORDER_WORKFLOW[currentIndex + 1];
  const nextStatus = nextInWorkflow && allowedNext.includes(nextInWorkflow) ? nextInWorkflow : null;

  return {
    steps,
    currentIndex,
    nextStatus,
    canProgress: !isTerminal && nextStatus !== null,
  };
}
