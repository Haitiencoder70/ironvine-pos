import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { offlineSync, supportsOfflineMutation } from './offlineSync';
import { openOfflineDatabase, loadOfflineRead, saveOfflineRead } from '../lib/offlineDatabase';
import { getIdentity, setBrowserIdentity, setIdentityReady, setIdentityTokenProvider } from '../lib/browserIdentity';
vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  return { ...actual, default: Object.assign(vi.fn(), { isAxiosError: actual.default.isAxiosError }) };
});
let lock = Promise.resolve();
const alice = { userId: 'alice', organizationId: 'org-a', slug: 'shop-a' };
const tokenFor = (identity = alice): string => `header.${btoa(JSON.stringify({ sub: identity.userId, org_id: identity.organizationId }))}.signature`;
function activate(identity = alice): void {
  setBrowserIdentity(identity); setIdentityReady(true); setIdentityTokenProvider(async () => tokenFor(identity));
}
beforeEach(async () => {
  const db = await openOfflineDatabase(); await db.clear('mutation-queue'); await db.clear('read-cache');
  vi.mocked(axios).mockReset(); activate();
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_name: string, callback: () => Promise<unknown>) => {
    const next = lock.then(callback); lock = next.then(() => undefined, () => undefined); return next;
  } } });
});
describe('durable offline writes', () => {
  it('retains legacy writes instead of replaying them under the current account', async () => {
    const db = await openOfflineDatabase();
    await db.put('mutation-queue', { id: 'legacy', url: '/orders', method: 'post', data: {}, timestamp: 1, retryCount: 0 });
    vi.mocked(axios).mockResolvedValue({ data: {} });
    await offlineSync.sync();
    expect(await db.get('mutation-queue', 'legacy')).toBeDefined();
    expect(axios).not.toHaveBeenCalled();
  });
  it('does not discard failed work after five attempts', async () => {
    await offlineSync.enqueue('/orders', 'post', { customerId: 'customer' });
    vi.mocked(axios).mockRejectedValue(new Error('Unavailable'));
    for (let attempt = 0; attempt < 6; attempt++) await offlineSync.sync();
    expect(await offlineSync.getQueueLength()).toBe(1);
    expect((await offlineSync.entries())[0]?.retryCount).toBe(6);
  });
  it('does not replay one user or organization changes in another identity', async () => {
    const row = await offlineSync.enqueue('/orders', 'post', {});
    activate({ ...alice, userId: 'bob' }); await offlineSync.sync();
    activate({ ...alice, organizationId: 'org-b' }); await offlineSync.sync();
    expect(axios).not.toHaveBeenCalled();
    expect(await (await openOfflineDatabase()).get('mutation-queue', row.id)).toBeDefined();
  });
  it('aborts replay if identity switches during fresh token retrieval', async () => {
    await offlineSync.enqueue('/orders', 'post', {});
    setIdentityTokenProvider(async () => { activate({ ...alice, userId: 'bob' }); return 'bob-token'; });
    await offlineSync.sync();
    expect(axios).not.toHaveBeenCalled();
  });
  it('serializes concurrent sync calls and sends the persisted ID once', async () => {
    const row = await offlineSync.enqueue('/orders', 'post', { customerId: 'a' });
    vi.mocked(axios).mockResolvedValue({ data: {} });
    await Promise.all([offlineSync.sync(), offlineSync.sync()]);
    expect(axios).toHaveBeenCalledTimes(1);
    expect(axios).toHaveBeenCalledWith(expect.objectContaining({ headers: expect.objectContaining({ 'Idempotency-Key': row.id, Authorization: `Bearer ${tokenFor()}` }) }));
    expect(await offlineSync.getQueueLength()).toBe(0);
  });
  it('reuses the same ID after a lost response and retains following writes on failure', async () => {
    const first = await offlineSync.enqueue('/orders', 'post', { customerId: 'a' });
    await offlineSync.enqueue('/orders', 'post', { customerId: 'b' });
    vi.mocked(axios).mockRejectedValueOnce(new Error('Lost response')).mockResolvedValue({ data: {} });
    await offlineSync.sync(); expect(axios).toHaveBeenCalledTimes(1);
    await offlineSync.sync();
    expect(vi.mocked(axios).mock.calls[0]?.[0]).toMatchObject({ headers: { 'Idempotency-Key': first.id } });
    expect(vi.mocked(axios).mock.calls[1]?.[0]).toMatchObject({ headers: { 'Idempotency-Key': first.id } });
    expect(await offlineSync.getQueueLength()).toBe(0);
  });
  it('never queues billing, invites, external effects, or uploads', () => {
    for (const path of ['/billing/checkout', '/settings/users/invite', '/images/upload', '/purchase-orders/a/send']) expect(supportsOfflineMutation(path, 'post', {})).toBe(false);
    expect(supportsOfflineMutation('/products', 'post', new FormData())).toBe(false);
  });
});
it('persists offline reads for the same user/org only', async () => {
  const original = getIdentity()!;
  await saveOfflineRead(original, '/orders', { private: 'alice org a' });
  activate({ ...alice, userId: 'bob' }); expect(await loadOfflineRead(getIdentity()!, '/orders')).toBeUndefined();
  activate({ ...alice, organizationId: 'org-b' }); expect(await loadOfflineRead(getIdentity()!, '/orders')).toBeUndefined();
  activate(); expect(await loadOfflineRead(getIdentity()!, '/orders')).toEqual({ private: 'alice org a' });
});

it('refuses a token for a different org before Clerk identity hooks catch up', async () => {
  await offlineSync.enqueue('/orders', 'post', {});
  setIdentityTokenProvider(async () => tokenFor({ ...alice, organizationId: 'other-org' }));
  await offlineSync.sync();
  expect(axios).not.toHaveBeenCalled();
  expect(await offlineSync.entries()).toHaveLength(1);
});
