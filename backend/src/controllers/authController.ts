import { Request, Response, NextFunction } from 'express';
import { AuthenticatedRequest } from '../types';
import { AppError } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';

export const getMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const authReq = req as AuthenticatedRequest;
    
    // Attempt to fetch user from DB if synced, otherwise just return the clerk auth payload
    const user = await prisma.user.findFirst({
      where: {
        clerkUserId: authReq.auth.userId,
        organizationId: req.organizationDbId,
      },
      include: {
        organization: true,
      },
    });

    if (!user?.isActive) return next(new AppError(403, 'Active membership required.', 'INACTIVE_MEMBERSHIP'));
    res.json({ data: user });
  } catch (err) {
    next(err);
  }
};
