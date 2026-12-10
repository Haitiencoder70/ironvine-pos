const mockOrganization = { id: 'org_test', name: 'Shop', plan: 'FREE', stripeSubscriptionId: null as string | null, stripeCustomerId: 'cus_test', users: [] };
const mockUpdate = jest.fn();
const mockStripeUpdate = jest.fn(async () => ({ cancel_at: 200 }));
jest.mock('../lib/prisma', () => ({ prisma: { organization: { findUnique: jest.fn(async () => mockOrganization), update: mockUpdate }, $transaction: jest.fn() } }));
jest.mock('../lib/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() } }));
jest.mock('../config/env', () => ({ env: { STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_PRICE_PRO: 'price_pro' } }));
jest.mock('../config/stripe', () => ({ getStripe: () => ({ subscriptions: { retrieve: jest.fn(async () => ({ items: { data: [{ id: 'si_test' }] } })), update: mockStripeUpdate } }), PRICE_IDS: { PRO: 'price_pro' }, isStripeConfigured: true }));
jest.mock('../services/organizationService', () => ({ createOrganization: jest.fn(), getOrganizationUsage: jest.fn() }));
import { upgradeOrganization, downgradeOrganization } from '../services/provisioningService';

it('cannot grant a paid upgrade without an existing Stripe subscription', async () => {
  await expect(upgradeOrganization('org_test', 'PRO', 'user_test')).rejects.toMatchObject({ code: 'NO_SUBSCRIPTION' });
});
it('defers effective paid plan changes to Stripe reconciliation', async () => {
  mockOrganization.plan = 'STARTER'; mockOrganization.stripeSubscriptionId = 'sub_test';
  await upgradeOrganization('org_test', 'PRO', 'user_test');
  expect(mockUpdate).not.toHaveBeenCalled();
  expect(mockStripeUpdate).toHaveBeenCalledWith('sub_test', expect.objectContaining({ payment_behavior: 'pending_if_incomplete', proration_behavior: 'always_invoice' }), expect.any(Object));
});
it('retains paid access when cancellation is scheduled for period end', async () => {
  mockOrganization.plan = 'PRO'; mockOrganization.stripeSubscriptionId = 'sub_test';
  await downgradeOrganization('org_test', 'FREE', 'user_test');
  expect(mockUpdate.mock.calls.every((call: unknown[]) => !JSON.stringify(call).includes('"plan"'))).toBe(true);
});
