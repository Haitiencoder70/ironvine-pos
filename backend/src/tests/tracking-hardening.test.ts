import { createCustomer, createOrg } from './helpers/factories';
import { truncateAll } from './helpers/truncate';
import { testPrisma } from './helpers/db';
import { getPublicTracking, revokeTrackingToken, rotateTrackingToken } from '../services/trackingService';
import { runWithTenantContext } from '../utils/tenantContext';
import request from 'supertest';
import { app } from '../app';

beforeEach(truncateAll);
afterAll(async () => { await testPrisma.$disconnect(); });

it('uses a revocable random capability and returns a minimal public record', async () => {
  const org = await createOrg(); const customer = await createCustomer(org);
  const order = await testPrisma.order.create({ data: { organizationId: org.id, customerId: customer.id, orderNumber: 'PRIVATE-1', total: 999, internalNotes: 'secret', status: 'IN_PRODUCTION' } });
  const token = await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, () => rotateTrackingToken(org.id, order.id));
  expect(token).not.toContain(order.id);
  const publicOrder = await getPublicTracking(token);
  expect(publicOrder).toMatchObject({ orderNumber: 'PRIVATE-1', status: 'IN_PRODUCTION' });
  expect(publicOrder).not.toHaveProperty('id'); expect(publicOrder).not.toHaveProperty('total'); expect(publicOrder).not.toHaveProperty('internalNotes');
  await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, () => revokeTrackingToken(org.id, order.id));
  await expect(getPublicTracking(token)).rejects.toMatchObject({ code: 'NOT_FOUND' });
});

it('does not let another tenant rotate an order tracking capability', async () => {
  const owner = await createOrg(); const other = await createOrg(); const customer = await createCustomer(owner);
  const order = await testPrisma.order.create({ data: { organizationId: owner.id, customerId: customer.id, orderNumber: 'PRIVATE-2' } });
  await runWithTenantContext({ organizationId: other.clerkOrgId, organizationDbId: other.id }, async () => {
    await expect(rotateTrackingToken(other.id, order.id)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
  });
});

it('serves public tracking through an explicit system database scope', async () => {
  const org = await createOrg(); const customer = await createCustomer(org);
  const order = await testPrisma.order.create({ data: { organizationId: org.id, customerId: customer.id, orderNumber: 'PUBLIC-1' } });
  const token = await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, () => rotateTrackingToken(org.id, order.id));
  const previous = process.env['NODE_ENV'];
  process.env['NODE_ENV'] = 'development';
  try {
    const response = await request(app).get(`/api/tracking/order/${token}`);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ data: { orderNumber: 'PUBLIC-1' } });
  } finally {
    process.env['NODE_ENV'] = previous;
  }
});
