import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { AppError } from './errorHandler';
import { logger } from '../lib/logger';
import type { Organization } from '@prisma/client';
import { env } from '../config/env';

/** Quotas reset at midnight UTC on the first day of each calendar month. */
export function currentOrderPeriod(now = new Date()): { gte: Date; lt: Date } {
  return { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), lt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}

export function assertOrganizationEntitlement(org: { plan: string; trialEndsAt: Date | null; subscriptionStatus: string | null }, now = new Date()): void {
  if (env.DEPLOYMENT_PROFILE === 'citadelle') return;
  if (org.plan === 'FREE') {
    if (!org.trialEndsAt || org.trialEndsAt <= now) throw new AppError(402, 'Your trial has expired. Please upgrade to continue.', 'TRIAL_EXPIRED');
  } else if (org.subscriptionStatus !== 'active' && org.subscriptionStatus !== 'trialing') {
    throw new AppError(402, 'Your subscription needs attention. Open Billing to restore access.', 'SUBSCRIPTION_INACTIVE');
  }
}

export type QuotaResource = 'orders' | 'customers' | 'inventoryItems' | 'users';
interface QuotaTransaction {
  $queryRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  organization: { findUnique(args: { where: { id: string } }): Promise<Organization | null> };
  order: { count(args: { where: { organizationId: string; createdAt: { gte: Date; lt: Date } } }): Promise<number> };
  customer: { count(args: { where: { organizationId: string } }): Promise<number> };
  inventoryItem: { count(args: { where: { organizationId: string } }): Promise<number> };
  user: { count(args: { where: { organizationId: string; isActive: boolean } }): Promise<number> };
}

