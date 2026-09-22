import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export async function rotateTrackingToken(organizationId: string, orderId: string): Promise<string> {
  const order = await prisma.order.findFirst({ where: { id: orderId, organizationId }, select: { id: true } });
  if (!order) throw new AppError(404, 'Order not found', 'ORDER_NOT_FOUND');
  const token = randomBytes(32).toString('base64url');
  await prisma.order.update({ where: { id: order.id }, data: { trackingTokenHash: hashToken(token) } });
  return token;
}

export async function revokeTrackingToken(organizationId: string, orderId: string): Promise<void> {
  const result = await prisma.order.updateMany({ where: { id: orderId, organizationId }, data: { trackingTokenHash: null } });
  if (result.count !== 1) throw new AppError(404, 'Order not found', 'ORDER_NOT_FOUND');
}

export async function getPublicTracking(token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new AppError(404, 'Order tracking not found', 'NOT_FOUND');
  const order = await prisma.order.findUnique({
    where: { trackingTokenHash: hashToken(token) },
    select: {
      orderNumber: true,
      status: true,
      dueDate: true,
      createdAt: true,
      organization: { select: { name: true, logoUrl: true } },
      statusHistory: { orderBy: { createdAt: 'asc' }, select: { toStatus: true, createdAt: true } },
    },
  });
  if (!order || order.status === 'CANCELLED') throw new AppError(404, 'Order tracking not found', 'NOT_FOUND');
  return { orderNumber: order.orderNumber, status: order.status, dueDate: order.dueDate, createdAt: order.createdAt, organization: order.organization, history: order.statusHistory };
}
