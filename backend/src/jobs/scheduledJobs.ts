/**
 * scheduledJobs — node-cron background tasks.
 * Call startScheduledJobs() once from index.ts after the server starts.
 */
import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import {
  notifyTrialEnding,
  notifyPlanLimitWarning,
  notifyUsageReport,
} from '../services/notificationService';
import { resetMonthlyCounters } from '../services/analyticsService';
import { Prisma } from '@prisma/client';
import { runWithSystemDatabaseAccess } from '../utils/tenantContext';
import { env } from '../config/env';

export async function runScheduledOnce(id: string, task: () => Promise<void>): Promise<boolean> {
  return runWithSystemDatabaseAccess('scheduled-job', async () => {
    try {
      await prisma.scheduledJobRun.create({ data: { id } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }
    try {
      await task();
      await prisma.scheduledJobRun.update({ where: { id }, data: { completedAt: new Date() } });
      return true;
    } catch (error) {
      const failure = error instanceof Error ? error.message.slice(0, 2000) : String(error).slice(0, 2000);
      await prisma.scheduledJobRun.update({ where: { id }, data: { failure } });
      logger.error('[jobs] scheduled job failed; operator review required', { id, failure });
      return false;
    }
  });
}

const utcDay = (): string => new Date().toISOString().slice(0, 10);
const utcMonth = (): string => new Date().toISOString().slice(0, 7);

// ─── Trial ending check (daily at 09:00 UTC) ─────────────────────────────────

async function checkTrialsEnding(): Promise<void> {
  logger.info('[jobs] checkTrialsEnding start');
  const now = new Date();

  for (const daysLeft of [3, 1]) {
    const from = new Date(now);
    from.setDate(from.getDate() + daysLeft);
    from.setHours(0, 0, 0, 0);

    const to = new Date(from);
    to.setHours(23, 59, 59, 999);

    const orgs = await prisma.organization.findMany({
      where: { trialEndsAt: { gte: from, lte: to } },
      select: { id: true, name: true },
    });

    for (const org of orgs) {
      logger.info(`[jobs] trial ending in ${daysLeft}d: ${org.name}`);
      await notifyTrialEnding(org.id, daysLeft);
    }
  }
  logger.info('[jobs] checkTrialsEnding done');
}

// ─── Plan limit check (daily at 10:00 UTC) ───────────────────────────────────

async function checkPlanLimits(): Promise<void> {
  logger.info('[jobs] checkPlanLimits start');

  const orgs = await prisma.organization.findMany({
    where: { plan: { not: 'FREE' } },
    select: {
      id: true,
      maxOrders: true,
      maxCustomers: true,
      maxUsers: true,
      maxInventoryItems: true,
    },
  });

  for (const org of orgs) {
    const [orderCount, customerCount, userCount, inventoryCount] = await Promise.all([
      prisma.order.count({ where: { organizationId: org.id } }),
      prisma.customer.count({ where: { organizationId: org.id } }),
      prisma.user.count({ where: { organizationId: org.id } }),
      prisma.inventoryItem.count({ where: { organizationId: org.id } }),
    ]);

    const checks: { label: string; current: number; max: number | null }[] = [
      { label: 'orders',          current: orderCount,     max: org.maxOrders },
      { label: 'customers',       current: customerCount,  max: org.maxCustomers },
      { label: 'team members',    current: userCount,      max: org.maxUsers },
      { label: 'inventory items', current: inventoryCount, max: org.maxInventoryItems },
    ];

    for (const c of checks) {
      if (!c.max || c.max === -1) continue;
      const pct = Math.round((c.current / c.max) * 100);
      // Only send at the 80% and 90% thresholds (not every day once over)
      if (pct === 80 || pct === 90) {
        await notifyPlanLimitWarning(org.id, {
          limitType: c.label,
          percentage: pct,
          current: c.current,
          max: c.max,
        });
      }
    }
  }
  logger.info('[jobs] checkPlanLimits done');
}

// ─── Weekly usage reports (Mondays at 08:00 UTC) ─────────────────────────────

async function sendWeeklyUsageReports(): Promise<void> {
  logger.info('[jobs] sendWeeklyUsageReports start');

  const orgs = await prisma.organization.findMany({
    where: { plan: { not: 'FREE' } },
    select: { id: true },
  });

  for (const org of orgs) {
    await notifyUsageReport(org.id);
  }

  logger.info(`[jobs] sendWeeklyUsageReports sent to ${orgs.length} orgs`);
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────

export function startScheduledJobs(): void {
  const run = (id: string, task: () => Promise<void>): void => {
    void runScheduledOnce(id, task).catch(error => {
      logger.error('[jobs] scheduled job could not be claimed', { id, error });
    });
  };
  if (env.DEPLOYMENT_PROFILE === 'saas') {
    cron.schedule('0 9 * * *', () => run(`trials:${utcDay()}`, checkTrialsEnding));
    cron.schedule('0 10 * * *', () => run(`limits:${utcDay()}`, checkPlanLimits));
    cron.schedule('0 8 * * 1', () => run(`usage:${utcDay()}`, sendWeeklyUsageReports));
  }
  if (env.AUTH_PROVIDER === 'oidc') {
    cron.schedule('15 2 * * *', () => run(`oidc-cleanup:${utcDay()}`, async () => {
      const expired = { lt: new Date() };
      await prisma.authSession.deleteMany({ where: { expiresAt: expired } });
      await prisma.oidcLogin.deleteMany({ where: { expiresAt: expired } });
    }));
  }

  // 1st of each month at 00:05 UTC — snapshot monthly counters
  cron.schedule('5 0 1 * *', () => {
    run(`monthly:${utcMonth()}`, async () => {
      logger.info('[jobs] snapshotMonthlyCounters start');
      const orgs = await prisma.organization.findMany({ select: { id: true } });
      for (const org of orgs) {
        await resetMonthlyCounters(org.id);
      }
      logger.info(`[jobs] snapshotMonthlyCounters done for ${orgs.length} orgs`);
    });
  });

  logger.info(`[jobs] Scheduled jobs registered (${env.DEPLOYMENT_PROFILE === 'saas' ? 'trials, limits, usage reports, ' : ''}monthly snapshots)`);
}
