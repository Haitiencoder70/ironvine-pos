import { createHash } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { AuthenticatedRequest } from '../types';

const MUTATION_PATH = /^\/api\/(orders|customers|inventory|vendors|purchase-orders|shipments|products|product-categories|pos)(?:\/|$)/;
const ONLINE_ONLY_EFFECT = /\/(send|request-approval|seed-defaults)(?:\/|$)/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function canonical(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function fingerprint(req: Request): string {
  return createHash('sha256')
    .update(`${req.method}\n${req.originalUrl}\n${canonical(req.body)}`)
    .digest('hex');
}

function conflict(res: Response, code: string, message: string): void {
  res.status(409).json({ error: message, code });
}

/**
 * Durable at-most-once execution for browser-retried business writes. A key is
 * reserved before the handler runs. An unfinished reservation is never executed
 * again automatically because the previous outcome cannot be proven safe.
 */
export async function mutationReplay(req: Request, res: Response, next: NextFunction): Promise<void> {
  const path = req.originalUrl.split('?')[0] ?? req.path;
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || !MUTATION_PATH.test(path) || ONLINE_ONLY_EFFECT.test(path)) {
    next();
    return;
  }

  const authReq = req as AuthenticatedRequest;
  const organizationId = authReq.organizationDbId;
  const userId = authReq.auth?.userId;
  const requestKey = req.get('Idempotency-Key');
  if (!organizationId || !userId) {
    res.status(500).json({ error: 'Authenticated tenant context is missing.', code: 'MISSING_AUTH_CONTEXT' });
    return;
  }
  // Older online clients may omit the key. The maintained PWA always sends one,
  // including before its first attempt, so offline retries remain protected.
  if (!requestKey) {
    next();
    return;
  }
  if (!UUID.test(requestKey)) {
    res.status(400).json({ error: 'Idempotency-Key must be a UUID.', code: 'INVALID_IDEMPOTENCY_KEY' });
    return;
  }

  const requestFingerprint = fingerprint(req);
  let receipt: Awaited<ReturnType<typeof prisma.mutationReceipt.findUnique>> = null;
  let ownsReservation = false;
  try {
    receipt = await prisma.mutationReceipt.create({
      data: { organizationId, userId, requestKey, fingerprint: requestFingerprint },
    });
    ownsReservation = true;
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    receipt = await prisma.mutationReceipt.findUnique({
      where: { organizationId_userId_requestKey: { organizationId, userId, requestKey } },
    });
  }

  if (!receipt) {
    next(new Error('Failed to reserve mutation receipt'));
    return;
  }
  if (receipt.fingerprint !== requestFingerprint) {
    conflict(res, 'IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different mutation.');
    return;
  }
  if (receipt.completedAt && receipt.statusCode !== null) {
    const stored = receipt.response as { body?: unknown; contentType?: string } | null;
    if (stored?.contentType) res.type(stored.contentType);
    res.status(receipt.statusCode);
    if (receipt.statusCode === 204 || stored?.body === null || stored?.body === undefined) res.end();
    else res.send(stored.body);
    return;
  }
  if (!ownsReservation) {
    conflict(res, 'MUTATION_OUTCOME_UNKNOWN', 'The earlier request may have completed. Check the affected records before contacting support.');
    return;
  }

  const originalSend = res.send.bind(res);
  let finalizing = false;
  res.send = ((body?: unknown): Response => {
    if (finalizing) return res;
    finalizing = true;
    const statusCode = res.statusCode;
    const rawContentType = res.getHeader('content-type');
    const contentType = typeof rawContentType === 'string' ? rawContentType : undefined;
    let storedBody: unknown = body ?? null;
    if (typeof storedBody === 'string' && contentType?.includes('application/json')) {
      try { storedBody = JSON.parse(storedBody); } catch { /* retain exact string */ }
    }
    if (Buffer.isBuffer(storedBody)) storedBody = storedBody.toString('utf8');

    const errorCode = typeof storedBody === 'object' && storedBody !== null && 'code' in storedBody
      ? (storedBody as { code?: unknown }).code : undefined;
    if (statusCode === 402 && ['PLAN_LIMIT_REACHED', 'TRIAL_EXPIRED', 'SUBSCRIPTION_INACTIVE'].includes(String(errorCode))) {
      // These checks reject before the business transaction commits. Keep the
      // original device request retryable after the organization restores access.
      void prisma.mutationReceipt.delete({ where: { id: receipt.id } })
        .then(() => { originalSend(body); })
        .catch((error: unknown) => {
          logger.error('Failed to release rejected mutation key', { error, receiptId: receipt.id });
          res.status(503);
          originalSend(JSON.stringify({ error: 'The mutation outcome could not be confirmed.', code: 'MUTATION_OUTCOME_UNKNOWN' }));
        });
      return res;
    }

    if (statusCode >= 500) {
      originalSend(body);
      return res;
    }
    void prisma.mutationReceipt.update({
      where: { id: receipt.id },
      data: {
        statusCode,
        response: { body: storedBody, ...(contentType ? { contentType } : {}) } as Prisma.InputJsonValue,
        completedAt: new Date(),
      },
    }).then(() => { originalSend(body); }).catch((error: unknown) => {
      logger.error('Failed to persist mutation result', { error, receiptId: receipt.id });
      res.status(503);
      originalSend(JSON.stringify({ error: 'The mutation outcome could not be confirmed. Check affected records before retrying.', code: 'MUTATION_OUTCOME_UNKNOWN' }));
    });
    return res;
  }) as Response['send'];

  next();
}
