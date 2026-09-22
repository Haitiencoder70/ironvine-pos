import { Request, Response, NextFunction } from 'express';
import { AuthenticatedRequest } from '../types';
import { getPublicTracking, revokeTrackingToken, rotateTrackingToken } from '../services/trackingService';

export async function getOrderTrackingStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try { res.json({ data: await getPublicTracking(String(req.params['token'] ?? '')) }); }
  catch (error) { next(error); }
}

export async function createOrderTrackingLink(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authReq = req as AuthenticatedRequest;
    const token = await rotateTrackingToken(authReq.organizationDbId!, String(req.params['id']));
    res.status(201).json({ data: { token, path: `/track/${token}` } });
  } catch (error) { next(error); }
}

export async function revokeOrderTrackingLink(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authReq = req as AuthenticatedRequest;
    await revokeTrackingToken(authReq.organizationDbId!, String(req.params['id']));
    res.status(204).send();
  } catch (error) { next(error); }
}
