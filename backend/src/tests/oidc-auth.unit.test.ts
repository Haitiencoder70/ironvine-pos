import type { Request, Response } from 'express';

jest.mock('../lib/prisma', () => ({ prisma: {
  organization: { findUnique: jest.fn() },
  activityLog: { create: jest.fn() },
  authSession: { findUnique: jest.fn(), create: jest.fn(), deleteMany: jest.fn() },
  authIdentity: { findUnique: jest.fn() },
  oidcLogin: { findUnique: jest.fn(), deleteMany: jest.fn(), create: jest.fn() },
  $transaction: jest.fn(),
} }));
jest.mock('../services/membershipService', () => ({
  resolveActiveMembership: jest.fn(async () => ({ id: 'staff-internal', role: 'STAFF', customPermissions: { 'pos:create': true }, isActive: true })),
}));

const previous = { ...process.env };
beforeAll(() => {
  process.env.NODE_ENV = 'test';
  process.env.DEPLOYMENT_PROFILE = 'citadelle';
  process.env.AUTH_PROVIDER = 'oidc';
  process.env.CITADELLE_ORGANIZATION_ID = 'org_local';
  process.env.FRONTEND_URL = 'http://localhost:5173';
  process.env.OIDC_ISSUER_URL = 'https://identity.example.test/application/o/printflow/';
  process.env.OIDC_CLIENT_ID = 'printflow';
  process.env.OIDC_CLIENT_SECRET = 'test-secret';
  process.env.OIDC_REDIRECT_URI = 'http://localhost:5173/api/oidc/callback';
  process.env.OIDC_POST_LOGOUT_REDIRECT_URI = 'http://localhost:5173/sign-in';
});
afterAll(() => { process.env = previous; });

function response(): Response {
  return { append: jest.fn(), setHeader: jest.fn(), redirect: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;
}

it('rejects cross-origin and missing-origin business writes', () => {
  const { localOriginGuard } = require('../services/oidcAuth') as typeof import('../services/oidcAuth');
  for (const origin of ['https://evil.example', undefined]) {
    const res = response();
    localOriginGuard({ method: 'POST', headers: { origin } } as Request, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(403);
  }
});

it('rejects callback state that is not bound to the browser', async () => {
  const { finishLogin } = require('../services/oidcAuth') as typeof import('../services/oidcAuth');
  const next = jest.fn();
  await finishLogin({ query: { state: 'attacker' }, headers: { cookie: 'pf_oidc_state=browser' } } as unknown as Request, response(), next);
  expect(next.mock.calls[0][0]).toMatchObject({ code: 'OIDC_STATE_INVALID' });
});

it('does not accept an unlinked OIDC identity', async () => {
  const { prisma } = require('../lib/prisma') as { prisma: Record<string, jest.Mock | Record<string, jest.Mock>> };
  const oidc = require('openid-client') as { discovery: jest.Mock; authorizationCodeGrant: jest.Mock };
  oidc.discovery.mockResolvedValue({ serverMetadata: () => ({ issuer: process.env.OIDC_ISSUER_URL }) });
  oidc.authorizationCodeGrant.mockResolvedValue({ claims: () => ({ iss: process.env.OIDC_ISSUER_URL, sub: 'unapproved-subject' }) });
  const db = prisma as unknown as {
    $transaction: jest.Mock;
    oidcLogin: { findUnique: jest.Mock; deleteMany: jest.Mock };
    authIdentity: { findUnique: jest.Mock };
  };
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn({ oidcLogin: db.oidcLogin }));
  db.oidcLogin.findUnique.mockResolvedValue({ organizationId: 'org_local', verifier: 'verifier', nonce: 'nonce', expiresAt: new Date(Date.now() + 60_000) });
  db.oidcLogin.deleteMany.mockResolvedValue({ count: 1 });
  db.authIdentity.findUnique.mockResolvedValue(null);
  const { finishLogin } = require('../services/oidcAuth') as typeof import('../services/oidcAuth');
  const next = jest.fn();
  await finishLogin({ query: { state: 'a'.repeat(43) }, originalUrl: `/api/oidc/callback?state=${'a'.repeat(43)}&code=code`,
    headers: { cookie: `pf_oidc_state=${'a'.repeat(43)}` } } as unknown as Request, response(), next);
  expect(next.mock.calls[0][0]).toMatchObject({ code: 'OIDC_EMPLOYEE_NOT_LINKED' });
});

it('creates a session only for an explicitly linked active employee', async () => {
  const { prisma } = require('../lib/prisma') as { prisma: {
    authIdentity: { findUnique: jest.Mock };
    authSession: { create: jest.Mock };
    oidcLogin: { findUnique: jest.Mock; deleteMany: jest.Mock };
    $transaction: jest.Mock;
  } };
  const oidc = require('openid-client') as { discovery: jest.Mock; authorizationCodeGrant: jest.Mock };
  oidc.discovery.mockResolvedValue({ serverMetadata: () => ({ issuer: process.env.OIDC_ISSUER_URL }) });
  oidc.authorizationCodeGrant.mockResolvedValue({ claims: () => ({ iss: process.env.OIDC_ISSUER_URL, sub: 'approved-subject' }) });
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn({ oidcLogin: prisma.oidcLogin }));
  prisma.oidcLogin.findUnique.mockResolvedValue({ organizationId: 'org_local', verifier: 'verifier', nonce: 'nonce', expiresAt: new Date(Date.now() + 60_000) });
  prisma.oidcLogin.deleteMany.mockResolvedValue({ count: 1 });
  prisma.authIdentity.findUnique.mockResolvedValue({ userId: 'employee-internal', organizationId: 'org_local', user: { id: 'employee-internal', organizationId: 'org_local', isActive: true } });
  prisma.authSession.create.mockResolvedValue({});
  const { finishLogin } = require('../services/oidcAuth') as typeof import('../services/oidcAuth');
  const res = response();
  const next = jest.fn();
  await finishLogin({ query: { state: 'a'.repeat(43) }, originalUrl: `/api/oidc/callback?state=${'a'.repeat(43)}&code=code`,
    headers: { cookie: `pf_oidc_state=${'a'.repeat(43)}` } } as unknown as Request, res, next);
  expect(next).not.toHaveBeenCalled();
  expect(prisma.authSession.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'employee-internal', organizationId: 'org_local' }) });
  expect(res.append).toHaveBeenCalledWith('Set-Cookie', expect.stringMatching(/^pf_session=.+; Max-Age=28800; Path=\/; HttpOnly; SameSite=Lax$/));
  expect(res.redirect).toHaveBeenCalledWith('http://localhost:5173/dashboard');
});

