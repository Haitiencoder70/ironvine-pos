import type Stripe from 'stripe';
import type { Request, Response } from 'express';

const mockOrg = { id: 'org_test', name: 'Shop', slug: 'shop', subdomain: 'shop', plan: 'FREE', stripeCustomerId: 'cus_test', stripeSubscriptionId: null as string | null, subscriptionStatus: null as string | null, trialEndsAt: new Date('2099-01-01'), maxOrders: 50, maxUsers: 1, maxInventoryItems: 200, maxCustomers: 100, storageLimit: 524288000 };
let mockState = { ...mockOrg };
const mockHistory = new Set<string>();
const mockDb = {
  organization: { findUniqueOrThrow: jest.fn(async () => mockState), findUnique: jest.fn(async () => mockState), findFirst: jest.fn(async () => mockState), update: jest.fn(async ({ data }: { data: object }) => Object.assign(mockState, data)), updateMany: jest.fn(async ({ data }: { data: object }) => Object.assign(mockState, data)) },
  billingHistory: { findUnique: jest.fn(async ({ where }: { where: { stripeEventId: string } }) => mockHistory.has(where.stripeEventId) ? {} : null), create: jest.fn(async ({ data }: { data: { stripeEventId: string } }) => { if (mockHistory.has(data.stripeEventId)) throw new Error('duplicate'); mockHistory.add(data.stripeEventId); return data; }) },
  order: { count: jest.fn(async () => 0) },
  $queryRaw: jest.fn(async () => []),
  $transaction: jest.fn(async (work: unknown): Promise<unknown> => typeof work === 'function' ? work(mockDb) : Promise.all(work as Promise<unknown>[])),
};
const mockSubscription = { id: 'sub_test', customer: 'cus_test', status: 'active', created: 100, trial_end: null, cancel_at: null, current_period_end: 200, items: { data: [{ id: 'si_test', price: { id: 'price_pro', unit_amount: 7900 } }] } };
const mockStripe = {
  subscriptions: { retrieve: jest.fn(async () => mockSubscription), list: jest.fn(async () => ({ data: [] })) },
  checkout: { sessions: { list: jest.fn(async (): Promise<{ data: Array<Pick<Stripe.Checkout.Session, 'id' | 'metadata' | 'mode' | 'url'>> }> => ({ data: [] })), create: jest.fn(async () => ({ url: 'https://checkout.stripe.com/test' })) } },
  billingPortal: { sessions: { create: jest.fn(async () => ({ url: 'https://billing.stripe.com/test' })) } },
};
jest.mock('../lib/prisma', () => ({ prisma: mockDb }));
jest.mock('../config/stripe', () => ({ getStripe: () => mockStripe, PRICE_IDS: { STARTER: 'price_starter', PRO: 'price_pro', ENTERPRISE: 'price_enterprise' }, isStripeConfigured: true }));
jest.mock('../config/env', () => ({ env: { FRONTEND_URL: 'https://pos.printflowpos.com' } }));
jest.mock('../lib/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../services/notificationService', () => ({ notifySubscriptionConfirmed: jest.fn(), notifyPaymentFailed: jest.fn(), notifySubscriptionCanceled: jest.fn(), notifyPaymentSuccess: jest.fn() }));
jest.mock('../services/provisioningService', () => ({ sendPlatformUpgradeNotification: jest.fn() }));

import { createCheckoutSession, createPortalSession, syncSubscription, handlePaymentFailed } from '../services/billingService';
import { checkTrialExpiry, checkOrderLimit, checkSubscriptionWriteAccess } from '../middleware/usage';

function event(type: string, object: unknown, id = 'evt_test'): Stripe.Event { return { id, type, data: { object } } as Stripe.Event; }
beforeEach(() => { mockState = { ...mockOrg }; mockHistory.clear(); jest.clearAllMocks(); mockStripe.subscriptions.retrieve.mockResolvedValue(mockSubscription); mockStripe.checkout.sessions.list.mockResolvedValue({ data: [] }); });

it('updates all effective plan limits after verified payment', async () => {
  await syncSubscription(event('customer.subscription.updated', mockSubscription));
  expect(mockState).toMatchObject({ plan: 'PRO', maxOrders: -1, maxUsers: 10, storageLimit: 50 * 1024 ** 3 });
});
it('acknowledges a repeated verified event without applying twice', async () => {
  const update = event('customer.subscription.updated', mockSubscription);
  await syncSubscription(update);
  await expect(syncSubscription(update)).resolves.toBeUndefined();
  expect(mockHistory.size).toBe(1);
});
it('an old failed invoice cannot overwrite recovered subscription status', async () => {
  await handlePaymentFailed(event('invoice.payment_failed', { customer: 'cus_test', subscription: 'sub_test', amount_due: 7900 }));
  expect(mockState.subscriptionStatus).toBe('active');
});
it('uses current subscription state instead of a stale canceled event', async () => {
  await syncSubscription(event('customer.subscription.deleted', { ...mockSubscription, status: 'canceled' }));
  expect(mockState.plan).toBe('PRO');
});
it('rejects an unknown Stripe price without changing entitlements', async () => {
  mockStripe.subscriptions.retrieve.mockResolvedValue({ ...mockSubscription, items: { data: [{ id: 'si_test', price: { id: 'price_unknown', unit_amount: 1 } }] } });
  await expect(syncSubscription(event('customer.subscription.updated', mockSubscription))).rejects.toMatchObject({ code: 'UNKNOWN_SUBSCRIPTION_PRICE' });
  expect(mockState.plan).toBe('FREE');
});
it('rejects portal return URLs outside the configured site', async () => {
  await expect(createPortalSession('org_test', 'https://attacker.test/billing')).rejects.toMatchObject({ code: 'INVALID_RETURN_URL' });
});
it('rejects checkout when a subscription already exists', async () => {
  mockState.stripeSubscriptionId = 'sub_test';
  await expect(createCheckoutSession('org_test', 'PRO', 'https://pos.printflowpos.com/settings/billing')).rejects.toMatchObject({ code: 'SUBSCRIPTION_EXISTS' });
});
it('blocks paid subscription writes while payment is past due', async () => {
  mockState.plan = 'PRO'; mockState.subscriptionStatus = 'past_due';
  const next = jest.fn();
  await checkTrialExpiry({ organizationDbId: 'org_test' } as Request, {} as Response, next);
  expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 402, code: 'SUBSCRIPTION_INACTIVE' });
});
it('counts orders within the current UTC calendar month', async () => {
  await checkOrderLimit({ organizationDbId: 'org_test' } as Request, {} as Response, jest.fn());
  const date = new Date();
  expect(mockDb.order.count).toHaveBeenCalledWith({ where: { organizationId: 'org_test', createdAt: { gte: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)), lt: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)) } } });
});

