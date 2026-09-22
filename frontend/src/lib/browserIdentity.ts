import { z } from 'zod';
export interface BrowserIdentity { userId: string; organizationId: string; slug: string | null }
export interface IdentitySnapshot { key: string; generation: number; identity: BrowserIdentity; signal: AbortSignal }
let current: BrowserIdentity | null = null;
let generation = 0;
let controller = new AbortController();
let tokenProvider: (() => Promise<string | null>) | null = null;
let ready = false;
export const identityKey = (identity: BrowserIdentity): string => JSON.stringify([identity.userId, identity.organizationId]);
export function setBrowserIdentity(identity: BrowserIdentity | null): void {
  controller.abort();
  controller = new AbortController();
  generation++;
  current = identity;
  ready = false;
  tokenProvider = null;
}
export function getIdentity(): IdentitySnapshot | null {
  return current ? { key: identityKey(current), generation, identity: current, signal: controller.signal } : null;
}
export function isCurrentIdentity(snapshot: IdentitySnapshot): boolean {
  return getIdentity()?.generation === snapshot.generation && getIdentity()?.key === snapshot.key;
}
export function setIdentityReady(value: boolean): void { ready = value; }
export function isIdentityReady(): boolean { return ready; }
export function setIdentityTokenProvider(provider: (() => Promise<string | null>) | null): void { tokenProvider = provider; }
const tokenIdentitySchema = z.object({ sub: z.string(), org_id: z.string().optional(), o: z.object({ id: z.string() }).optional() });
export async function freshIdentityToken(snapshot: IdentitySnapshot): Promise<string> {
  if (!isCurrentIdentity(snapshot)) throw new Error('Your account changed. Please reopen this page.');
  const token = await tokenProvider?.();
  if (!token || !isCurrentIdentity(snapshot)) throw new Error('Your session changed. Sign in to continue.');
  // Clerk verifies/authenticates the token; this comparison prevents a token
  // from a newly selected identity in another tab carrying an older journal entry.
  const encodedClaims = token.split('.')[1];
  if (!encodedClaims) throw new Error('Session token does not identify an account.');
  const claims = tokenIdentitySchema.parse(JSON.parse(atob(encodedClaims.replace(/-/g, '+').replace(/_/g, '/'))));
  if (claims.sub !== snapshot.identity.userId || (claims.org_id ?? claims.o?.id) !== snapshot.identity.organizationId) throw new Error('Session token belongs to another account.');
  return token;
}
