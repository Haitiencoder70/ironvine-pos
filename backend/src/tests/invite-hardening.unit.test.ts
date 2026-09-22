import { acceptInvite } from '../services/inviteService';

const mockFindInvite = jest.fn();
const mockGetUser = jest.fn();
const mockTransaction = jest.fn();
jest.mock('../lib/prisma', () => ({ prisma: { organizationInvite: { findUnique: (...args: unknown[]) => mockFindInvite(...args) }, user: { findFirst: jest.fn() }, $transaction: (...args: unknown[]) => mockTransaction(...args) } }));
jest.mock('@clerk/express', () => ({ clerkClient: { users: { getUser: (...args: unknown[]) => mockGetUser(...args) } } }));
jest.mock('../config/env', () => ({ env: {} }));
jest.mock('../lib/logger', () => ({ logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() } }));
jest.mock('resend', () => ({ Resend: jest.fn(() => ({ emails: { send: jest.fn() } })) }));

beforeEach(() => {
  mockFindInvite.mockResolvedValue({ id: 'invite', email: 'invited@example.com', organizationId: 'tenant', role: 'STAFF', acceptedAt: null, expiresAt: new Date(Date.now() + 60000), organization: { name: 'Shop' } });
  mockTransaction.mockResolvedValue({ userId: 'user', organizationId: 'tenant' });
});

test.each([
  [{ emailAddress: 'attacker@example.com', verification: { status: 'verified' } }],
  [{ emailAddress: 'invited@example.com', verification: { status: 'unverified' } }],
])('invite requires the signed-in account to own the verified invited email', async (...emails) => {
  mockGetUser.mockResolvedValue({ emailAddresses: emails });
  await expect(acceptInvite({ token: 'token', clerkUserId: 'attacker', firstName: 'A', lastName: 'B' })).rejects.toMatchObject({ code: 'INVITE_EMAIL_MISMATCH' });
  expect(mockTransaction).not.toHaveBeenCalled();
});