it('restores access when a successful invoice reconciles an active subscription', async () => {
  mockState.plan = 'PRO'; mockState.subscriptionStatus = 'past_due';
  await syncSubscription(event('invoice.payment_succeeded', { customer: 'cus_test', subscription: 'sub_test', amount_paid: 7900, created: 100 }));
  const next = jest.fn();
  await checkTrialExpiry({ organizationDbId: 'org_test' } as Request, {} as Response, next);
  expect(next).toHaveBeenCalledWith();
});
it('applies downgrade limits without deleting existing resources', async () => {
  mockState.plan = 'PRO';
  mockStripe.subscriptions.retrieve.mockResolvedValue({ ...mockSubscription, items: { data: [{ id: 'si_test', price: { id: 'price_starter', unit_amount: 3900 } }] } });
  await syncSubscription(event('customer.subscription.updated', mockSubscription));
  expect(mockState).toMatchObject({ plan: 'STARTER', maxOrders: 500, maxUsers: 3, maxCustomers: 1000 });
});
it('reuses an open checkout for the same plan', async () => {
  mockStripe.checkout.sessions.list.mockResolvedValue({ data: [{ id: 'cs_test', mode: 'subscription', metadata: { plan: 'PRO' }, url: 'https://checkout.stripe.com/existing' }] });
  await expect(createCheckoutSession('org_test', 'PRO', 'https://pos.printflowpos.com/settings/billing')).resolves.toBe('https://checkout.stripe.com/existing');
  expect(mockStripe.checkout.sessions.create).not.toHaveBeenCalled();
});
it('blocks a second payable checkout for a different plan', async () => {
  mockStripe.checkout.sessions.list.mockResolvedValue({ data: [{ id: 'cs_test', mode: 'subscription', metadata: { plan: 'STARTER' }, url: 'https://checkout.stripe.com/existing' }] });
  await expect(createCheckoutSession('org_test', 'PRO', 'https://pos.printflowpos.com/settings/billing')).rejects.toMatchObject({ code: 'CHECKOUT_IN_PROGRESS' });
});
it('preserves query parameters in checkout return URLs', async () => {
  await createCheckoutSession('org_test', 'PRO', 'https://pos.printflowpos.com/settings/billing?tab=plan');
  expect(mockStripe.checkout.sessions.create).toHaveBeenCalledWith(expect.objectContaining({ success_url: 'https://pos.printflowpos.com/settings/billing?tab=plan&billing=success' }), expect.objectContaining({ idempotencyKey: expect.stringMatching(/^checkout-org_test-/) }));
});
it('uses the same idempotency key when a checkout attempt is retried', async () => {
  const attempt = '78e65a63-3d1a-4a15-9b77-9c8da33cd446';
  await createCheckoutSession('org_test', 'PRO', 'https://pos.printflowpos.com/settings/billing', attempt);
  await createCheckoutSession('org_test', 'PRO', 'https://pos.printflowpos.com/settings/billing', attempt);
  expect(mockStripe.checkout.sessions.create).toHaveBeenNthCalledWith(1, expect.any(Object), expect.objectContaining({ idempotencyKey: `checkout-org_test-${attempt}` }));
  expect(mockStripe.checkout.sessions.create).toHaveBeenNthCalledWith(2, expect.any(Object), expect.objectContaining({ idempotencyKey: `checkout-org_test-${attempt}` }));
});
it.each(['/api/billing/portal', '/api/billing/checkout'])('keeps %s available to an expired trial', async (originalUrl) => {
  mockState.trialEndsAt = new Date('2000-01-01');
  const next = jest.fn();
  await checkSubscriptionWriteAccess({ method: 'POST', originalUrl, organizationDbId: 'org_test' } as Request, {} as Response, next);
  expect(next).toHaveBeenCalledWith();
});
it('blocks POS writes under an expired trial', async () => {
  mockState.trialEndsAt = new Date('2000-01-01');
  const next = jest.fn();
  await checkSubscriptionWriteAccess({ method: 'POST', originalUrl: '/api/pos/checkout', organizationDbId: 'org_test' } as Request, {} as Response, next);
  expect(next.mock.calls[0][0]).toMatchObject({ code: 'TRIAL_EXPIRED' });
});
