import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { SubscriptionPlan } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import { logger } from '../lib/logger';
import { getStripe, PRICE_IDS, isStripeConfigured } from '../config/stripe';
import { env } from '../config/env';
import { getPlanDbLimits, PLANS } from '../constants/plans';
import { notifySubscriptionConfirmed, notifyPaymentFailed, notifyPaymentSuccess, notifySubscriptionCanceled } from './notificationService';

const STRIPE_OPTIONS = { timeout: 5000, maxNetworkRetries: 0 };
const TERMINAL = new Set(['canceled', 'incomplete_expired']);

function priceIdToPlan(priceId: string | undefined): SubscriptionPlan {
  const entry = Object.entries(PRICE_IDS).find(([, id]) => !!id && id === priceId);
  if (!entry) throw new AppError(503, 'Subscription price is not configured. Contact support.', 'UNKNOWN_SUBSCRIPTION_PRICE');
  return entry[0] as SubscriptionPlan;
}

function validateReturnUrl(value: string, subdomain?: string | null): string {
  const base = new URL(env.FRONTEND_URL);
  let url: URL;
  try { url = new URL(value); } catch { throw new AppError(400, 'Invalid billing return URL.', 'INVALID_RETURN_URL'); }
  const allowed = new Set([base.origin]);
  // A tenant URL is allowed only for this verified organization on the configured app domain.
  const labels = base.hostname.split('.');
  if (subdomain && labels.length >= 3) {
    const tenant = new URL(base.origin);
    tenant.hostname = `${subdomain}.${labels.slice(1).join('.')}`;
    allowed.add(tenant.origin);
  }
  if (!allowed.has(url.origin) || url.username || url.password || !['https:', 'http:'].includes(url.protocol)) {
    throw new AppError(400, 'Billing must return to your application.', 'INVALID_RETURN_URL');
  }
  return url.toString();
}

