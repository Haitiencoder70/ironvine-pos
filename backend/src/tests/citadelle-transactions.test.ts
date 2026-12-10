import { testPrisma } from './helpers/db';
import { truncateAll } from './helpers/truncate';
import { createOrg, createProduct, createUser } from './helpers/factories';
import { runWithTenantContext } from '../utils/tenantContext';
import type { completeSale as CompleteSale } from '../services/posService';
import type { Request, Response } from 'express';

let completeSale: typeof CompleteSale;
let authorize: typeof import('../middleware/authorize').authorize;
const previousProfile = process.env.DEPLOYMENT_PROFILE;
const previousCitadelleOrg = process.env.CITADELLE_ORGANIZATION_ID;
const previousStripeSecret = process.env.STRIPE_SECRET_KEY;
const previousStripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

beforeAll(() => {
  process.env.DEPLOYMENT_PROFILE = 'citadelle';
  process.env.CITADELLE_ORGANIZATION_ID = 'citadelle_test_org';
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  ({ completeSale } = require('../services/posService') as typeof import('../services/posService'));
  ({ authorize } = require('../middleware/authorize') as typeof import('../middleware/authorize'));
});
beforeEach(truncateAll);
afterAll(async () => {
  await testPrisma.$disconnect();
  if (previousProfile === undefined) delete process.env.DEPLOYMENT_PROFILE;
  else process.env.DEPLOYMENT_PROFILE = previousProfile;
  if (previousCitadelleOrg === undefined) delete process.env.CITADELLE_ORGANIZATION_ID;
  else process.env.CITADELLE_ORGANIZATION_ID = previousCitadelleOrg;
  if (previousStripeSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
  else process.env.STRIPE_SECRET_KEY = previousStripeSecret;
  if (previousStripeWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = previousStripeWebhookSecret;
});

it('records cash, external card, and split POS sales for staff after trial expiry and order quota exhaustion', async () => {
  const org = await createOrg({ id: 'citadelle_test_org' });
  const staff = await createUser(org, 'STAFF');
  await testPrisma.user.update({ where: { id: staff.id }, data: { customPermissions: { 'pos:create': true } } });
  const product = await createProduct(org);
  await testPrisma.organization.update({ where: { id: org.id }, data: {
    trialEndsAt: new Date('2000-01-01'), subscriptionStatus: 'past_due', maxOrders: 0, maxCustomers: 0,
  } });

  const payments = [
    { method: 'CASH' as const, tender: 10, cardAmount: undefined, reference: undefined },
    { method: 'CARD' as const, tender: 10, cardAmount: undefined, reference: 'terminal-card-1' },
    { method: 'SPLIT' as const, tender: 5, cardAmount: 5, reference: 'terminal-split-1' },
  ];
  await runWithTenantContext({ organizationId: org.clerkOrgId, organizationDbId: org.id }, async () => {
    const next = jest.fn();
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;
    await authorize('pos:create')({ auth: { userId: staff.clerkUserId, orgId: org.clerkOrgId }, organizationId: org.clerkOrgId, organizationDbId: org.id } as unknown as Request, response, next);
    expect(next).toHaveBeenCalledWith();
    for (const payment of payments) {
      await completeSale({ orgId: org.id, userId: staff.id, items: [{ productId: product.id, quantity: 1, unitPrice: 10 }],
        paymentMethod: payment.method, amountTendered: payment.tender, cardAmount: payment.cardAmount,
        paymentReference: payment.reference, discount: { type: 'FLAT', value: 0 } });
    }
  });

  const orders = await testPrisma.order.findMany({ where: { organizationId: org.id }, orderBy: { createdAt: 'asc' } });
  expect(orders).toHaveLength(3);
  expect(orders.map(order => order.paymentMethod).sort()).toEqual(['CARD', 'CASH', 'SPLIT']);
  expect(orders.find(order => order.paymentMethod === 'SPLIT')?.cardAmount?.toNumber()).toBe(5);
  expect(await testPrisma.activityLog.count({ where: { organizationId: org.id, performedBy: staff.id, entityType: 'Order' } })).toBe(3);
});
