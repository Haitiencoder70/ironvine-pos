import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import * as oidc from 'openid-client';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import type { AuthenticatedRequest } from '../types';
import { runWithSystemDatabaseAccess } from '../utils/tenantContext';

const SESSION_SECONDS = 8 * 60 * 60;
const LOGIN_SECONDS = 5 * 60;
const sessionCookie = env.NODE_ENV === 'production' ? '__Host-pf_session' : 'pf_session';
const stateCookie = env.NODE_ENV === 'production' ? '__Host-pf_oidc_state' : 'pf_oidc_state';
const secure = env.NODE_ENV === 'production';
const appOrigin = (): string => new URL(env.FRONTEND_URL).origin;
let configPromise: Promise<oidc.Configuration> | undefined;

const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
const random = (): string => randomBytes(32).toString('base64url');
const system = <T>(fn: () => T): T => runWithSystemDatabaseAccess('oidc-auth', fn);

function cookie(req: Request, name: string): string | undefined {
  const value = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  return value?.slice(name.length + 1);
}

function setCookie(res: Response, name: string, value: string, maxAge: number, path = '/'): void {
  res.append('Set-Cookie', `${name}=${value}; Max-Age=${maxAge}; Path=${path}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}

function clearCookie(res: Response, name: string, path = '/'): void {
  setCookie(res, name, '', 0, path);
}

function oidcConfig(): Promise<oidc.Configuration> {
  if (!configPromise) {
    configPromise = oidc.discovery(
      new URL(env.OIDC_ISSUER_URL!),
      env.OIDC_CLIENT_ID!,
      env.OIDC_CLIENT_SECRET!,
    ).catch(error => {
      configPromise = undefined;
      throw error;
    });
  }
  return configPromise;
}

export interface LocalSession {
  tokenHash: string;
  userId: string;
  organizationId: string;
  expiresAt: Date;
  actorId: string;
  organizationExternalId: string;
}

export async function readLocalSession(req: Request): Promise<LocalSession | null> {
  const token = cookie(req, sessionCookie);
  if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
  const session = await system(() => prisma.authSession.findUnique({
    where: { tokenHash: digest(token) },
    include: { user: { select: { clerkUserId: true, isActive: true, organizationId: true } }, organization: { select: { clerkOrgId: true } } },
  }));
  if (!session || session.expiresAt <= new Date() || !session.user.isActive ||
      session.organizationId !== env.CITADELLE_ORGANIZATION_ID || session.user.organizationId !== session.organizationId) return null;
  return {
    tokenHash: session.tokenHash, userId: session.userId, organizationId: session.organizationId,
    expiresAt: session.expiresAt, actorId: session.user.clerkUserId,
    organizationExternalId: session.organization.clerkOrgId,
  };
}

export async function localSessionMiddleware(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const session = await readLocalSession(req);
    if (session) {
      (req as AuthenticatedRequest).auth = {
        userId: session.actorId, orgId: session.organizationExternalId,
        orgRole: '', provider: 'oidc', internalUserId: session.userId,
        sessionExpiresAt: session.expiresAt,
      };
    }
    next();
  } catch (error) { next(error); }
}

export function localOriginGuard(req: Request, res: Response, next: NextFunction): void {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.headers.origin;
    if (origin !== appOrigin()) {
      res.status(403).json({ error: 'Invalid request origin.', code: 'CSRF_ORIGIN' });
      return;
    }
  }
  next();
}

export async function beginLogin(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const configuration = await oidcConfig();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    const challenge = await oidc.calculatePKCECodeChallenge(verifier);
    await system(() => prisma.oidcLogin.create({
      data: { stateHash: digest(state), verifier, nonce,
        organizationId: env.CITADELLE_ORGANIZATION_ID!,
        expiresAt: new Date(Date.now() + LOGIN_SECONDS * 1000) },
    }));
    setCookie(res, stateCookie, state, LOGIN_SECONDS);
    const url = oidc.buildAuthorizationUrl(configuration, {
      redirect_uri: env.OIDC_REDIRECT_URI!, scope: 'openid profile email',
      code_challenge: challenge, code_challenge_method: 'S256', state, nonce,
    });
    res.redirect(url.href);
  } catch (error) { next(error); }
}

export async function finishLogin(req: Request, res: Response, next: NextFunction): Promise<void> {
  clearCookie(res, stateCookie);
  const state = req.query['state'];
  const browserState = cookie(req, stateCookie);
  const received = typeof state === 'string' ? Buffer.from(state) : Buffer.alloc(0);
  const expected = typeof browserState === 'string' ? Buffer.from(browserState) : Buffer.alloc(0);
  if (typeof state !== 'string' || typeof browserState !== 'string' ||
      !/^[a-zA-Z0-9_-]{20,128}$/.test(state) ||
      received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return next(new AppError(401, 'Invalid login state.', 'OIDC_STATE_INVALID'));
  }
  try {
    const login = await system(() => prisma.$transaction(async tx => {
      const pending = await tx.oidcLogin.findUnique({ where: { stateHash: digest(state) } });
      if (!pending || pending.organizationId !== env.CITADELLE_ORGANIZATION_ID || pending.expiresAt <= new Date()) {
        throw new AppError(401, 'Login expired.', 'OIDC_LOGIN_EXPIRED');
      }
      const consumed = await tx.oidcLogin.deleteMany({
        where: { stateHash: digest(state), organizationId: pending.organizationId, expiresAt: { gt: new Date() } },
      });
      if (consumed.count !== 1) throw new AppError(401, 'Login already used.', 'OIDC_LOGIN_EXPIRED');
      return pending;
    }));
    const configuration = await oidcConfig();
    const callback = new URL(env.OIDC_REDIRECT_URI!);
    callback.search = new URL(req.originalUrl, appOrigin()).search;
    const tokens = await oidc.authorizationCodeGrant(configuration, callback, {
      pkceCodeVerifier: login.verifier, expectedState: state,
      expectedNonce: login.nonce, idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims?.sub || claims.iss !== env.OIDC_ISSUER_URL) throw new AppError(401, 'Invalid identity token.', 'OIDC_IDENTITY_INVALID');
    const identity = await system(() => prisma.authIdentity.findUnique({
      where: { issuer_subject: { issuer: claims.iss, subject: claims.sub } },
      include: { user: { select: { id: true, isActive: true, organizationId: true } } },
    }));
    if (!identity || !identity.user.isActive || identity.organizationId !== env.CITADELLE_ORGANIZATION_ID ||
        identity.user.organizationId !== identity.organizationId) {
      throw new AppError(403, 'Employee access has not been approved.', 'OIDC_EMPLOYEE_NOT_LINKED');
    }
    const token = random();
    await system(() => prisma.authSession.create({
      data: { tokenHash: digest(token), userId: identity.userId,
        organizationId: identity.organizationId,
        expiresAt: new Date(Date.now() + SESSION_SECONDS * 1000) },
    }));
    setCookie(res, sessionCookie, token, SESSION_SECONDS);
    res.redirect(new URL('/dashboard', env.FRONTEND_URL).href);
  } catch (error) { next(error); }
}

export async function endSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const prior = await readLocalSession(req);
    const token = cookie(req, sessionCookie);
    if (token) await system(() => prisma.authSession.deleteMany({ where: { tokenHash: digest(token) } }));
    if (prior) {
      const { disconnectUserSockets } = await import('../lib/socket');
      disconnectUserSockets(prior.actorId, prior.organizationExternalId);
    }
    clearCookie(res, sessionCookie);
    let logoutUrl: string | null = null;
    try {
      // A server restart must not make local logout wait for an unavailable IdP.
      const configuration = configPromise ? await configPromise : null;
      if (configuration?.serverMetadata().end_session_endpoint) {
        logoutUrl = oidc.buildEndSessionUrl(configuration, {
          post_logout_redirect_uri: env.OIDC_POST_LOGOUT_REDIRECT_URI!,
        }).href;
      }
    } catch {
      // Local session revocation succeeds even when the identity provider is down.
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ logoutUrl });
  } catch (error) { next(error); }
}

export async function sessionDetails(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const session = await readLocalSession(req);
    if (!session) throw new AppError(401, 'Authentication required.', 'UNAUTHENTICATED');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: { userId: session.actorId, organizationId: session.organizationExternalId, expiresAt: session.expiresAt } });
  } catch (error) { next(error); }
}
