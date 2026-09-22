import { useEffect, useState, type JSX } from 'react';
import { useOfflineStore } from '../../store/offlineStore';
import { useAuthStore } from '../../store/authStore';
import { offlineSync, type QueuedMutation } from '../../services/offlineSync';

export function OfflineBanner(): JSX.Element | null {
  const { isOnline, queuedMutations, failedMutations, quarantinedMutations, isSyncing, syncError } = useOfflineStore();
  const identityKey = useAuthStore(state => state.identityKey);
  const [showDetails, setShowDetails] = useState(false);
  const [entries, setEntries] = useState<QueuedMutation[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void offlineSync.refresh().catch(() => { if (active) setError('Device storage is unavailable. Changes cannot be saved offline.'); });
    void offlineSync.entries().then(rows => { if (active) setEntries(rows); });
    return () => { active = false; };
  }, [identityKey, queuedMutations, failedMutations, isSyncing]);
  if (isOnline && !queuedMutations && !quarantinedMutations && !error && !syncError) return null;
  const exportChanges = async (): Promise<void> => {
    const blob = new Blob([await offlineSync.exportPending()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = 'printflow-pending-changes.json'; link.click(); URL.revokeObjectURL(url);
  };
  return <section role="status" aria-live="polite" className="fixed top-0 left-0 right-0 z-50 bg-amber-50 text-gray-900 px-4 py-2 shadow-lg max-h-[80vh] overflow-auto">
    <div className="flex flex-wrap items-center justify-center gap-3 min-h-[44px]">
      <span>{!isOnline && 'Offline. Saved data may be out of date. '}{queuedMutations > 0 && `${queuedMutations} changes awaiting server confirmation. `}{failedMutations > 0 && `${failedMutations} need attention. `}{quarantinedMutations > 0 && 'Older changes have no verified owner; contact support for recovery.'}</span>
      {queuedMutations > 0 && <button className="min-h-[44px] min-w-[44px] px-4 rounded-xl border border-amber-700" onClick={() => setShowDetails(!showDetails)}>{showDetails ? 'Hide changes' : 'Review changes'}</button>}
    </div>
    {(error || syncError) && <p>{error ?? syncError}</p>}
    {showDetails && <div className="mx-auto max-w-3xl space-y-3 py-3">
      <p>Do not re-enter pending sales or orders. Retry keeps the original request ID. Failed changes remain here until confirmed.</p>
      {entries.map(row => <div key={row.id} className="border border-amber-300 rounded-xl p-3 break-words"><p>{row.method.toUpperCase()} {row.url} — {row.status ?? 'pending'}</p><p className="text-sm">{row.id}</p>{row.error && <p className="text-sm">{row.error}</p>}{(row.status === 'failed' || row.status === 'uncertain') && <button className="mt-2 min-h-[44px] px-4 border border-gray-600 rounded-xl" onClick={() => {
        if (window.confirm('Have you verified this change against the server records or with support? Marking it reconciled stops retries and retains a recovery copy on this device.')) void offlineSync.markReconciled(row.id).catch(() => setError('Unable to mark this change reconciled.'));
      }}>Mark reconciled</button>}</div>)}
      <div className="flex flex-wrap gap-3">
        <button className="min-h-[44px] px-4 rounded-xl bg-blue-600 text-white disabled:opacity-50" disabled={!isOnline || isSyncing} onClick={() => { void offlineSync.sync(true); }}>{isSyncing ? 'Synchronizing…' : 'Retry pending changes'}</button>
        <button className="min-h-[44px] px-4 rounded-xl border border-gray-600" onClick={() => { void exportChanges().catch(() => setError('Unable to export changes.')); }}>Export for recovery</button>
      </div>
    </div>}
  </section>;
}
