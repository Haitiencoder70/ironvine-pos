import axios from 'axios';
import { useOfflineStore } from '../store/offlineStore';
import { freshIdentityToken, getIdentity, isCurrentIdentity, isIdentityReady } from '../lib/browserIdentity';
import { openOfflineDatabase, type QueuedMutation } from '../lib/offlineDatabase';
import { queryClient } from '../lib/queryClient';
import { isOidc } from '../config/deploymentProfile';
export type { QueuedMutation } from '../lib/offlineDatabase';
const origin = (import.meta.env['VITE_API_URL'] as string | undefined) ?? window.location.origin;
export const API_BASE_URL = origin.endsWith('/api') ? origin : `${origin}/api`;
const LOCK_NAME = 'printflow-business-writes-v2';

export class QueuedMutationError extends Error {
  readonly queued = true;
  constructor(readonly requestId: string) {
    super('Saved on this device, pending server confirmation. Review pending changes before submitting again.');
    this.name = 'QueuedMutationError';
  }
}
export function isQueuedMutation(error: unknown): error is QueuedMutationError { return error instanceof QueuedMutationError; }
const businessPath = /^\/(orders|customers|inventory|vendors|purchase-orders|shipments|products|product-categories|pos)(?:\/|$)/;
export function supportsOfflineMutation(url: string, method: string, data: unknown): boolean {
  if (!businessPath.test(url) || !['post', 'put', 'patch', 'delete'].includes(method.toLowerCase())) return false;
  if (/\/(send|request-approval|seed-defaults|tracking-link)(?:\?|$)/.test(url)) return false;
  if (data instanceof FormData || data instanceof Blob || data instanceof ArrayBuffer) return false;
  try { JSON.stringify(data); return typeof data !== 'function'; } catch { return false; }
}
export async function withMutationLock<T>(callback: () => Promise<T>): Promise<T> {
  // Fail closed when the browser cannot coordinate this durable journal across tabs.
  if (!navigator.locks) throw new Error('Pending changes need a browser with secure cross-tab locking. Open this site over HTTPS in a current browser.');
  return navigator.locks.request(LOCK_NAME, callback);
}
function failure(error: unknown): { status: 'pending' | 'failed' | 'uncertain'; error: string } {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  const code = axios.isAxiosError(error) ? (error.response?.data as { code?: string } | undefined)?.code : undefined;
  if (code === 'MUTATION_OUTCOME_UNKNOWN') return { status: 'uncertain', error: 'The server cannot confirm this change. Check the order, sale, or stock records with support before entering it again. Automatic retry is stopped.' };
  const serverMessage = axios.isAxiosError(error) ? (error.response?.data as { error?: string } | undefined)?.error : undefined;
  return {
    status: status && status >= 400 && status < 500 && status !== 408 && status !== 429 && code !== 'IDEMPOTENCY_IN_PROGRESS' ? 'failed' : 'pending',
    error: serverMessage ?? (error instanceof Error ? error.message : 'Server confirmation was not received.'),
  };
}
export const offlineSync = {
  async enqueue(url: string, method: string, data: unknown, id: string = crypto.randomUUID(), snapshot = getIdentity()): Promise<QueuedMutation> {
    if (!snapshot || !isCurrentIdentity(snapshot) || !isIdentityReady()) throw new Error('Verify your account before saving changes.');
    if (!supportsOfflineMutation(url, method, data)) throw new Error('This action requires an online connection.');
    const db = await openOfflineDatabase();
    const tx = db.transaction('mutation-queue', 'readwrite');
    const previous = await tx.store.getAll();
    const timestamp = Math.max(Date.now(), ...previous.map(row => row.timestamp + 1));
    const mutation: QueuedMutation = { id, identityKey: snapshot.key, url, method, data: data ?? null, timestamp, retryCount: 0, status: 'pending' };
    await tx.store.put(mutation);
    await tx.done;
    await this.refresh();
    return mutation;
  },
  async entries(): Promise<QueuedMutation[]> {
    const snapshot = getIdentity();
    if (!snapshot) return [];
    const db = await openOfflineDatabase();
    const entries = await db.getAll('mutation-queue');
    return entries.filter(row => row.identityKey === snapshot.key && row.status !== 'resolved').sort((a, b) => a.timestamp - b.timestamp);
  },
  async getQueueLength(): Promise<number> { return (await this.entries()).length; },
  async refresh(): Promise<void> {
    const snapshot = getIdentity();
    const db = await openOfflineDatabase();
    const entries = await db.getAll('mutation-queue');
    if (snapshot && !isCurrentIdentity(snapshot)) return;
    const own = snapshot ? entries.filter(row => row.identityKey === snapshot.key && row.status !== 'resolved') : [];
    useOfflineStore.setState({ queuedMutations: own.length, failedMutations: own.filter(row => row.status === 'failed' || row.status === 'uncertain').length, quarantinedMutations: snapshot ? entries.filter(row => !row.identityKey).length : 0 });
  },
  async complete(id: string): Promise<void> {
    const db = await openOfflineDatabase();
    await db.delete('mutation-queue', id);
    await this.refresh();
  },
  async recordFailure(id: string, error: unknown): Promise<void> {
    const db = await openOfflineDatabase();
    const row = await db.get('mutation-queue', id);
    if (row) await db.put('mutation-queue', { ...row, ...failure(error), retryCount: row.retryCount + 1 });
    await this.refresh();
  },
  async sync(retryFailed = false): Promise<void> {
    const snapshot = getIdentity();
    if (!navigator.onLine || !snapshot || !isIdentityReady()) return;
    try {
      await withMutationLock(async () => {
        if (!isCurrentIdentity(snapshot)) return;
        useOfflineStore.setState({ isSyncing: true, syncError: null });
        for (const mutation of await this.entries()) {
          if (!isCurrentIdentity(snapshot) || !isIdentityReady()) break;
          if (mutation.status === 'quarantined' || mutation.status === 'uncertain' || (mutation.status === 'failed' && !retryFailed)) break;
          try {
            const token = await freshIdentityToken(snapshot);
            if (!isCurrentIdentity(snapshot)) break;
            await axios({ baseURL: API_BASE_URL, url: mutation.url, method: mutation.method, data: mutation.data, timeout: 15000, signal: snapshot.signal,
              withCredentials: isOidc,
              headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Idempotency-Key': mutation.id, ...(snapshot.identity.slug ? { 'X-Organization-Slug': snapshot.identity.slug } : {}) } });
            await this.complete(mutation.id);
            if (isCurrentIdentity(snapshot)) await queryClient.invalidateQueries();
          } catch (error: unknown) {
            await this.recordFailure(mutation.id, error);
            break; // Preserve dependency order; never skip an unsuccessful write.
          }
        }
      });
    } catch (error) {
      if (isCurrentIdentity(snapshot)) useOfflineStore.setState({ syncError: error instanceof Error ? error.message : 'Unable to sync changes.' });
    } finally {
      useOfflineStore.setState({ isSyncing: false });
      await this.refresh();
    }
  },
  async retry(id: string): Promise<void> {
    const entries = await this.entries();
    if (!entries.some(row => row.id === id)) throw new Error('Change belongs to a different account.');
    await this.sync(true);
  },
  async markReconciled(id: string): Promise<void> {
    const db = await openOfflineDatabase();
    const snapshot = getIdentity();
    const tx = db.transaction('mutation-queue', 'readwrite');
    const row = await tx.store.get(id);
    if (!snapshot || row?.identityKey !== snapshot.key || !['failed', 'uncertain'].includes(row.status ?? '')) throw new Error('Only a rejected or uncertain change can be marked reconciled.');
    await tx.store.put({ ...row, status: 'resolved' });
    await tx.done;
    await this.refresh();
  },
  async exportPending(): Promise<string> {
    const snapshot = getIdentity();
    const rows = await (await openOfflineDatabase()).getAll('mutation-queue');
    return JSON.stringify(rows.filter(row => row.identityKey === snapshot?.key), null, 2);
  },
};
if (typeof window !== 'undefined') window.addEventListener('online', () => { void offlineSync.sync(); });
