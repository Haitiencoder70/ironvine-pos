import { Resend } from 'resend';
import { SubscriptionPlan } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { AppError } from '../middleware/errorHandler';
import { env } from '../config/env';
import { createOrganization } from './organizationService';
import { upgradeSubscription, cancelSubscription } from './stripeService';
import { PRICE_IDS } from '../config/stripe';

const resendKey = process.env['RESEND_API_KEY'] ?? (
  process.env['NODE_ENV'] === 'production'
    ? (() => { throw new Error('RESEND_API_KEY is required in production'); })()
    : 're_dummy_key'
);
const resend = new Resend(resendKey as string);

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ProvisionInput {
  clerkOrgId:       string;
  slug:             string;
  name:             string;
  ownerClerkUserId: string;
  ownerEmail:       string;
  ownerFirstName:   string;
  ownerLastName:    string;
  plan?:            SubscriptionPlan;
}

// ─── Default product categories for T-shirt printing shops ───────────────────

const DEFAULT_CATEGORIES = [
  { name: 'Screen Print',        icon: '🖨️',  displayOrder: 1 },
  { name: 'DTF Transfer',        icon: '🔥',  displayOrder: 2 },
  { name: 'Heat Transfer Vinyl', icon: '✂️',  displayOrder: 3 },
  { name: 'Embroidery',          icon: '🧵',  displayOrder: 4 },
  { name: 'Sublimation',         icon: '🌈',  displayOrder: 5 },
  { name: 'Direct-to-Garment',   icon: '👕',  displayOrder: 6 },
  { name: 'Blank Garment',       icon: '📦',  displayOrder: 7 },
  { name: 'Accessories',         icon: '🎒',  displayOrder: 8 },
] as const;

// ─── Plan limit maps (derived from canonical plans.ts) ────────────────────────

const VALID_UPGRADES: Record<SubscriptionPlan, SubscriptionPlan[]> = {
  FREE:       ['STARTER', 'PRO', 'ENTERPRISE'],
  STARTER:    ['PRO', 'ENTERPRISE'],
  PRO:        ['ENTERPRISE'],
  ENTERPRISE: [],
};

const VALID_DOWNGRADES: Record<SubscriptionPlan, SubscriptionPlan[]> = {
  FREE:       [],
  STARTER:    ['FREE'],
  PRO:        ['STARTER', 'FREE'],
  ENTERPRISE: ['PRO', 'STARTER', 'FREE'],
};

// ─── Email helpers ────────────────────────────────────────────────────────────

async function sendWelcomeEmail(to: string, firstName: string, orgName: string, slug: string): Promise<void> {
  const rootDomain = (() => {
    try {
      return new URL(env.FRONTEND_URL).hostname.split('.').slice(-2).join('.');
    } catch {
      return 'printflowpos.com';
    }
  })();
  const dashboardUrl = `https://${slug}.${rootDomain}/dashboard`;
  const html = `
<!DOCTYPE html><html><head><style>
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f9fafb;margin:0;padding:40px 20px}
.c{max-width:600px;margin:0 auto;background:#fff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden}
.h{background:#2563eb;padding:36px 40px;text-align:center}
.h h1{color:#fff;margin:0;font-size:24px;font-weight:700}
.b{padding:40px;color:#374151;font-size:15px;line-height:1.7}
.step{background:#f0f9ff;border-left:4px solid #2563eb;padding:12px 16px;margin:12px 0;border-radius:0 6px 6px 0}
.btn{display:inline-block;background:#2563eb;color:#fff;padding:14px 32px;text-decoration:none;border-radius:6px;font-weight:600;margin-top:28px}
.f{text-align:center;padding:16px 40px;color:#9ca3af;font-size:13px;border-top:1px solid #f3f4f6}
</style></head><body>
<div class="c">
  <div class="h"><h1>Welcome to PrintFlow POS!</h1></div>
  <div class="b">
    <p>Hi ${firstName},</p>
    <p>Your workspace <strong>${orgName}</strong> is ready. Here's how to get started:</p>
    <div class="step">📦 <strong>Step 1:</strong> Add your inventory items in the Inventory section.</div>
    <div class="step">👥 <strong>Step 2:</strong> Import or create your first customers.</div>
    <div class="step">🛒 <strong>Step 3:</strong> Create your first order and watch it flow through production.</div>
    <div class="step">⚙️ <strong>Step 4:</strong> Customise your settings (tax rate, branding, notifications).</div>
    <div style="text-align:center"><a href="${dashboardUrl}" class="btn">Go to Dashboard →</a></div>
  </div>
  <div class="f">PrintFlow POS - Your workspace: ${slug}.${rootDomain}</div>
</div>
</body></html>`;

  try {
    await resend.emails.send({
      from:    'PrintFlow POS <welcome@printflowpos.com>',
      to,
      subject: `Your PrintFlow POS workspace is ready - ${orgName}`,
      html,
    });
  } catch (err) {
    logger.error('Failed to send provisioning welcome email', { err, to });
  }
}

