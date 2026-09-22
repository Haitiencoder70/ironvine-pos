import { openDB, type DBSchema } from 'idb';
import type { IdentitySnapshot } from './browserIdentity';
export interface QueuedMutation {
  id: string;
  identityKey?: string;
  url: string;
  method: string;
  data: unknown;
  timestamp: number;
  retryCount: number;
  status?: 'pending' | 'failed' | 'uncertain' | 'quarantined' | 'resolved';
  error?: string;
}
interface OfflineDatabase extends DBSchema {
  'mutation-queue': { key: string; value: QueuedMutation };
  'read-cache': { key: string; value: { key: string; identityKey: string; data: unknown; savedAt: number } };
}
export function openOfflineDatabase() {
  return openDB<OfflineDatabase>('printflow-pos-offline', 2, {
    upgrade(db, _old, _new, transaction) {
      if (!db.objectStoreNames.contains('mutation-queue')) db.createObjectStore('mutation-queue', { keyPath: 'id' });
      else {
        const store = transaction.objectStore('mutation-queue');
        void store.openCursor().then(async function quarantine(cursor): Promise<void> {
          if (!cursor) return;
          if (!cursor.value.identityKey) await cursor.update({ ...cursor.value, status: 'quarantined', error: 'Legacy change has no verified owner. Contact support to reconcile it.' });
          await quarantine(await cursor.continue());
        });
      }
      if (!db.objectStoreNames.contains('read-cache')) db.createObjectStore('read-cache', { keyPath: 'key' });
    },
  });
}
export async function saveOfflineRead(identity: IdentitySnapshot, requestKey: string, data: unknown): Promise<void> {
  const db = await openOfflineDatabase();
  const key = JSON.stringify([identity.key, requestKey]);
  await db.put('read-cache', { key, identityKey: identity.key, data, savedAt: Date.now() });
}
export async function loadOfflineRead(identity: IdentitySnapshot, requestKey: string): Promise<unknown | undefined> {
  const db = await openOfflineDatabase();
  return (await db.get('read-cache', JSON.stringify([identity.key, requestKey])))?.data;
}
export async function removeIdentityReads(identity: IdentitySnapshot): Promise<void> {
  const db = await openOfflineDatabase();
  const tx = db.transaction('read-cache', 'readwrite');
  for (const row of await tx.store.getAll()) if (row.identityKey === identity.key) await tx.store.delete(row.key);
  await tx.done;
}