it('rejects an expired or inactive local session', async () => {
  const { prisma } = require('../lib/prisma') as { prisma: { authSession: { findUnique: jest.Mock } } };
  const { readLocalSession } = require('../services/oidcAuth') as typeof import('../services/oidcAuth');
  prisma.authSession.findUnique.mockResolvedValue({ expiresAt: new Date(Date.now() - 1000), user: { isActive: true, organizationId: 'org_local' } });
  const req = { headers: { cookie: `pf_session=${'a'.repeat(43)}` } } as unknown as Request;
  await expect(readLocalSession(req)).resolves.toBeNull();
  prisma.authSession.findUnique.mockResolvedValue({ expiresAt: new Date(Date.now() + 60_000), user: { isActive: false, organizationId: 'org_local' } });
  await expect(readLocalSession(req)).resolves.toBeNull();
});

it('authorizes a linked staff member through the existing tenant and permission chain', async () => {
  const { prisma } = require('../lib/prisma') as { prisma: {
    authSession: { findUnique: jest.Mock }; organization: { findUnique: jest.Mock };
  } };
  prisma.authSession.findUnique.mockResolvedValue({
    tokenHash: 'digest', userId: 'staff-internal', organizationId: 'org_local',
    expiresAt: new Date(Date.now() + 60_000),
    user: { clerkUserId: 'staff-actor-alias', isActive: true, organizationId: 'org_local' },
    organization: { clerkOrgId: 'legacy-org-alias' },
  });
  prisma.organization.findUnique.mockResolvedValue({ id: 'org_local', clerkOrgId: 'legacy-org-alias' });
  const { providerAuth, requireAuth } = require('../middleware/auth') as typeof import('../middleware/auth');
  const { injectTenant } = require('../middleware/tenant') as typeof import('../middleware/tenant');
  const { requireActiveMembership, authorize } = require('../middleware/authorize') as typeof import('../middleware/authorize');
  const req = { headers: { cookie: `pf_session=${'a'.repeat(43)}` }, hostname: 'localhost' } as unknown as Request;
  const res = response();
  const next = jest.fn();
  await providerAuth(req, res, next);
  await requireAuth(req, res, next);
  await injectTenant(req, res, next);
  await requireActiveMembership(req, res, next);
  await authorize('pos:create')(req, res, next);
  expect(next).toHaveBeenCalledTimes(5);
  expect((req as Request & { organizationDbId?: string }).organizationDbId).toBe('org_local');
  expect(res.status).not.toHaveBeenCalledWith(403);
});
