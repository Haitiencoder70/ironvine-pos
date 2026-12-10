import type Stripe from 'stripe';
import { randomUUID } from 'node:crypto';

const mockRetrieve = jest.fn();
jest.mock('../config/stripe', () => ({ getStripe: () => ({ subscriptions: { retrieve: mockRetrieve } }), PRICE_IDS: { PRO: 'price_pro_test', STARTER: 'price_starter_test' }, isStripeConfigured: true }));
jest.mock('../services/notificationService', () => ({ notifySubscriptionConfirmed: jest.fn(), notifyPaymentFailed: jest.fn(), notifyPaymentSuccess: jest.fn(), notifySubscriptionCanceled: jest.fn() }));
import { syncSubscription } from '../services/billingService';
import { testPrisma } from './helpers/db';
import { createOrg } from './helpers/factories';

it('deduplicates concurrent verified deliveries and commits paid plan limits atomically', async () => {
  const org = await createOrg();
  const customer = `cus_${randomUUID()}`;
  const eventId = `evt_${randomUUID()}`;
  const subscription = { id: `sub_${randomUUID()}`, customer, status: 'active', created: 100, trial_end: null, cancel_at: null, items: { data: [{ price: { id: 'price_pro_test' } }] } };
  try {
    await testPrisma.organization.update({ where: { id: org.id }, data: { stripeCustomerId: customer } });
    mockRetrieve.mockResolvedValue(subscription);
    const event = { id: eventId, type: 'customer.subscription.updated', data: { object: subscription } } as Stripe.Event;
    await Promise.all([syncSubscription(event), syncSubscription(event)]);
    expect(await testPrisma.organization.findUnique({ where: { id: org.id } })).toMatchObject({ plan: 'PRO', maxOrders: -1, maxUsers: 10, storageLimit: 50 * 1024 ** 3, subscriptionStatus: 'active' });
    expect(await testPrisma.billingHistory.count({ where: { organizationId: org.id, stripeEventId: eventId } })).toBe(1);
    mockRetrieve.mockResolvedValue({ ...subscription, items: { data: [{ price: { id: 'price_starter_test' } }] } });
    await syncSubscription({ ...event, id: `evt_${randomUUID()}` });
    expect(await testPrisma.organization.findUnique({ where: { id: org.id } })).toMatchObject({ plan: 'STARTER', maxOrders: 500, maxUsers: 3, storageLimit: 5 * 1024 ** 3 });
  } finally {
    await testPrisma.organization.delete({ where: { id: org.id } });
  }
});

afterAll(async () => { await testPrisma.$disconnect(); });
