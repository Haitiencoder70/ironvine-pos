import { useEffect, useState } from 'react';

interface HealthResponse {
  database: string;
  redis: string;
  timestamp: number;
  uptime: number;
}

export function StatusPage(): React.JSX.Element {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    void fetch('/api/health', { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        const body = await response.json() as HealthResponse;
        setHealth(body);
      })
      .catch(() => setHealth(null))
      .finally(() => { window.clearTimeout(timeout); setChecked(true); });
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, []);

  const ready = health?.database === 'healthy';
  const status = !checked ? 'Checking service health…' : ready ? 'Service available' : 'Service unavailable';
  const timestamp = health?.timestamp ? new Date(health.timestamp).toLocaleString() : null;

  return <main className="min-h-screen bg-slate-950 px-4 py-10 text-slate-100">
    <section className="mx-auto max-w-xl rounded-2xl border border-white/10 bg-slate-900 p-6 shadow-2xl">
      <p className="text-sm font-medium text-orange-400">PrintFlow POS</p>
      <h1 className="mt-1 text-2xl font-bold">System status</h1>
      <div className={`mt-6 rounded-xl px-4 py-4 text-lg font-semibold ${ready ? 'bg-green-500/15 text-green-300' : checked ? 'bg-red-500/15 text-red-300' : 'bg-white/5 text-slate-300'}`} role="status">
        {status}
      </div>
      <div className="mt-6 divide-y divide-white/10 rounded-xl border border-white/10">
        <div className="flex min-h-[56px] items-center justify-between gap-4 px-4"><span>API and database</span><span className={ready ? 'text-green-300' : 'text-slate-400'}>{!checked ? 'Checking' : ready ? 'Available' : 'Unavailable'}</span></div>
        <div className="flex min-h-[56px] items-center justify-between gap-4 px-4"><span>Cache</span><span className="text-slate-400">{health?.redis ?? 'Not available'}</span></div>
      </div>
      <p className="mt-5 text-sm text-slate-400">{timestamp ? `Last checked ${timestamp}` : 'Live health information is not available.'}</p>
      <p className="mt-2 text-sm text-slate-500">Payment, email, authentication, and object storage are not covered by this check.</p>
    </section>
  </main>;
}
