import type { RequestHandler } from 'express';
import { runWithSystemDatabaseAccess, type SystemDatabaseAccessReason } from '../utils/tenantContext';

/** Restrict tenant-free access to the exact public handler that needs it. */
export function withSystemDatabaseAccess(reason: SystemDatabaseAccessReason, handler: RequestHandler): RequestHandler {
  return (req, res, next) => runWithSystemDatabaseAccess(reason, () => handler(req, res, next));
}
