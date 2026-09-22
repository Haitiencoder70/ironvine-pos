import { testPrisma } from './helpers/db';
import { truncateAll } from './helpers/truncate';
import { createOrg, createCustomer, createProduct, createProductCategory } from './helpers/factories';
import { runWithTenantContext } from '../utils/tenantContext';
import { updateProduct } from '../services/productService';
import { GarmentType } from '@prisma/client';
import { completeSale } from '../services/posService';
import { updateOrder, updateOrderStatus, useMaterials } from '../services/orderService';
import { reserveMaterials } from '../services/inventoryService';
import { receivePOItems } from '../services/purchaseOrderService';
import { createShipment, updateShipmentStatus } from '../services/shipmentService';
import { sendShipmentTrackingEmail } from '../services/notificationService';

jest.mock('../services/notificationService', () => ({ sendOrderStatusEmail: jest.fn(), sendOrderReadySMS: jest.fn(), sendLowStockAlertEmail: jest.fn(), sendShipmentTrackingEmail: jest.fn(), sendShipmentTrackingSMS: jest.fn() }));

beforeEach(truncateAll);
afterAll(async () => { await testPrisma.$disconnect(); });

it('cannot attach another tenant category when editing a product', async () => {
  const a = await createOrg(); const b = await createOrg();
  const product = await createProduct(a); const category = await createProductCategory(b);
  await runWithTenantContext({ organizationId: a.clerkOrgId, organizationDbId: a.id }, async () => {
    await expect(updateProduct(a.id, product.id, { categoryId: category.id })).rejects.toThrow();
  });
  expect((await testPrisma.product.findUniqueOrThrow({ where: { id: product.id } })).categoryId).toBe(product.categoryId);
});

it('keeps existing material templates when a product update fails after replacement starts', async () => {
  const org = await createOrg(); const product = await createProduct(org);
  const original = await testPrisma.productMaterialTemplate.create({ data: {
    organizationId: org.id, productId: product.id, materialCategory: 'GENERAL', description: 'Original blank',
    quantityPerUnit: 1, estimatedCostPerUnit: 2,
  } });
  await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, async () => {
    await expect(updateProduct(org.id, product.id, { garmentType: 'INVALID' as GarmentType,
      materialTemplates: [{ materialCategory: 'GENERAL', description: 'Replacement', quantityPerUnit: 1, estimatedCostPerUnit: 3 }] }))
      .rejects.toThrow();
  });
  const templates = await testPrisma.productMaterialTemplate.findMany({ where: { productId: product.id } });
  expect(templates.map(template => template.id)).toEqual([original.id]);
});

it('rejects an underpaid POS transaction before persisting revenue', async () => {
  const org = await createOrg(); const product = await createProduct(org);
  await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, async () => {
    await expect(completeSale({ orgId: org.id, userId: 'cashier', items: [{ productId: product.id, quantity: 1, unitPrice: Number(product.basePrice) }], paymentMethod: 'CASH', amountTendered: 0, discount: { type: 'FLAT', value: 0 } })).rejects.toThrow();
  });
  expect(await testPrisma.order.count()).toBe(0);
});

it('recalculates edited order discount and shipping using the original tax rate', async () => {
  const org = await createOrg(); const customer = await createCustomer(org);
  const order = await testPrisma.order.create({ data: { organizationId: org.id, customerId: customer.id, orderNumber: 'PRICE-1', subtotal: 100, taxAmount: 10, total: 110 } });
  await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, async () => {
    await updateOrder({ organizationId: org.id, orderId: order.id, discount: 20, performedBy: 'owner' });
  });
  const saved = await testPrisma.order.findUniqueOrThrow({ where: { id: order.id } });
  expect(Number(saved.taxAmount)).toBe(8);
  expect(Number(saved.total)).toBe(88);
});

it('rejects repeated receiving lines without increasing inventory', async () => {
  const org = await createOrg();
  const vendor = await testPrisma.vendor.create({ data: { name: 'Vendor', organizationId: org.id } });
  const stock = await testPrisma.inventoryItem.create({ data: { name: 'Blanks', sku: 'B1', costPrice: 1, category: 'BLANK_SHIRTS', organizationId: org.id } });
  const po = await testPrisma.purchaseOrder.create({ data: { poNumber: 'PO-1', status: 'SENT', vendorId: vendor.id, organizationId: org.id, items: { create: { organizationId: org.id, description: 'Blanks', inventoryItemId: stock.id, quantity: 10, unitCost: 1, lineTotal: 10 } } }, include: { items: true } });
  await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, async () => {
    await expect(receivePOItems({ organizationId: org.id, purchaseOrderId: po.id, receivedBy: 'owner', items: [{ purchaseOrderItemId: po.items[0]!.id, quantityReceived: 6 }, { purchaseOrderItemId: po.items[0]!.id, quantityReceived: 6 }] })).rejects.toThrow();
  });
  expect((await testPrisma.inventoryItem.findUniqueOrThrow({ where: { id: stock.id } })).quantityOnHand).toBe(0);
});

