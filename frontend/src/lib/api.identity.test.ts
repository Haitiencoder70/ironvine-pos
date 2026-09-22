import 'fake-indexeddb/auto';
import axios, { AxiosHeaders, type AxiosAdapter } from 'axios';
import { beforeEach, expect, it, vi } from 'vitest';
import { api, setApiTokenProvider } from './api';
import { setBrowserIdentity, setIdentityReady } from './browserIdentity';
import { openOfflineDatabase } from './offlineDatabase';
import { offlineSync, QueuedMutationError } from '../services/offlineSync';
const identity = { userId: 'alice', organizationId: 'org-a', slug: null };
function activate(userId = 'alice'): void {
  setBrowserIdentity({ ...identity, userId }); setIdentityReady(true); setApiTokenProvider(async () => `header.${btoa(JSON.stringify({ sub: userId, org_id: identity.organizationId }))}.signature`);
}
beforeEach(async () => {
  activate();
  const db = await openOfflineDatabase(); await db.clear('mutation-queue'); await db.clear('read-cache');
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_name: string, callback: () => Promise<unknown>) => callback() } });
});
it('journals the request ID and payload before the first transmission', async () => {
  const adapter: AxiosAdapter = async config => {
    const rows = await offlineSync.entries();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(config.headers.get('Idempotency-Key'));
    expect(rows[0]?.data).toEqual({ customerId: 'customer' });
    return { data: { data: { id: 'order' } }, status: 201, statusText: 'Created', headers: new AxiosHeaders(), config };
  };
  await api.post('/orders', { customerId: 'customer' }, { adapter });
  expect(await offlineSync.entries()).toEqual([]);
});
it('rejects with a typed queued outcome and suppresses server-success callbacks after loss', async () => {
  const adapter: AxiosAdapter = async config => { throw new axios.AxiosError('Lost response', 'ERR_NETWORK', config); };
  const success = vi.fn();
  await expect(api.post('/orders', { customerId: 'customer' }, { adapter }).then(success)).rejects.toBeInstanceOf(QueuedMutationError);
  expect(success).not.toHaveBeenCalled();
  expect(await offlineSync.entries()).toHaveLength(1);
  const id = (await offlineSync.entries())[0]?.id;
  await expect(api.post('/orders', { customerId: 'customer' }, { adapter, headers: { 'Idempotency-Key': id } })).rejects.toMatchObject({ requestId: id });
  expect(await offlineSync.entries()).toHaveLength(1);
});
it('journals two identical sales as separate customer transactions', async () => {
  const adapter: AxiosAdapter = async config => { throw new axios.AxiosError('Lost response', 'ERR_NETWORK', config); };
  await expect(api.post('/pos/sale', { items: ['same-cart'] }, { adapter })).rejects.toBeInstanceOf(QueuedMutationError);
  await expect(api.post('/pos/sale', { items: ['same-cart'] }, { adapter })).rejects.toBeInstanceOf(QueuedMutationError);
  const rows = await offlineSync.entries();
  expect(rows).toHaveLength(2);
  expect(rows[0]?.id).not.toBe(rows[1]?.id);
});
it('returns persistent offline reads only for the active identity', async () => {
  const adapter: AxiosAdapter = async config => ({ data: { data: ['alice-order'] }, status: 200, statusText: 'OK', headers: new AxiosHeaders(), config });
  await api.get('/orders', { adapter });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  expect((await api.get('/orders', { adapter })).data).toEqual({ data: ['alice-order'] });
  activate('bob');
  await expect(api.get('/orders', { adapter })).rejects.toThrow('no saved data');
});
it('uses the verified account cache when token refresh fails during a connectivity drop', async () => {
  const live: AxiosAdapter = async config => ({ data: { data: ['saved-order'] }, status: 200, statusText: 'OK', headers: new AxiosHeaders(), config });
  await api.get('/orders', { adapter: live });
  setApiTokenProvider(async () => { throw new Error('Clerk is unreachable'); });
  const network = vi.fn<AxiosAdapter>(live);
  const response = await api.get('/orders', { adapter: network });
  expect(response.data).toEqual({ data: ['saved-order'] });
  expect(response.headers['x-offline-snapshot']).toBe('true');
  expect(network).not.toHaveBeenCalled();
});
it('drops late responses after an identity switch instead of caching old data', async () => {
  const adapter: AxiosAdapter = async config => {
    activate('bob');
    return { data: { data: ['alice-order'] }, status: 200, statusText: 'OK', headers: new AxiosHeaders(), config };
  };
  await expect(api.get('/orders', { adapter })).rejects.toThrow('Account changed');
  expect(await (await openOfflineDatabase()).count('read-cache')).toBe(0);
});
