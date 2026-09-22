import { Router } from 'express';
import { checkSlugAvailability, createOrganization, findMine } from '../controllers/organizationController';
import { withSystemDatabaseAccess } from '../middleware/systemDatabaseAccess';

// ─── Public signup endpoints (no injectTenant — org doesn't exist yet) ────────
// Mounted after clerkAuth so we can read auth.userId, but before injectTenant.
export const organizationsRouter = Router();

organizationsRouter.get('/mine',       withSystemDatabaseAccess('signup', findMine));
organizationsRouter.get('/slug-check', withSystemDatabaseAccess('signup', checkSlugAvailability));
organizationsRouter.post('/',          withSystemDatabaseAccess('signup', createOrganization));
