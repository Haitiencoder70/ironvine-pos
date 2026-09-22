import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { AuthenticatedRequest } from '../types';
import { hasPermission, Permission } from '../config/permissions';
import { UserRole } from '@prisma/client';
import { resolveActiveMembership } from '../services/membershipService';
import { AppError } from './errorHandler';

export const authorize = (...permissions: Permission[]) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const authReq = req as AuthenticatedRequest;

    const clerkUserId = authReq.auth?.userId;
    const organizationDbId = req.organizationDbId;

    if (!clerkUserId || !organizationDbId) {
      res.status(403).json({ error: 'Forbidden', code: 'MISSING_AUTH_CONTEXT' });
      return;
    }

    try {
      const user = await resolveActiveMembership(clerkUserId, organizationDbId, req.organizationId, authReq.auth?.orgId);

      const customPerms = user.customPermissions as Record<string, boolean> | null;

      const allowed = permissions.some((permission) =>
        hasPermission(user.role as UserRole, customPerms, permission),
      );

      if (!allowed) {
        await prisma.activityLog.create({
          data: {
            action: 'PERMISSION_DENIED',
            entityType: 'permission',
            entityId: permissions.join(','),
            description: `Access denied to ${permissions.join(', ')} for role ${user.role}`,
            performedBy: user.id,
            ipAddress: req.ip ?? req.socket.remoteAddress,
            metadata: {
              permissions,
              role: user.role,
              path: req.path,
              method: req.method,
            },
            organizationId: organizationDbId,
          },
        });
        res.status(403).json({ error: 'Forbidden', code: 'INSUFFICIENT_PERMISSIONS' });
        return;
      }

      authReq.dbUser = {
        id: user.id,
        role: user.role as UserRole,
        customPermissions: customPerms,
      };

      next();
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      res.status(500).json({ error: 'Internal server error', code: 'AUTHORIZE_ERROR' });
    }
  };
};

/** Global guard after requireAuth + injectTenant, including routes without permissions. */
export async function requireActiveMembership(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const authReq = req as AuthenticatedRequest;
  try {
    if (!authReq.auth?.userId || !req.organizationDbId) throw new AppError(403, 'Membership required.', 'MISSING_AUTH_CONTEXT');
    const user = await resolveActiveMembership(authReq.auth.userId, req.organizationDbId, req.organizationId, authReq.auth.orgId);
    authReq.dbUser = { id: user.id, role: user.role, customPermissions: user.customPermissions as Record<string, boolean> | null };
    next();
  } catch (error) { next(error); }
}