/** Call inside the same transaction as insertion. All quota writers take this lock first. */
export async function assertResourceCapacity(tx: QuotaTransaction, orgDbId: string, resource: QuotaResource, incoming = 1): Promise<void> {
  if (env.DEPLOYMENT_PROFILE === 'citadelle') return;
  await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${orgDbId} FOR UPDATE`;
  const org = await tx.organization.findUnique({ where: { id: orgDbId } });
  if (!org) throw new AppError(404, 'Organisation not found.', 'ORG_NOT_FOUND');
  assertOrganizationEntitlement(org);
  const fields = { orders: 'maxOrders', customers: 'maxCustomers', inventoryItems: 'maxInventoryItems', users: 'maxUsers' } as const;
  const max = org[fields[resource]];
  if (max === -1) return;
  const where = { organizationId: orgDbId };
  const current = resource === 'orders' ? await tx.order.count({ where: { ...where, createdAt: currentOrderPeriod() } })
    : resource === 'customers' ? await tx.customer.count({ where })
      : resource === 'inventoryItems' ? await tx.inventoryItem.count({ where })
        : await tx.user.count({ where: { ...where, isActive: true } });
  if (current + incoming > max) throw new AppError(402, upgradeMessage(resource, current, max, org.plan), 'PLAN_LIMIT_REACHED');
}

/** Mount after active membership; reads and explicit billing recovery stay available. */
export async function checkSubscriptionWriteAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (env.DEPLOYMENT_PROFILE === 'citadelle') return next();
  const path = req.originalUrl.split('?')[0].replace(/\/$/, '');
  const recovery = new Set(['/api/billing/checkout', '/api/billing/portal']);
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || recovery.has(path)) return next();
  await checkTrialExpiry(req, res, next);
}

/**
 * Subscription plan limits — mirrors the values in SUBSCRIPTION_LIMITS but
 * stored directly on the Organisation row so they can be overridden per-tenant
 * without a code deploy.
 *
 * A limit of -1 means unlimited.
 */

interface OrgLimits {
  plan: string;
  maxUsers: number;
  maxOrders: number;
  maxInventoryItems: number;
  maxCustomers: number;
  storageLimit: number; // bytes
}

async function fetchOrgLimits(orgDbId: string): Promise<OrgLimits | null> {
  return prisma.organization.findUnique({
    where: { id: orgDbId },
    select: {
      plan: true,
      maxUsers: true,
      maxOrders: true,
      maxInventoryItems: true,
      maxCustomers: true,
      storageLimit: true,
    },
  });
}

function upgradeMessage(resource: string, current: number, max: number, plan: string): string {
  return (
    `Plan limit reached for "${resource}": ${current}/${max} used (${plan} plan). ` +
    'Please upgrade your subscription to continue.'
  );
}

/**
 * Generic limit checker factory.
 * Resolves `orgDbId` from `req.organizationDbId`, loads the org's limits,
 * counts the current usage, and calls next() or returns 402.
 */
function buildChecker(
  resource: string,
  limitField: keyof OrgLimits,
  counter: (orgDbId: string) => Promise<number>,
) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    if (env.DEPLOYMENT_PROFILE === 'citadelle') return next();
    const orgDbId = req.organizationDbId;
    if (!orgDbId) {
      return next(new AppError(500, 'Organisation context missing.', 'NO_ORG'));
    }

    try {
      const org = await fetchOrgLimits(orgDbId);
      if (!org) {
        return next(new AppError(404, 'Organisation not found.', 'ORG_NOT_FOUND'));
      }

      const max = org[limitField] as number;
      if (max === -1) return next(); // unlimited

      const current = await counter(orgDbId);
      if (current >= max) {
        return next(
          new AppError(
            402,
            upgradeMessage(resource, current, max, org.plan),
            'PLAN_LIMIT_REACHED',
          ),
        );
      }

      next();
    } catch (error) {
      logger.error('Failed to check usage limit', { error, resource, orgDbId });
      next(new AppError(500, 'Failed to enforce plan limits.', 'LIMIT_CHECK_ERROR'));
    }
  };
}

/**
 * Middleware: reject with 402 if the org is on the FREE plan and the 14-day
 * trial has expired. Apply before any mutation route on the FREE plan.
 */
export async function checkTrialExpiry(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (env.DEPLOYMENT_PROFILE === 'citadelle') return next();
  const orgDbId = req.organizationDbId;
  if (!orgDbId) return next(new AppError(500, 'Organisation context missing.', 'NO_ORG'));

  try {
    const org = await prisma.organization.findUnique({
      where: { id: orgDbId },
      select: { plan: true, trialEndsAt: true, subscriptionStatus: true },
    });
    if (!org) return next(new AppError(404, 'Organisation not found.', 'ORG_NOT_FOUND'));

    assertOrganizationEntitlement(org);
    next();
  } catch (error) {
    if (error instanceof AppError) return next(error);
    logger.error('Failed to check trial expiry', { error, orgDbId });
    next(new AppError(500, 'Failed to enforce trial limits.', 'TRIAL_CHECK_ERROR'));
  }
}

/**
 * Middleware: reject with 402 if the org has reached its user seat limit.
 * Apply before the "create user / accept invite" handler.
 */
export const checkUserLimit = buildChecker(
  'users',
  'maxUsers',
  (orgDbId) => prisma.user.count({ where: { organizationId: orgDbId, isActive: true } }),
);

/**
 * Middleware: reject with 402 if the org has reached its order limit.
 * Apply before the "create order" handler.
 */
export const checkOrderLimit = buildChecker(
  'orders',
  'maxOrders',
  (orgDbId) => prisma.order.count({ where: { organizationId: orgDbId, createdAt: currentOrderPeriod() } }),
);

/**
 * Middleware: reject with 402 if the org has reached its inventory-item limit.
 * Apply before the "create inventory item" handler.
 */
export const checkInventoryLimit = buildChecker(
  'inventoryItems',
  'maxInventoryItems',
  (orgDbId) => prisma.inventoryItem.count({ where: { organizationId: orgDbId } }),
);

/**
 * Middleware: reject with 402 if the org has reached its customer limit.
 * Apply before the "create customer" handler.
 */
export const checkCustomerLimit = buildChecker(
  'customers',
  'maxCustomers',
  (orgDbId) => prisma.customer.count({ where: { organizationId: orgDbId } }),
);

/**
 * Middleware: reject with 402 if the org has reached its storage quota.
 * `req.body.fileSizeBytes` must be set by an upstream middleware (e.g. multer)
 * before this middleware runs.
 *
 * Apply before the "upload image / file" handler.
 */
export async function checkStorageLimit(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (env.DEPLOYMENT_PROFILE === 'citadelle') return next();
  const orgDbId = req.organizationDbId;
  if (!orgDbId) {
    return next(new AppError(500, 'Organisation context missing.', 'NO_ORG'));
  }

  try {
    const org = await fetchOrgLimits(orgDbId);
    if (!org) {
      return next(new AppError(404, 'Organisation not found.', 'ORG_NOT_FOUND'));
    }

    const limitBytes = org.storageLimit;
    if (limitBytes === -1) return next(); // unlimited

    // Sum the size of all stored images for this org
    const result = await prisma.image.aggregate({
      _sum: { fileSize: true },
      where: { organizationId: orgDbId },
    });

    const usedBytes  = result._sum?.fileSize ?? 0;
    const incomingBytes: number = (req.body as Record<string, unknown>)?.['fileSizeBytes'] as number ?? 0;

    if (usedBytes + incomingBytes > limitBytes) {
      const usedMB  = Math.round(usedBytes  / 1024 / 1024);
      const limitMB = Math.round(limitBytes / 1024 / 1024);
      return next(
        new AppError(
          402,
          `Storage limit reached: ${usedMB} MB used of ${limitMB} MB (${org.plan} plan). ` +
            'Please upgrade your subscription or delete unused files.',
          'STORAGE_LIMIT_REACHED',
        ),
      );
    }

    next();
  } catch (error) {
    logger.error('Failed to check storage limit', { error, orgDbId });
    next(new AppError(500, 'Failed to enforce storage limits.', 'LIMIT_CHECK_ERROR'));
  }
}
