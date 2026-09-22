import request from 'supertest';
import { Request, Response, NextFunction } from 'express';
import { app } from './helpers/app';
import { createOrg, createUser } from './helpers/factories';
import { testPrisma } from './helpers/db';
import { truncateAll } from './helpers/truncate';
import { acceptInvite } from '../services/inviteService';
import { resolveActiveMembership } from '../services/membershipService';
import { prisma } from '../lib/prisma';

const mockAuth = jest.fn();
const mockGetUser = jest.fn();
const mockMemberships = jest.fn();
const mockCreateMembership = jest.fn();
const mockUpdateMembership = jest.fn();
const mockDeleteMembership = jest.fn();
const mockUpdateOrganization = jest.fn();
jest.mock('@clerk/express', () => ({
  clerkMiddleware: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  getAuth: () => mockAuth(),
  clerkClient: { users: { getUser: (...args: unknown[]) => mockGetUser(...args) }, organizations: {
    updateOrganization: (...args: unknown[]) => mockUpdateOrganization(...args),
    getOrganizationMembershipList: (...args: unknown[]) => mockMemberships(...args),
    createOrganizationMembership: (...args: unknown[]) => mockCreateMembership(...args),
    updateOrganizationMembership: (...args: unknown[]) => mockUpdateMembership(...args),
    deleteOrganizationMembership: (...args: unknown[]) => mockDeleteMembership(...args),
  } },
}));
jest.mock('../services/storageService', () => ({}));
jest.mock('resend', () => ({ Resend: jest.fn(() => ({ emails: { send: jest.fn() } })) }));

beforeEach(async () => {
  await truncateAll();
  mockMemberships.mockResolvedValue({ data: [] });
  mockCreateMembership.mockResolvedValue({});
  mockDeleteMembership.mockResolvedValue({});
});

test('signup cannot rename a Clerk organization as a regular member', async () => {
  mockAuth.mockReturnValue({ userId: 'new-user', orgId: 'existing-clerk-org', orgRole: 'org:admin' });
  mockMemberships.mockResolvedValue({ data: [{ publicUserData: { userId: 'new-user' }, role: 'org:member' }] });
  const response = await request(app).post('/api/organizations').send({ name: 'Hijacked', slug: 'hijacked', industry: 'Printing' });
  expect(response.status).toBe(403);
  expect(mockUpdateOrganization).not.toHaveBeenCalled();
});

test('JIT requires live Clerk membership and serializes the seat limit', async () => {
  const org = await createOrg();
  await expect(resolveActiveMembership('unknown', org.id, org.clerkOrgId, org.clerkOrgId)).rejects.toMatchObject({ code: 'ORG_MEMBERSHIP_REQUIRED' });
  mockMemberships.mockImplementation(async (args: { userId: string[] }) => ({ data: [{ publicUserData: { userId: args.userId[0] }, role: 'org:admin' }] }));
  mockGetUser.mockImplementation(async (id: string) => ({ emailAddresses: [{ emailAddress: `${id}@example.test`, verification: { status: 'verified' } }] }));
  const result = await Promise.allSettled(['one', 'two'].map((id) => resolveActiveMembership(id, org.id, org.clerkOrgId, org.clerkOrgId)));
  expect(result.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1);
  const user = await testPrisma.user.findFirstOrThrow({ where: { organizationId: org.id } });
  expect(user.role).toBe('STAFF');
});

test('ADMIN cannot remove a colleague via settings PATCH and OWNER cannot be removed', async () => {
  const org = await createOrg({ plan: 'PRO' });
  const owner = await createUser(org, 'OWNER');
  const admin = await createUser(org, 'STAFF');
  await testPrisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN' } });
  mockAuth.mockReturnValue({ userId: admin.clerkUserId, orgId: org.clerkOrgId, orgRole: 'org:admin' });
  expect((await request(app).patch(`/api/settings/users/${owner.id}`).send({ isActive: false })).status).toBe(403);
  mockAuth.mockReturnValue({ userId: owner.clerkUserId, orgId: org.clerkOrgId, orgRole: 'org:admin' });
  expect((await request(app).delete(`/api/settings/users/${owner.id}`)).status).toBe(403);
});
afterAll(async () => { await prisma.$disconnect(); await testPrisma.$disconnect(); });

test('removed user cannot use current-user, ordinary reads, alternate team/billing routes or JIT', async () => {
  const org = await createOrg({ plan: 'PRO' });
  const user = await createUser(org, 'OWNER');
  await testPrisma.user.update({ where: { id: user.id }, data: { isActive: false } });
  mockAuth.mockReturnValue({ userId: user.clerkUserId, orgId: org.clerkOrgId, orgRole: 'org:admin' });
  for (const path of ['/api/auth/me', '/api/orders', '/api/organization/team', '/api/organization/billing']) {
    const result = await request(app).get(path);
    expect(result.status).toBe(403);
    expect(result.body.code).toBe('INACTIVE_MEMBERSHIP');
  }
  expect(mockMemberships).not.toHaveBeenCalled();
});