it('does not create an inventory item through PO receiving when the plan is full', async () => {
  const org = await createOrg();
  await testPrisma.organization.update({ where: { id: org.id }, data: { maxInventoryItems: 0 } });
  const vendor = await testPrisma.vendor.create({ data: { name: 'Vendor', organizationId: org.id } });
  const po = await testPrisma.purchaseOrder.create({ data: { poNumber: 'PO-LIMIT', status: 'SENT', vendorId: vendor.id, organizationId: org.id,
    items: { create: { organizationId: org.id, description: 'New stock', quantity: 1, unitCost: 1, lineTotal: 1 } } }, include: { items: true } });
  await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, async () => {
    await expect(receivePOItems({ organizationId: org.id, purchaseOrderId: po.id, receivedBy: 'owner', items: [{ purchaseOrderItemId: po.items[0]!.id, quantityReceived: 1 }] }))
      .rejects.toMatchObject({ code: 'PLAN_LIMIT_REACHED' });
  });
  expect(await testPrisma.inventoryItem.count({ where: { organizationId: org.id } })).toBe(0);
  expect(await testPrisma.pOReceiving.count({ where: { organizationId: org.id } })).toBe(0);
});

it('advances order and shipment together through dispatch and optional delivery completion', async () => {
  const org = await createOrg(); const customer = await createCustomer(org);
  const order = await testPrisma.order.create({ data: { organizationId: org.id, customerId: customer.id, orderNumber: 'SHIP-1', status: 'READY_TO_SHIP' } });
  await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, async () => {
    const shipment = await createShipment({ organizationId: org.id, orderId: order.id, carrier: 'UPS', performedBy: 'owner' });
    expect((await testPrisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('SHIPPED');
    await updateShipmentStatus({ organizationId: org.id, shipmentId: shipment.id, newStatus: 'LABEL_CREATED', performedBy: 'owner' });
    await updateShipmentStatus({ organizationId: org.id, shipmentId: shipment.id, newStatus: 'IN_TRANSIT', performedBy: 'owner' });
    await updateShipmentStatus({ organizationId: org.id, shipmentId: shipment.id, newStatus: 'DELIVERED', completeOrderOnDelivery: true, performedBy: 'owner' });
  });
  expect((await testPrisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('COMPLETED');
  expect(await testPrisma.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(2);
});

it('returns a visible warning when tracking email fails after shipment commit', async () => {
  const org = await createOrg(); const customer = await createCustomer(org);
  const order = await testPrisma.order.create({ data: { organizationId: org.id, customerId: customer.id, orderNumber: 'SHIP-EMAIL-1', status: 'READY_TO_SHIP' } });
  jest.mocked(sendShipmentTrackingEmail).mockRejectedValueOnce(new Error('Mail service unavailable'));
  const result = await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, () =>
    createShipment({ organizationId: org.id, orderId: order.id, carrier: 'UPS', trackingNumber: '1Z99999999', sendTrackingEmail: true, performedBy: 'owner' }));
  expect(result.notificationWarning).toMatch(/tracking email could not be sent/);
  expect(await testPrisma.shipment.count({ where: { orderId: order.id } })).toBe(1);
  expect((await testPrisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('SHIPPED');
});

it('allows only one of two concurrent material deductions that exceed stock together', async () => {
  const org = await createOrg(); const customer = await createCustomer(org);
  const stock = await testPrisma.inventoryItem.create({ data: { name: 'Blanks', sku: 'B1', costPrice: 1, category: 'BLANK_SHIRTS', quantityOnHand: 10, organizationId: org.id } });
  const orders = await Promise.all(['A', 'B'].map(orderNumber => testPrisma.order.create({ data: { orderNumber, customerId: customer.id, organizationId: org.id, status: 'IN_PRODUCTION' } })));
  const result = await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, () => Promise.allSettled(orders.map(order => useMaterials({ organizationId: org.id, orderId: order.id, performedBy: 'owner', materials: [{ inventoryItemId: stock.id, quantityUsed: 8 }] }))));
  expect(result.filter(item => item.status === 'fulfilled')).toHaveLength(1);
  expect((await testPrisma.inventoryItem.findUniqueOrThrow({ where: { id: stock.id } })).quantityOnHand).toBe(2);
});

it('cancelling releases only the reservation that remains after partial consumption', async () => {
  const org = await createOrg(); const customer = await createCustomer(org);
  const stock = await testPrisma.inventoryItem.create({ data: { name: 'Blanks', sku: 'C1', costPrice: 1, category: 'BLANK_SHIRTS', quantityOnHand: 10, organizationId: org.id } });
  const order = await testPrisma.order.create({ data: { orderNumber: 'CANCEL-1', customerId: customer.id, organizationId: org.id, status: 'IN_PRODUCTION' } });
  await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, async () => {
    await reserveMaterials({ organizationId: org.id, inventoryItemId: stock.id, quantity: 5, orderId: order.id, performedBy: 'owner' });
    await useMaterials({ organizationId: org.id, orderId: order.id, performedBy: 'owner', materials: [{ inventoryItemId: stock.id, quantityUsed: 2 }] });
    await updateOrderStatus({ organizationId: org.id, orderId: order.id, newStatus: 'CANCELLED', performedBy: 'owner' });
  });
  const saved = await testPrisma.inventoryItem.findUniqueOrThrow({ where: { id: stock.id } });
  expect(saved.quantityOnHand).toBe(8); expect(saved.quantityReserved).toBe(0);
});
