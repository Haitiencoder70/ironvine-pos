import { Server as SocketIOServer } from 'socket.io';
import { logger } from './logger';
import { verifyToken } from '@clerk/express';
import { prisma } from './prisma';
import { env } from '../config/env';
import { runWithSystemDatabaseAccess } from '../utils/tenantContext';
import { readLocalSession } from '../services/oidcAuth';
import type { Request } from 'express';

let ioInstance: SocketIOServer | null = null;

/**
 * Register the Socket.IO server instance.
 * Called once from index.ts after the HTTP server is created.
 */
export function initIO(io: SocketIOServer): void {
  ioInstance = io;
  io.use(async (socket, next) => {
    try {
      if (env.AUTH_PROVIDER === 'oidc') {
        if (socket.handshake.headers.origin !== new URL(env.FRONTEND_URL).origin) throw new Error('Invalid socket origin');
        const session = await readLocalSession(socket.request as Request);
        if (!session) throw new Error('Active session required');
        socket.data['clerkUserId'] = session.actorId;
        socket.data['clerkOrgId'] = session.organizationExternalId;
        socket.data['expiresAt'] = session.expiresAt.getTime();
        socket.data['sessionHash'] = session.tokenHash;
        next();
        return;
      }
      const token: unknown = socket.handshake.auth['token'];
      if (typeof token !== 'string') throw new Error('Authentication required');
      const payload = await verifyToken(token, { secretKey: env.CLERK_SECRET_KEY! });
      const claims = payload as unknown as { sub: string; org_id?: string; o?: { id?: string }; exp: number };
      const clerkOrgId = claims.org_id ?? claims.o?.id;
      if (!clerkOrgId) throw new Error('Organization required');
      const user = await runWithSystemDatabaseAccess('socket-membership', () =>
        prisma.user.findFirst({ where: { clerkUserId: claims.sub, isActive: true, organization: { clerkOrgId } }, select: { id: true } }),
      );
      if (!user) throw new Error('Active membership required');
      socket.data['clerkUserId'] = claims.sub;
      socket.data['clerkOrgId'] = clerkOrgId;
      socket.data['expiresAt'] = claims.exp * 1000;
      next();
    } catch { next(new Error('Socket authentication failed')); }
  });
  io.on('connection', (socket) => {
    const clerkOrgId = socket.data['clerkOrgId'] as string;
    const clerkUserId = socket.data['clerkUserId'] as string;
    void socket.join(`org:${clerkOrgId}`);
    void socket.join(`member:${clerkOrgId}:${clerkUserId}`);
    const timer = setTimeout(() => socket.disconnect(true), Math.max(0, Number(socket.data['expiresAt']) - Date.now()));
    timer.unref();
    socket.on('disconnect', () => clearTimeout(timer));
  });
  logger.debug('Socket.IO instance registered');
}

/**
 * Retrieve the Socket.IO server instance.
 * Throws if initIO() has not been called yet.
 */
export function getIO(): SocketIOServer {
  if (!ioInstance) {
    throw new Error('Socket.IO has not been initialized. Call initIO() first.');
  }
  return ioInstance;
}

/**
 * Safely emit an event to all sockets in an organization room.
 * Uses `org:<orgId>` room naming for strict tenant isolation.
 * No-ops if Socket.IO is not yet initialized (e.g. during unit tests).
 */
export function emitToOrg(orgId: string, event: string, data: unknown): void {
  if (!ioInstance) {
    logger.warn('Socket.IO not initialized — skipping emit', { event, orgId });
    return;
  }
  // Check local membership on every delivery, including across application
  // replicas where an immediate disconnect may have occurred on another host.
  const server = ioInstance;
  void (async () => {
    const sockets = await server.in(`org:${orgId}`).fetchSockets();
    const members = await runWithSystemDatabaseAccess('socket-membership', () =>
      prisma.user.findMany({ where: { organization: { clerkOrgId: orgId }, isActive: true }, select: { clerkUserId: true } }),
    );
    const active = new Set(members.map((member) => member.clerkUserId));
    for (const socket of sockets) {
      const activeSession = env.AUTH_PROVIDER === 'oidc'
        ? await runWithSystemDatabaseAccess('socket-membership', () => prisma.authSession.findUnique({
          where: { tokenHash: String(socket.data['sessionHash']) }, select: { expiresAt: true },
        }))
        : null;
      if (!active.has(String(socket.data['clerkUserId'])) ||
          Number(socket.data['expiresAt']) <= Date.now() ||
          (env.AUTH_PROVIDER === 'oidc' && (!activeSession || activeSession.expiresAt <= new Date()))) {
        socket.disconnect(true);
      } else socket.emit(event, data);
    }
  })().catch((error: unknown) => logger.error('Socket membership check failed; event withheld', { error, orgId }));
}

export function disconnectUserSockets(clerkUserId: string, clerkOrgId: string): void {
  ioInstance?.in(`member:${clerkOrgId}:${clerkUserId}`).disconnectSockets(true);
}
