import { Request, Response } from 'express';
import { authorize } from '../middleware/authorize';
import { tenantIsolationExtension } from '../middleware/tenantIsolation';
import { runWithSystemDatabaseAccess, runWithTenantContext } from '../utils/tenantContext';

const mockFindUser = jest.fn();
jest.mock('../lib/prisma', () => ({ prisma: { user: { findFirst: (...args: unknown[]) => mockFindUser(...args) }, activityLog: { create: jest.fn() } } }));
jest.mock('../config/env', () => ({ env: {} }));
jest.mock('../lib/logger', () => ({ logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() } }));
jest.mock('@clerk/express', () => ({ createClerkClient: jest.fn(), clerkClient: {} }));

test('inactive owner cannot authorize using a still-valid Clerk token', async () => {
  mockFindUser.mockResolvedValue({ id: 'removed', role: 'OWNER', customPermissions: null, isActive: false });
  const req = { auth: { userId: 'clerk-user', orgId: 'clerk-org' }, organizationId: 'clerk-org', organizationDbId: 'tenant', socket: {} } as unknown as Request;
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;
  const next = jest.fn();
  await authorize('orders:view')(req, res, next);
  expect(next).not.toHaveBeenCalled();
  expect(res.status).toHaveBeenCalledWith(403);
});

test.each([
  ['findMany', { where: { organizationId: 'other' } }],
  ['create', { data: { organizationId: 'other' } }],
  ['createMany', { data: [{ organizationId: 'other' }] }],
  ['update', { where: { id: 'record' }, data: { organizationId: 'other' } }],
  ['upsert', { where: { id: 'record' }, create: { organizationId: 'other' }, update: {} }],
] as const)('rejects conflicting tenant IDs for %s', async (operation, args) => {
  const query = jest.fn();
  await expect(runWithTenantContext({ organizationId: 'clerk-org', organizationDbId: 'tenant' }, () =>
    tenantIsolationExtension.$allModels.$allOperations({ model: 'User', operation, args, query }),
  )).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
});

test('tenant projections are allowed and receive the scoped selector', async () => {
  const query = jest.fn().mockResolvedValue([]);
  await runWithTenantContext({ organizationId: 'clerk-org', organizationDbId: 'tenant' }, () =>
    tenantIsolationExtension.$allModels.$allOperations({ model: 'User', operation: 'findMany', args: { select: { organizationId: true } }, query }),
  );
  expect(query).toHaveBeenCalledWith({ select: { organizationId: true }, where: { organizationId: 'tenant' } });
});

test('tenant-owned queries require an explicit scope outside test fixtures', async () => {
  const previous = process.env['NODE_ENV'];
  process.env['NODE_ENV'] = 'development';
  const query = jest.fn().mockResolvedValue([]);
  try {
    await expect(tenantIsolationExtension.$allModels.$allOperations({
      model: 'User', operation: 'findMany', args: {}, query,
    })).rejects.toThrow('Tenant context required');
    expect(query).not.toHaveBeenCalled();

    await runWithSystemDatabaseAccess('scheduled-job', () =>
      tenantIsolationExtension.$allModels.$allOperations({
        model: 'User', operation: 'findMany', args: {}, query,
      }),
    );
    expect(query).toHaveBeenCalledTimes(1);
  } finally {
    process.env['NODE_ENV'] = previous;
  }
});