export async function createCheckoutSession(orgDbId: string, plan: 'STARTER' | 'PRO' | 'ENTERPRISE', returnUrl: string, attemptId: string = randomUUID()): Promise<string> {
  if (!isStripeConfigured) throw new AppError(503, 'Billing is not configured.', 'BILLING_NOT_CONFIGURED');
  const priceId = PRICE_IDS[plan];
  if (!priceId?.startsWith('price_') || priceId.startsWith('price_placeholder')) throw new AppError(503, 'Billing price is not configured.', 'BILLING_NOT_CONFIGURED');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${orgDbId} FOR UPDATE`;
    const org = await tx.organization.findUnique({ where: { id: orgDbId } });
    if (!org) throw new AppError(404, 'Organization not found', 'ORG_NOT_FOUND');
    const validatedReturn = validateReturnUrl(returnUrl, org.subdomain);
    if (org.stripeSubscriptionId) {
      const existing = await getStripe().subscriptions.retrieve(org.stripeSubscriptionId, STRIPE_OPTIONS);
      if (!TERMINAL.has(existing.status)) throw new AppError(409, 'Manage your existing subscription in the billing portal.', 'SUBSCRIPTION_EXISTS');
    }
    let customerId = org.stripeCustomerId;
    if (!customerId) {
      const customer = await getStripe().customers.create({ name: org.name, metadata: { orgDbId } }, { ...STRIPE_OPTIONS, idempotencyKey: `customer-${orgDbId}` });
      customerId = customer.id;
      await tx.organization.update({ where: { id: orgDbId }, data: { stripeCustomerId: customerId } });
    }
    const subscriptions = await getStripe().subscriptions.list({ customer: customerId, status: 'all', limit: 100 }, STRIPE_OPTIONS);
    if (subscriptions.data.some((subscription) => !TERMINAL.has(subscription.status))) throw new AppError(409, 'Manage your existing subscription in the billing portal.', 'SUBSCRIPTION_EXISTS');
    const pending = await getStripe().checkout.sessions.list({ customer: customerId, status: 'open', limit: 100 }, STRIPE_OPTIONS);
    for (const session of pending.data) {
      if (session.mode !== 'subscription') continue;
      if (session.metadata?.plan === plan && session.url) return session.url;
      // Keep a single payable checkout open per customer; never create a second subscription.
      throw new AppError(409, 'A subscription checkout is already open. Complete it or wait for it to expire.', 'CHECKOUT_IN_PROGRESS');
    }
    const success = new URL(validatedReturn); success.searchParams.set('billing', 'success');
    const cancel = new URL(validatedReturn); cancel.searchParams.set('billing', 'canceled');
    const session = await getStripe().checkout.sessions.create({ mode: 'subscription', customer: customerId, line_items: [{ price: priceId, quantity: 1 }], success_url: success.toString(), cancel_url: cancel.toString(), metadata: { orgDbId, plan } }, { ...STRIPE_OPTIONS, idempotencyKey: `checkout-${orgDbId}-${attemptId}` });
    if (!session.url) throw new AppError(502, 'Failed to create checkout.', 'STRIPE_ERROR');
    return session.url;
  }, { timeout: 35000, maxWait: 10000 });
}

export async function createPortalSession(orgDbId: string, returnUrl: string): Promise<string> {
  const org = await prisma.organization.findUnique({ where: { id: orgDbId } });
  if (!org) throw new AppError(404, 'Organization not found', 'ORG_NOT_FOUND');
  const validatedReturn = validateReturnUrl(returnUrl, org.subdomain);
  if (!org.stripeCustomerId) throw new AppError(400, 'Please start a subscription first.', 'NO_SUBSCRIPTION');
  const session = await getStripe().billingPortal.sessions.create({ customer: org.stripeCustomerId, return_url: validatedReturn }, STRIPE_OPTIONS);
  return session.url;
}

function eventSubscription(event: Stripe.Event): { customerId: string | null; subscriptionId: string | null } | null {
  if (event.type.startsWith('customer.subscription.')) {
    const sub = event.data.object as Stripe.Subscription;
    return { customerId: typeof sub.customer === 'string' ? sub.customer : sub.customer.id, subscriptionId: sub.id };
  }
  if (event.type === 'checkout.session.completed' || event.type.startsWith('invoice.')) {
    const object = event.data.object as Stripe.Checkout.Session | Stripe.Invoice;
    return { customerId: typeof object.customer === 'string' ? object.customer : object.customer?.id ?? null, subscriptionId: typeof object.subscription === 'string' ? object.subscription : object.subscription?.id ?? null };
  }
  return null;
}

/** Verified events are deduplicated and reconciled under the same organization lock. */
export async function syncSubscription(event: Stripe.Event): Promise<void> {
  const reference = eventSubscription(event);
  if (!reference?.customerId || !reference.subscriptionId) return;
  const org = await prisma.organization.findUnique({ where: { stripeCustomerId: reference.customerId } });
  if (!org) throw new AppError(503, 'Subscription customer has not been provisioned yet.', 'BILLING_CUSTOMER_NOT_FOUND');
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${org.id} FOR UPDATE`;
    if (await tx.billingHistory.findUnique({ where: { stripeEventId: event.id } })) return null;
    const current = await tx.organization.findUniqueOrThrow({ where: { id: org.id } });
    let subscription = await getStripe().subscriptions.retrieve(reference.subscriptionId!, STRIPE_OPTIONS);
    // Delayed events from an older subscription cannot replace a newer active one.
    if (current.stripeSubscriptionId && current.stripeSubscriptionId !== subscription.id) {
      const stored = await getStripe().subscriptions.retrieve(current.stripeSubscriptionId, STRIPE_OPTIONS);
      if (!TERMINAL.has(stored.status) || stored.created > subscription.created) subscription = stored;
    }
    if ((typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id) !== reference.customerId) throw new AppError(409, 'Subscription customer mismatch.', 'SUBSCRIPTION_CUSTOMER_MISMATCH');
    const plan = TERMINAL.has(subscription.status) ? SubscriptionPlan.FREE : priceIdToPlan(subscription.items.data[0]?.price.id);
    await tx.organization.update({ where: { id: org.id }, data: { plan, ...getPlanDbLimits(plan), stripeSubscriptionId: subscription.id, subscriptionStatus: subscription.status, trialEndsAt: subscription.trial_end ? new Date(subscription.trial_end * 1000) : null, subscriptionEndsAt: subscription.cancel_at ? new Date(subscription.cancel_at * 1000) : null } });
    await tx.billingHistory.create({ data: { organizationId: org.id, event: event.type, fromPlan: current.plan, toPlan: plan, stripeEventId: event.id, metadata: { subscriptionId: subscription.id, status: subscription.status } } });
    return { subscription, plan };
  }, { timeout: 20000, maxWait: 10000 });
  if (!result) return;
  logger.info('Subscription reconciled', { orgId: org.id, plan: result.plan, status: result.subscription.status });
  // Delivery is best effort after commit; notification failure must not replay entitlements.
  try {
    const { subscription, plan } = result;
    if (event.type === 'checkout.session.completed' && ['active', 'trialing'].includes(subscription.status)) {
      await notifySubscriptionConfirmed(org.id, { planName: PLANS[plan].name, planFeatures: [...PLANS[plan].features], amountCents: subscription.items.data[0]?.price.unit_amount ?? 0, nextBillingDate: new Date(subscription.current_period_end * 1000) });
      const { sendPlatformUpgradeNotification } = await import('./provisioningService');
      await sendPlatformUpgradeNotification({ orgName: org.name, orgSlug: org.slug, newPlan: plan, subscriptionStatus: subscription.status, amountCents: subscription.items.data[0]?.price.unit_amount ?? 0, stripeCustomerId: reference.customerId, stripeSubscriptionId: subscription.id });
    } else if (event.type === 'invoice.payment_failed' && subscription.status === 'past_due') {
      await notifyPaymentFailed(org.id, { amountCents: (event.data.object as Stripe.Invoice).amount_due });
    } else if (event.type === 'invoice.payment_succeeded') {
      const invoice = event.data.object as Stripe.Invoice;
      await notifyPaymentSuccess(org.id, { amountCents: invoice.amount_paid, invoiceUrl: invoice.hosted_invoice_url ?? undefined, billingDate: new Date(invoice.created * 1000) });
    } else if (event.type === 'customer.subscription.deleted' && subscription.status === 'canceled') {
      await notifySubscriptionCanceled(org.id, new Date((subscription.ended_at ?? event.created) * 1000));
    }
  } catch (error) { logger.error('Billing notification failed after reconciliation', { error, eventId: event.id }); }
}

export async function handlePaymentFailed(event: Stripe.Event): Promise<void> { await syncSubscription(event); }
