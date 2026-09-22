import { Server, Socket } from 'socket.io';
import { initIO, emitToOrg, disconnectUserSockets } from '../lib/socket';

const mockVerify = jest.fn();
const mockFindUser = jest.fn();
const mockFindMembers = jest.fn();
jest.mock('@clerk/express', () => ({ verifyToken: (...args: unknown[]) => mockVerify(...args) }));
jest.mock('../lib/prisma', () => ({ prisma: { user: { findFirst: (...args: unknown[]) => mockFindUser(...args), findMany: (...args: unknown[]) => mockFindMembers(...args) } } }));
jest.mock('../config/env', () => ({ env: {} }));
jest.mock('../lib/logger', () => ({ logger: { error: jest.fn(), debug: jest.fn(), warn: jest.fn() } }));

function serverFixture() {
  const server = { use: jest.fn(), on: jest.fn(), in: jest.fn() };
  initIO(server as unknown as Server);
  const middleware = server.use.mock.calls[0]![0] as (socket: Socket, next: (error?: Error) => void) => Promise<void>;
  return { server, middleware };
}

test('valid Clerk token cannot open a socket without active local membership', async () => {
  mockVerify.mockResolvedValue({ sub: 'removed', org_id: 'org', exp: Date.now() / 1000 + 60 });
  mockFindUser.mockResolvedValue(null);
  const { middleware } = serverFixture();
  const next = jest.fn();
  await middleware({ handshake: { auth: { token: 'signed' } }, data: {} } as unknown as Socket, next);
  expect(next).toHaveBeenCalledWith(expect.any(Error));
});

test('Clerk v2 organization claim resolves the active socket identity', async () => {
  mockVerify.mockResolvedValue({ sub: 'member', o: { id: 'org' }, exp: Date.now() / 1000 + 60 });
  mockFindUser.mockResolvedValue({ id: 'local' });
  const { middleware } = serverFixture();
  const next = jest.fn();
  const socket = { handshake: { auth: { token: 'signed' } }, data: {} } as unknown as Socket;
  await middleware(socket, next);
  expect(next).toHaveBeenCalledWith();
  expect(socket.data).toMatchObject({ clerkUserId: 'member', clerkOrgId: 'org' });
});

test('outgoing events recheck active membership and disconnect removed sockets', async () => {
  const { server } = serverFixture();
  const removed = { data: { clerkUserId: 'removed', expiresAt: Date.now() + 60000 }, emit: jest.fn(), disconnect: jest.fn() };
  const active = { data: { clerkUserId: 'active', expiresAt: Date.now() + 60000 }, emit: jest.fn(), disconnect: jest.fn() };
  server.in.mockReturnValue({ fetchSockets: async () => [removed, active] });
  mockFindMembers.mockResolvedValue([{ clerkUserId: 'active' }]);
  emitToOrg('org', 'order:created', { id: 'order' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(removed.emit).not.toHaveBeenCalled();
  expect(removed.disconnect).toHaveBeenCalledWith(true);
  expect(active.emit).toHaveBeenCalledWith('order:created', { id: 'order' });
});

test('membership changes disconnect every socket for that organization member', () => {
  const { server } = serverFixture();
  const disconnectSockets = jest.fn();
  server.in.mockReturnValue({ disconnectSockets });
  disconnectUserSockets('member', 'org');
  expect(server.in).toHaveBeenCalledWith('member:org:member');
  expect(disconnectSockets).toHaveBeenCalledWith(true);
});