test('local STAFF role blocks organization billing/team despite stale Clerk admin role', async () => {
  const org = await createOrg({ plan: 'PRO' });
  const user = await createUser(org, 'STAFF');
  mockAuth.mockReturnValue({ userId: user.clerkUserId, orgId: org.clerkOrgId, orgRole: 'org:admin' });
  for (const path of ['/api/organization/team', '/api/organization/billing', '/api/organization/invoices']) {
    expect((await request(app).get(path)).status).toBe(403);
  }
});

test('invitation creates Clerk membership once, consumes token atomically, and cannot resurrect a removed user', async () => {
  const org = await createOrg({ plan: 'PRO' });
  await testPrisma.organizationInvite.create({ data: { token: 'accept-token', email: 'invite@example.test', role: 'MANAGER', organizationId: org.id, invitedBy: 'owner', expiresAt: new Date(Date.now() + 60000) } });
  mockGetUser.mockResolvedValue({ emailAddresses: [{ emailAddress: 'invite@example.test', verification: { status: 'verified' } }] });
  const input = { token: 'accept-token', clerkUserId: 'invitee', firstName: 'First', lastName: 'Last' };
  const [first, retry] = await Promise.all([acceptInvite(input), acceptInvite(input)]);
  expect(retry).toEqual(first);
  expect(mockCreateMembership).toHaveBeenCalledTimes(1);
  expect(mockCreateMembership).toHaveBeenCalledWith({ organizationId: org.clerkOrgId, userId: 'invitee', role: 'org:member' });
  const owner = await createUser(org, 'OWNER');
  mockAuth.mockReturnValue({ userId: owner.clerkUserId, orgId: org.clerkOrgId, orgRole: 'org:admin' });
  expect((await request(app).delete(`/api/settings/users/${first.userId}`)).status).toBe(200);
  expect(await testPrisma.user.findUnique({ where: { id: first.userId } })).toMatchObject({ isActive: false });
  expect(mockDeleteMembership).toHaveBeenCalled();
  await expect(acceptInvite(input)).rejects.toMatchObject({ code: 'INVITE_USED' });
  await expect(resolveActiveMembership('invitee', org.id, org.clerkOrgId, org.clerkOrgId)).rejects.toMatchObject({ code: 'INACTIVE_MEMBERSHIP' });
});

test('concurrent invitations cannot exceed the last seat', async () => {
  const org = await createOrg();
  const inputs = ['first', 'second'].map((name) => ({ token: name, clerkUserId: name, firstName: name, lastName: 'User' }));
  for (const input of inputs) await testPrisma.organizationInvite.create({ data: { token: input.token, email: `${input.token}@example.test`, role: 'STAFF', organizationId: org.id, invitedBy: 'owner', expiresAt: new Date(Date.now() + 60000) } });
  mockGetUser.mockImplementation(async (id: string) => ({ emailAddresses: [{ emailAddress: `${id}@example.test`, verification: { status: 'verified' } }] }));
  const results = await Promise.allSettled(inputs.map(acceptInvite));
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(await testPrisma.user.count({ where: { organizationId: org.id, isActive: true } })).toBe(1);
  expect(mockCreateMembership).toHaveBeenCalledTimes(1);
});

test('failed Clerk invitation leaves inactive tombstone and allows safe retry', async () => {
  const org = await createOrg();
  await testPrisma.organizationInvite.create({ data: { token: 'retry', email: 'retry@example.test', role: 'STAFF', organizationId: org.id, invitedBy: 'owner', expiresAt: new Date(Date.now() + 60000) } });
  mockGetUser.mockResolvedValue({ emailAddresses: [{ emailAddress: 'retry@example.test', verification: { status: 'verified' } }] });
  mockCreateMembership.mockRejectedValueOnce(new Error('Clerk unavailable'));
  const input = { token: 'retry', clerkUserId: 'retry', firstName: 'Retry', lastName: 'User' };
  await expect(acceptInvite(input)).rejects.toThrow('Clerk unavailable');
  expect(await testPrisma.user.findFirst({ where: { organizationId: org.id } })).toMatchObject({ isActive: false });
  expect(await testPrisma.organizationInvite.findUnique({ where: { token: 'retry' } })).toMatchObject({ acceptedAt: null });
  await expect(acceptInvite(input)).resolves.toMatchObject({ organizationId: org.id });
});
