const mockCreate = jest.fn(async ({ data }: { data: object }) => ({ id: 'org_test', ...data }));
const mockTx = { organization: { create: mockCreate }, user: { create: jest.fn(async () => ({ id: 'user_test' })) }, notificationSetting: { create: jest.fn() }, sequenceCounter: { create: jest.fn() }, activityLog: { create: jest.fn() } };
jest.mock('../lib/prisma', () => ({ prisma: { organization: { findUnique: jest.fn(async () => null) }, $transaction: async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx) } }));
jest.mock('../config/env', () => ({ env: {} }));
jest.mock('../lib/logger', () => ({ logger: { info: jest.fn() } }));
jest.mock('../services/cacheService', () => ({ cacheService: {} }));
import { createOrganization } from '../services/organizationService';

it('keeps requested paid signup on FREE trial until Stripe confirms payment', async () => {
  const result = await createOrganization({ clerkOrgId: 'clerk_org', name: 'Shop', slug: 'shop', ownerClerkUserId: 'user_test', ownerEmail: 'owner@example.test', ownerFirstName: 'Owner', ownerLastName: 'Test', plan: 'ENTERPRISE' });
  expect(result.organization).toMatchObject({ plan: 'FREE', maxUsers: 1, maxOrders: 50, settings: { requestedPlan: 'ENTERPRISE' } });
  expect(result.organization.trialEndsAt?.getTime()).toBeGreaterThan(Date.now());
});
