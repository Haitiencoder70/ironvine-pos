import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { app } from './helpers/app';
import { testPrisma } from './helpers/db';
import { truncateAll } from './helpers/truncate';
import { createOrg, createProduct, createUser } from './helpers/factories';

const mockGetAuth = jest.fn();
jest.mock('@clerk/express', () => ({
  clerkMiddleware: () => (_req: any, _res: any, next: any) => next(),
  getAuth: () => mockGetAuth(),
}));

let org: Awaited<ReturnType<typeof createOrg>>;
let owner: Awaited<ReturnType<typeof createUser>>;

beforeAll(async () => {
  await truncateAll();
  org   = await createOrg({ subdomain: 'apitest', slug: 'apitest' });
  owner = await createUser(org, 'OWNER');
});

beforeEach(() => {
  mockGetAuth.mockReturnValue({
    userId:  owner.clerkUserId,
    orgId:   org.clerkOrgId,
    orgRole: 'org:admin',
  });
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

const HOST = 'apitest.localhost';

// Routes that should return 200 for an authenticated org member
const GET_ROUTES = [
  '/api/orders',
  '/api/customers',
  '/api/products',
  '/api/inventory',
  '/api/vendors',
  '/api/purchase-orders',
  '/api/shipments',
  '/api/dashboard/stats',
];

describe('GET routes return 200 for authenticated owner', () => {
  for (const route of GET_ROUTES) {
    it(`GET ${route} → 200`, async () => {
      const res = await request(app).get(route).set('Host', HOST);
      expect([200, 204]).toContain(res.status);
    });
  }
});

describe('Public routes', () => {
  it('GET /api/health returns 200 without auth', async () => {
    mockGetAuth.mockReturnValue({ userId: null, orgId: null, orgRole: null });
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
  });

  it('GET /api/billing/plans returns 200 JSON without auth', async () => {
    mockGetAuth.mockReturnValue({ userId: null, orgId: null, orgRole: null });
    const res = await request(app).get('/api/billing/plans');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body[0]).toHaveProperty('key');
    expect(res.body[0]).toHaveProperty('priceCents');
  });
});

describe('Unauthenticated requests to protected routes', () => {
  it('returns 401 when Clerk userId is null', async () => {
    mockGetAuth.mockReturnValue({ userId: null, orgId: null, orgRole: null });
    const res = await request(app).get('/api/orders').set('Host', HOST);
    expect(res.status).toBe(401);
  });
});

it('records a POS sale once across a repeated HTTP request with the same key', async () => {
  const product = await createProduct(org);
  const key = randomUUID();
  const body = { items: [{ productId: product.id, quantity: 1, unitPrice: Number(product.basePrice) }],
    paymentMethod: 'CASH', amountTendered: 200, discount: { type: 'FLAT', value: 0 } };
  const before = await testPrisma.order.count({ where: { organizationId: org.id } });
  const first = await request(app).post('/api/pos/sale').set('Host', HOST).set('Idempotency-Key', key).send(body);
  expect(first.status).toBe(201);
  const second = await request(app).post('/api/pos/sale').set('Host', HOST).set('Idempotency-Key', key).send(body);
  expect(second.status).toBe(201);
  expect(second.body.data.id).toBe(first.body.data.id);
  expect(await testPrisma.order.count({ where: { organizationId: org.id } })).toBe(before + 1);
});

it('allows a queued sale to retry after a trial is restored without consuming its key on the 402', async () => {
  const product = await createProduct(org);
  const key = randomUUID();
  const body = { items: [{ productId: product.id, quantity: 1, unitPrice: Number(product.basePrice) }],
    paymentMethod: 'CASH', amountTendered: 200, discount: { type: 'FLAT', value: 0 } };
  await testPrisma.organization.update({ where: { id: org.id }, data: { trialEndsAt: new Date('2000-01-01') } });
  try {
    const blocked = await request(app).post('/api/pos/sale').set('Host', HOST).set('Idempotency-Key', key).send(body);
    expect(blocked.status).toBe(402);
    expect(await testPrisma.mutationReceipt.count({ where: { requestKey: key } })).toBe(0);
    await testPrisma.organization.update({ where: { id: org.id }, data: { trialEndsAt: new Date(Date.now() + 86_400_000) } });
    const retried = await request(app).post('/api/pos/sale').set('Host', HOST).set('Idempotency-Key', key).send(body);
    expect(retried.status).toBe(201);
  } finally {
    await testPrisma.organization.update({ where: { id: org.id }, data: { trialEndsAt: new Date(Date.now() + 86_400_000) } });
  }
});

it('releases a queued sale key when the monthly order quota blocks it', async () => {
  const product = await createProduct(org);
  const key = randomUUID();
  const body = { items: [{ productId: product.id, quantity: 1, unitPrice: Number(product.basePrice) }],
    paymentMethod: 'CASH', amountTendered: 200, discount: { type: 'FLAT', value: 0 } };
  const current = await testPrisma.order.count({ where: { organizationId: org.id } });
  await testPrisma.organization.update({ where: { id: org.id }, data: { maxOrders: current } });
  try {
    const blocked = await request(app).post('/api/pos/sale').set('Host', HOST).set('Idempotency-Key', key).send(body);
    expect(blocked.status).toBe(402);
    expect(await testPrisma.mutationReceipt.count({ where: { requestKey: key } })).toBe(0);
    await testPrisma.organization.update({ where: { id: org.id }, data: { maxOrders: current + 1 } });
    const retried = await request(app).post('/api/pos/sale').set('Host', HOST).set('Idempotency-Key', key).send(body);
    expect(retried.status).toBe(201);
  } finally {
    await testPrisma.organization.update({ where: { id: org.id }, data: { maxOrders: 100 } });
  }
});
