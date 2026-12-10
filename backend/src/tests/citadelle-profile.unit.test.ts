import type { Request, Response } from 'express';
import request from 'supertest';

jest.mock('../lib/prisma', () => ({ prisma: {
  organization: { findUnique: jest.fn(async () => ({ id: 'org_local', clerkOrgId: 'clerk_local', plan: 'FREE', trialEndsAt: new Date('2000-01-01'), subscriptionStatus: null })) },
  activityLog: { create: jest.fn(async () => ({})) },
} }));
jest.mock('../services/membershipService', () => ({ resolveActiveMembership: jest.fn(async () => ({ id: 'staff_local', role: 'STAFF', customPermissions: { 'pos:create': true } })) }));

describe('Citadelle profile', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.resetModules();
    jest.clearAllMocks();
  });

  it('accepts production startup configuration without Stripe credentials', () => {
    process.env.NODE_ENV = 'production';
    process.env.DEPLOYMENT_PROFILE = 'citadelle';
    process.env.CITADELLE_ORGANIZATION_ID = 'org_local';
    process.env.DATABASE_URL = 'postgresql://local:local@localhost:5432/printflow';
    process.env.CLERK_SECRET_KEY = 'clerk_test_key';
    process.env.CLERK_PUBLISHABLE_KEY = 'pk_test_key';
    process.env.S3_BUCKET = 'public';
    process.env.S3_PRIVATE_BUCKET = 'private';
    process.env.S3_ACCESS_KEY = 'local';
    process.env.S3_SECRET_KEY = 'local';
    process.env.S3_ENDPOINT = 'http://localhost:9000';
    process.env.S3_PUBLIC_URL = 'http://localhost:9000/public';
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;

    expect(() => require('../config/env')).not.toThrow();
    expect(() => require('../config/stripe')).not.toThrow();
    expect(() => require('../app')).not.toThrow();
  });

  it('allows business writes for an expired trial without querying entitlements', async () => {
    process.env.DEPLOYMENT_PROFILE = 'citadelle';
    process.env.CITADELLE_ORGANIZATION_ID = 'org_local';
    const { checkSubscriptionWriteAccess, assertOrganizationEntitlement } = require('../middleware/usage') as typeof import('../middleware/usage');
    const next = jest.fn();
    await checkSubscriptionWriteAccess({ method: 'POST', originalUrl: '/api/pos/sale', organizationDbId: 'org_local' } as Request, {} as Response, next);
    expect(next).toHaveBeenCalledWith();
    expect(() => assertOrganizationEntitlement({ plan: 'FREE', trialEndsAt: new Date('2000-01-01'), subscriptionStatus: null })).not.toThrow();
  });

  it('still requires Stripe credentials for a SaaS production profile', () => {
    process.env.NODE_ENV = 'production';
    process.env.DEPLOYMENT_PROFILE = 'saas';
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    expect(() => require('../config/env')).toThrow(/STRIPE_SECRET_KEY is required in production/);
  });

  it('rejects a Clerk session for a different organization', async () => {
    process.env.DEPLOYMENT_PROFILE = 'citadelle';
    process.env.CITADELLE_ORGANIZATION_ID = 'org_local';
    const { injectTenant } = require('../middleware/tenant') as typeof import('../middleware/tenant');
    const next = jest.fn();
    await injectTenant({ auth: { userId: 'staff', orgId: 'clerk_other' }, hostname: 'pos.local', headers: {} } as unknown as Request, {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ code: 'ORG_MISMATCH' });
  });

  it('authorizes a staff member with POS permission and skips subscription quotas', async () => {
    process.env.DEPLOYMENT_PROFILE = 'citadelle';
    process.env.CITADELLE_ORGANIZATION_ID = 'org_local';
    const { authorize } = require('../middleware/authorize') as typeof import('../middleware/authorize');
    const { assertResourceCapacity } = require('../middleware/usage') as typeof import('../middleware/usage');
    const next = jest.fn();
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;
    await authorize('pos:create')({ auth: { userId: 'staff', orgId: 'clerk_local' }, organizationId: 'clerk_local', organizationDbId: 'org_local' } as unknown as Request, response, next);
    expect(next).toHaveBeenCalledWith();
    const tx = { $queryRaw: jest.fn(), organization: { findUnique: jest.fn() } };
    await expect(assertResourceCapacity(tx as never, 'org_local', 'orders')).resolves.toBeUndefined();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('keeps permission denial and its audit record active', async () => {
    process.env.DEPLOYMENT_PROFILE = 'citadelle';
    process.env.CITADELLE_ORGANIZATION_ID = 'org_local';
    const { resolveActiveMembership } = require('../services/membershipService') as { resolveActiveMembership: jest.Mock };
    resolveActiveMembership.mockResolvedValueOnce({ id: 'staff_local', role: 'STAFF', customPermissions: null });
    const { prisma } = require('../lib/prisma') as { prisma: { activityLog: { create: jest.Mock } } };
    const { authorize } = require('../middleware/authorize') as typeof import('../middleware/authorize');
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;
    await authorize('pos:create')({ auth: { userId: 'staff', orgId: 'clerk_local' }, organizationId: 'clerk_local', organizationDbId: 'org_local', path: '/sale', method: 'POST', ip: '127.0.0.1' } as unknown as Request, response, jest.fn());
    expect(response.status).toHaveBeenCalledWith(403);
    expect(prisma.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'PERMISSION_DENIED', organizationId: 'org_local' }) }));
  });

  it('does not mount public signup or subscription billing APIs', async () => {
    process.env.DEPLOYMENT_PROFILE = 'citadelle';
    process.env.CITADELLE_ORGANIZATION_ID = 'org_local';
    process.env.S3_BUCKET = 'public';
    process.env.S3_PRIVATE_BUCKET = 'private';
    process.env.S3_ACCESS_KEY = 'local';
    process.env.S3_SECRET_KEY = 'local';
    const { app } = require('../app') as typeof import('../app');
    const plans = await request(app).get('/api/billing/plans');
    const signup = await request(app).post('/api/organizations').send({ name: 'Another shop' });
    expect(plans.status).toBe(404);
    expect(signup.status).toBe(404);
    expect(signup.body.code).toBe('PROFILE_ROUTE_DISABLED');
  });
});
