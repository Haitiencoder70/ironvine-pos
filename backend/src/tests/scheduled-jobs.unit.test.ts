const create = jest.fn(); const update = jest.fn();
jest.mock('../lib/prisma', () => ({ prisma: { scheduledJobRun: { create: (...args: unknown[]) => create(...args), update: (...args: unknown[]) => update(...args) } } }));
jest.mock('../lib/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
jest.mock('../services/notificationService', () => ({ notifyTrialEnding: jest.fn(), notifyPlanLimitWarning: jest.fn(), notifyUsageReport: jest.fn() }));
jest.mock('../services/analyticsService', () => ({ resetMonthlyCounters: jest.fn() }));
import { Prisma } from '@prisma/client';
import { runScheduledOnce } from '../jobs/scheduledJobs';

beforeEach(() => { jest.clearAllMocks(); create.mockResolvedValue({}); update.mockResolvedValue({}); });

it('runs and records a scheduled job once', async () => {
  const task = jest.fn().mockResolvedValue(undefined);
  await expect(runScheduledOnce('daily:2026-09-22', task)).resolves.toBe(true);
  expect(task).toHaveBeenCalledTimes(1); expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ completedAt: expect.any(Date) }) }));
});

it('skips a job already claimed by another replica', async () => {
  create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' }));
  const task = jest.fn();
  await expect(runScheduledOnce('daily:2026-09-22', task)).resolves.toBe(false);
  expect(task).not.toHaveBeenCalled();
});
