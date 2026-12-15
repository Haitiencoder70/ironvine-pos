import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { clerkAuth } from '../middleware/auth';
import { authorize } from '../middleware/authorize';
import { withSystemDatabaseAccess } from '../middleware/systemDatabaseAccess';
import { env } from '../config/env';
import {
  getCurrent,
  update,
  updateSubdomain,
  getUsage,
  getTeam,
  inviteUserHandler,
  cancelInviteHandler,
  getInviteDetails,
  acceptInviteHandler,
  removeUser,
  updateUserRole,
  getBilling,
  getInvoices,
} from '../controllers/organizationController';

const inviteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: (req) => req.ip ?? 'unknown',
  standardHeaders: true,
  legacyHeaders: false,
});

// ─── Public invite endpoints (no Clerk JWT required) ─────────────────────────
// Mounted before clerkAuth in app.ts so unauthenticated invite-accept pages work.
export const publicInviteRouter = Router();
publicInviteRouter.get('/invites/:token',  inviteLimiter, withSystemDatabaseAccess('invitation', getInviteDetails));
publicInviteRouter.post('/invites/accept', inviteLimiter, clerkAuth, withSystemDatabaseAccess('invitation', acceptInviteHandler));

// ─── Authenticated router ─────────────────────────────────────────────────────
export const organizationRouter = Router();

// ─── Authenticated endpoints ──────────────────────────────────────────────────
// All routes below require a valid Clerk session AND an organisation context.
// Both are guaranteed by the global middleware chain in app.ts
//   (clerkAuth → injectTenant → requireAuth).

// ── Organisation details ──────────────────────────────────────────────────────
// Note: requireAuth is applied globally in app.ts — no need to repeat it here.
organizationRouter.get('/',      getCurrent);
organizationRouter.get('/me',    getCurrent);   // alias used by frontend
organizationRouter.patch('/',    authorize('settings:edit'), update);
if (env.DEPLOYMENT_PROFILE === 'saas') {
  organizationRouter.patch('/subdomain', authorize('organization:manage'), updateSubdomain);
  organizationRouter.get('/usage', getUsage);
}

// ── Team management ───────────────────────────────────────────────────────────
organizationRouter.get('/team',                      authorize('users:view'), getTeam);
if (env.AUTH_PROVIDER === 'clerk') {
  organizationRouter.post('/team/invite',               authorize('users:invite'), inviteUserHandler);
  organizationRouter.delete('/team/invites/:inviteId',  authorize('users:invite'), cancelInviteHandler);
}
organizationRouter.delete('/team/:userId',            authorize('users:remove'), removeUser);
organizationRouter.patch('/team/:userId/role',        authorize('users:edit'), updateUserRole);

// ── Billing ───────────────────────────────────────────────────────────────────
if (env.DEPLOYMENT_PROFILE === 'saas') {
  organizationRouter.get('/billing',  authorize('billing:view'), getBilling);
  organizationRouter.get('/invoices', authorize('billing:view'), getInvoices);
}
