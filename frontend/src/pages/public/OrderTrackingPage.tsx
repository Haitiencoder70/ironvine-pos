import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { API_BASE_URL } from '../../services/offlineSync';

interface TrackingRecord {
  orderNumber: string;
  status: string;
  dueDate: string | null;
  createdAt: string;
  organization: { name: string; logoUrl: string | null };
  history: Array<{ toStatus: string; createdAt: string }>;
}

const label = (value: string): string => value.toLowerCase().split('_').map(word => word[0]?.toUpperCase() + word.slice(1)).join(' ');

export function OrderTrackingPage(): React.JSX.Element {
  const { token = '' } = useParams();
  const [record, setRecord] = useState<TrackingRecord | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`${API_BASE_URL}/tracking/order/${encodeURIComponent(token)}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('not found');
        const payload = await response.json() as { data: TrackingRecord };
        setRecord(payload.data);
      })
      .catch(error => { if (!(error instanceof DOMException && error.name === 'AbortError')) setFailed(true); });
    return () => controller.abort();
  }, [token]);

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 px-4 py-10">
      <section className="mx-auto max-w-xl rounded-2xl border border-white/10 bg-slate-900 p-6 shadow-2xl">
        {!record && !failed && <p className="py-16 text-center text-slate-400">Loading order status…</p>}
        {failed && <div className="py-16 text-center"><h1 className="text-2xl font-bold">Tracking link unavailable</h1><p className="mt-2 text-slate-400">Ask the shop for a new tracking link.</p></div>}
        {record && <>
          <header className="border-b border-white/10 pb-5">
            {record.organization.logoUrl && <img src={record.organization.logoUrl} alt="" className="mb-4 h-12 max-w-48 object-contain" />}
            <p className="text-sm text-orange-400">{record.organization.name}</p>
            <h1 className="mt-1 text-2xl font-bold">Order {record.orderNumber}</h1>
            <div className="mt-4 inline-flex min-h-[44px] items-center rounded-full bg-orange-500/15 px-4 font-semibold text-orange-300">{label(record.status)}</div>
          </header>
          <dl className="grid grid-cols-2 gap-4 border-b border-white/10 py-5 text-sm">
            <div><dt className="text-slate-500">Created</dt><dd className="mt-1">{new Date(record.createdAt).toLocaleDateString()}</dd></div>
            <div><dt className="text-slate-500">Due</dt><dd className="mt-1">{record.dueDate ? new Date(record.dueDate).toLocaleDateString() : 'To be confirmed'}</dd></div>
          </dl>
          <div className="pt-5"><h2 className="font-semibold">Progress</h2><ol className="mt-4 space-y-4">
            {record.history.map((event, index) => <li key={`${event.createdAt}-${index}`} className="flex gap-3"><span className="mt-1.5 h-3 w-3 flex-none rounded-full bg-orange-500" /><div><p>{label(event.toStatus)}</p><p className="text-xs text-slate-500">{new Date(event.createdAt).toLocaleString()}</p></div></li>)}
          </ol></div>
        </>}
      </section>
    </main>
  );
}