// ─── Platform-owner notifications (internal, non-blocking) ──────────────────

async function sendPlatformSignupNotification(input: ProvisionInput): Promise<void> {
  const to = env.PLATFORM_NOTIFY_EMAIL;
  if (!to) return;

  const plan = input.plan ?? 'FREE';
  const html = `
<!DOCTYPE html><html><head><style>
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f9fafb;margin:0;padding:40px 20px}
.c{max-width:600px;margin:0 auto;background:#fff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden}
.h{background:#7c3aed;padding:30px 40px;text-align:center}
.h h1{color:#fff;margin:0;font-size:22px;font-weight:600}
.b{padding:36px 40px;color:#374151;font-size:15px;line-height:1.6}
.row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #f3f4f6}
.label{color:#6b7280;font-size:14px}.val{font-weight:600}
.f{text-align:center;padding:16px 40px;color:#9ca3af;font-size:13px;border-top:1px solid #f3f4f6}
</style></head><body>
<div class="c">
  <div class="h"><h1>New Organization Signed Up</h1></div>
  <div class="b">
    <div class="row"><span class="label">Organization</span><span class="val">${input.name}</span></div>
    <div class="row"><span class="label">Slug</span><span class="val">${input.slug}</span></div>
    <div class="row"><span class="label">Owner</span><span class="val">${input.ownerFirstName} ${input.ownerLastName}</span></div>
    <div class="row"><span class="label">Owner Email</span><span class="val">${input.ownerEmail}</span></div>
    <div class="row"><span class="label">Plan</span><span class="val">${plan}</span></div>
  </div>
  <div class="f">PrintFlow POS — Internal Notification</div>
</div>
</body></html>`;

  try {
    await resend.emails.send({
      from: 'PrintFlow POS <noreply@printflowpos.com>',
      to,
      subject: `[New Signup] ${input.name} (${plan})`,
      html,
    });
  } catch (err) {
    logger.warn('Platform signup notification failed — non-blocking', { err, to });
  }
}

export async function sendPlatformUpgradeNotification(opts: {
  orgName: string;
  orgSlug: string;
  newPlan: string;
  subscriptionStatus: string;
  amountCents: number;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
}): Promise<void> {
  const to = env.PLATFORM_NOTIFY_EMAIL;
  if (!to) return;

  const amount = `$${(opts.amountCents / 100).toFixed(2)}/mo`;
  const html = `
<!DOCTYPE html><html><head><style>
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f9fafb;margin:0;padding:40px 20px}
.c{max-width:600px;margin:0 auto;background:#fff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden}
.h{background:#16a34a;padding:30px 40px;text-align:center}
.h h1{color:#fff;margin:0;font-size:22px;font-weight:600}
.b{padding:36px 40px;color:#374151;font-size:15px;line-height:1.6}
.row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #f3f4f6}
.label{color:#6b7280;font-size:14px}.val{font-weight:600}
.f{text-align:center;padding:16px 40px;color:#9ca3af;font-size:13px;border-top:1px solid #f3f4f6}
</style></head><body>
<div class="c">
  <div class="h"><h1>New Paid Subscription</h1></div>
  <div class="b">
    <div class="row"><span class="label">Organization</span><span class="val">${opts.orgName}</span></div>
    <div class="row"><span class="label">Slug</span><span class="val">${opts.orgSlug}</span></div>
    <div class="row"><span class="label">Plan</span><span class="val">${opts.newPlan}</span></div>
    <div class="row"><span class="label">Amount</span><span class="val">${amount}</span></div>
    <div class="row"><span class="label">Status</span><span class="val">${opts.subscriptionStatus}</span></div>
    <div class="row"><span class="label">Stripe Customer</span><span class="val">${opts.stripeCustomerId}</span></div>
    <div class="row"><span class="label">Subscription</span><span class="val">${opts.stripeSubscriptionId}</span></div>
  </div>
  <div class="f">PrintFlow POS — Internal Notification</div>
</div>
</body></html>`;

  try {
    await resend.emails.send({
      from: 'PrintFlow POS <noreply@printflowpos.com>',
      to,
      subject: `[Paid Upgrade] ${opts.orgName} → ${opts.newPlan} (${amount})`,
      html,
    });
  } catch (err) {
    logger.warn('Platform upgrade notification failed — non-blocking', { err, to });
  }
}

