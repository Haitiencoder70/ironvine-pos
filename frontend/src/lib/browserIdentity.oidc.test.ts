import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('rechecks the OIDC cookie session against the queued mutation employee', async () => {
  vi.stubEnv('VITE_DEPLOYMENT_PROFILE', 'citadelle');
  vi.stubEnv('VITE_AUTH_PROVIDER', 'oidc');
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ data: { userId: 'employee-a', organizationId: 'business-a' } }),
  });
  vi.stubGlobal('fetch', fetchMock);
  const identity = await import('./browserIdentity');
  identity.setBrowserIdentity({ userId: 'employee-a', organizationId: 'business-a', slug: null });
  const snapshot = identity.getIdentity();
  expect(snapshot).not.toBeNull();
  await expect(identity.freshIdentityToken(snapshot!)).resolves.toBe('');
  expect(fetchMock).toHaveBeenCalledWith('/api/oidc/session', { credentials: 'same-origin', cache: 'no-store' });
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ data: { userId: 'employee-b', organizationId: 'business-a' } }) });
  await expect(identity.freshIdentityToken(snapshot!)).rejects.toThrow('another employee');
});
