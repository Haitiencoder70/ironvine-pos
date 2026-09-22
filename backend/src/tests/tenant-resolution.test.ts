import request from 'supertest';
import { app } from './helpers/app';
import { testPrisma } from './helpers/db';
import { cacheService } from '../services/cacheService';

const mockGetAuth = jest.fn();
jest.mock('@clerk/express', () => ({
  clerkMiddleware: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  getAuth: () => mockGetAuth(),
}));
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn().mockImplementation(() => ({ send: jest.fn().mockResolvedValue({}) })),
  PutObjectCommand: jest.fn(),
  DeleteObjectCommand: jest.fn(),
}));

beforeEach(async () => {
  jest.restoreAllMocks();
  await testPrisma.organization.deleteMany();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

async function createTenantFixture() {
  const organization = await testPrisma.organization.create({
    data: {
      name: 'Acme Prints',
      slug: 'acme',
      subdomain: 'acme',
      clerkOrgId: 'org_acme',
      trialEndsAt: new Date(Date.now() + 86_400_000),
    },
  });
  const owner = await testPrisma.user.create({
    data: {
      clerkUserId: 'user_owner',
      email: 'owner@example.test',
      firstName: 'Owner',
      lastName: 'User',
      role: 'OWNER',
      isActive: true,
      organizationId: organization.id,
    },
  });
  const manager = await testPrisma.user.create({
    data: {
      clerkUserId: 'user_manager',
      email: 'manager@example.test',
      firstName: 'Manager',
      lastName: 'User',
      role: 'MANAGER',
      isActive: true,
      organizationId: organization.id,
    },
  });
  return { organization, owner, manager };
}

async function createSecondTenant(): Promise<void> {
  await testPrisma.organization.create({
    data: {
      name: 'Taken Prints',
      slug: 'taken-org',
      subdomain: 'taken',
      clerkOrgId: 'org_taken',
    },
  });
}

function authenticate(userId: string, role: 'org:admin' | 'org:manager' = 'org:admin'): void {
  mockGetAuth.mockReturnValue({ userId, orgId: 'org_acme', orgRole: role });
}

describe('request-time tenant resolution', () => {
  it('returns TENANT_NOT_FOUND for an unknown subdomain', async () => {
    const { owner } = await createTenantFixture();
    authenticate(owner.clerkUserId);

    const response = await request(app)
      .get('/api/orders')
      .set('Host', 'unclaimed.localhost');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('TENANT_NOT_FOUND');
  });

  it('does not modify an organization while resolving an unknown subdomain', async () => {
    const { organization, owner } = await createTenantFixture();
    authenticate(owner.clerkUserId);

    await request(app)
      .get('/api/orders')
      .set('Host', 'unclaimed.localhost');

    const unchanged = await testPrisma.organization.findUniqueOrThrow({
      where: { id: organization.id },
      select: { subdomain: true },
    });
    expect(unchanged.subdomain).toBe('acme');
    expect(await testPrisma.organization.count()).toBe(1);
  });

  it('does not let an authenticated user claim a hostname through a normal request', async () => {
    const { owner } = await createTenantFixture();
    authenticate(owner.clerkUserId);

    await request(app)
      .get('/api/dashboard/stats')
      .set('Host', 'claimed-by-request.localhost')
      .set('X-Organization-Slug', 'claimed-by-header');

    const claimed = await testPrisma.organization.findFirst({
      where: { subdomain: { in: ['claimed-by-request', 'claimed-by-header'] } },
      select: { id: true },
    });
    expect(claimed).toBeNull();
  });
});

describe('explicit subdomain management', () => {
  it('rejects a non-owner changing the subdomain', async () => {
    const { manager } = await createTenantFixture();
    await testPrisma.user.update({
      where: { id: manager.id },
      data: { customPermissions: { 'organization:manage': true } },
    });
    authenticate(manager.clerkUserId, 'org:manager');

    const response = await request(app)
      .patch('/api/organization/subdomain')
      .set('Host', 'acme.localhost')
      .send({ subdomain: 'acme-new' });

    expect(response.status).toBe(403);
  });

  it.each(['Acme-New', '-acme', 'acme-', 'ab', 'acme_shop'])(
    'rejects the invalid DNS-label subdomain %s',
    async (subdomain) => {
      const { owner } = await createTenantFixture();
      authenticate(owner.clerkUserId);

      const response = await request(app)
        .patch('/api/organization/subdomain')
        .set('Host', 'acme.localhost')
        .send({ subdomain });

      expect(response.status).toBe(400);
    },
  );

  it('rejects a reserved subdomain', async () => {
    const { owner } = await createTenantFixture();
    authenticate(owner.clerkUserId);

    const response = await request(app)
      .patch('/api/organization/subdomain')
      .set('Host', 'acme.localhost')
      .send({ subdomain: 'api' });

    expect(response.status).toBe(400);
    expect(response.body.code).toBe('RESERVED_SUBDOMAIN');
  });

  it('rejects a duplicate subdomain', async () => {
    const { owner } = await createTenantFixture();
    await createSecondTenant();
    authenticate(owner.clerkUserId);

    const response = await request(app)
      .patch('/api/organization/subdomain')
      .set('Host', 'acme.localhost')
      .send({ subdomain: 'taken' });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('SUBDOMAIN_TAKEN');
  });

  it('allows an owner to change to a valid subdomain and records an audit event', async () => {
    const { organization, owner } = await createTenantFixture();
    authenticate(owner.clerkUserId);

    const response = await request(app)
      .patch('/api/organization/subdomain')
      .set('Host', 'acme.localhost')
      .send({ subdomain: 'acme-printing' });

    expect(response.status).toBe(200);
    expect(response.body.data.subdomain).toBe('acme-printing');

    const updated = await testPrisma.organization.findUniqueOrThrow({
      where: { id: organization.id },
      select: { subdomain: true },
    });
    expect(updated.subdomain).toBe('acme-printing');

    const audit = await testPrisma.activityLog.findFirst({
      where: { organizationId: organization.id, entityType: 'Organization', action: 'UPDATED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.description).toBe('Organisation subdomain changed from "acme" to "acme-printing"');
  });

  it('invalidates tenant caches after a successful change', async () => {
    const { organization, owner } = await createTenantFixture();
    authenticate(owner.clerkUserId);
    const invalidate = jest.spyOn(cacheService, 'invalidateOrganization').mockResolvedValue(undefined);

    const response = await request(app)
      .patch('/api/organization/subdomain')
      .set('Host', 'acme.localhost')
      .send({ subdomain: 'acme-cached' });

    expect(response.status).toBe(200);
    expect(invalidate).toHaveBeenCalledWith(organization.id);
  });
});