// ─── provisionNewOrganization ─────────────────────────────────────────────────

export async function provisionNewOrganization(input: ProvisionInput): Promise<{ organizationId: string; userId: string }> {
  const { organization, owner } = await createOrganization({
    clerkOrgId:       input.clerkOrgId,
    name:             input.name,
    slug:             input.slug,
    ownerClerkUserId: input.ownerClerkUserId,
    ownerEmail:       input.ownerEmail,
    ownerFirstName:   input.ownerFirstName,
    ownerLastName:    input.ownerLastName,
    plan:             input.plan ?? 'FREE',
  });

  const orgId = organization.id;

  // Seed default product categories
  await prisma.productCategory.createMany({
    data: DEFAULT_CATEGORIES.map((cat) => ({
      organizationId: orgId,
      name:           cat.name,
      icon:           cat.icon,
      displayOrder:   cat.displayOrder,
      isActive:       true,
    })),
    skipDuplicates: true,
  });

  logger.info('Default categories provisioned', { orgId, count: DEFAULT_CATEGORIES.length });

  // Send welcome email (non-fatal)
  await sendWelcomeEmail(input.ownerEmail, input.ownerFirstName, input.name, input.slug);

  // Notify platform owner (non-fatal)
  await sendPlatformSignupNotification(input);

  logger.info('Organisation provisioned', { orgId, slug: input.slug });
  return { organizationId: orgId, userId: owner.id };
}

// ─── upgradeOrganization ──────────────────────────────────────────────────────

export async function upgradeOrganization(orgDbId: string, newPlan: SubscriptionPlan, performedBy: string): Promise<void> {
  const org = await prisma.organization.findUnique({ where: { id: orgDbId } });
  if (!org) throw new AppError(404, 'Organisation not found.', 'ORG_NOT_FOUND');
  if (!org.stripeSubscriptionId) throw new AppError(400, 'Use checkout to start a paid subscription.', 'NO_SUBSCRIPTION');
  if (!VALID_UPGRADES[org.plan].includes(newPlan) || newPlan === 'FREE') throw new AppError(400, 'Invalid upgrade.', 'INVALID_UPGRADE');
  const priceId = PRICE_IDS[newPlan];
  if (!priceId) throw new AppError(503, 'Billing price is not configured.', 'BILLING_NOT_CONFIGURED');
  await upgradeSubscription(orgDbId, priceId);
  logger.info('Subscription upgrade requested; awaiting Stripe reconciliation', { orgDbId, newPlan, performedBy });
}

export async function downgradeOrganization(orgDbId: string, newPlan: SubscriptionPlan, performedBy: string): Promise<void> {
  const org = await prisma.organization.findUnique({ where: { id: orgDbId } });
  if (!org) throw new AppError(404, 'Organisation not found.', 'ORG_NOT_FOUND');
  if (!org.stripeSubscriptionId) throw new AppError(400, 'No subscription to change.', 'NO_SUBSCRIPTION');
  if (!VALID_DOWNGRADES[org.plan].includes(newPlan)) throw new AppError(400, 'Invalid downgrade.', 'INVALID_DOWNGRADE');
  if (newPlan === 'FREE') await cancelSubscription(orgDbId);
  else {
    const priceId = PRICE_IDS[newPlan];
    if (!priceId) throw new AppError(503, 'Billing price is not configured.', 'BILLING_NOT_CONFIGURED');
    await upgradeSubscription(orgDbId, priceId);
  }
  logger.info('Subscription downgrade requested; awaiting Stripe reconciliation', { orgDbId, newPlan, performedBy });
}
