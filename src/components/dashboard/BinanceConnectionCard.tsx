import { useEffect, useState } from 'react';
import { Loader2, Wallet } from 'lucide-react';
import { supabase } from '@/lib/supabase';

type QueueRow = {
  id: string;
  status: 'pending' | 'done' | 'failed';
  result: Record<string, unknown> | null;
  created_at: string;
};

// Enqueue only: the browser never calls Binance (its IPs are blocked). A VM worker
// with a whitelisted IP picks up pending rows and writes the result back.
async function enqueueTest(): Promise<{ id: string } | { error: string }> {
  const { data, error } = await supabase
    .from('trade_queue')
    .insert({ side: 'TEST', symbol: 'BTCUSDT', status: 'pending' })
    .select('id')
    .single();
  if (error || !data) {
    if (error?.code === '42501') return { error: '請先登入管理員或交易員帳號 / Please sign in as an admin or trader.' };
    return { error: '無法寫入隊列，請再試。 / Could not enqueue the request. Please try again.' };
  }
  return { id: data.id };
}

export function BinanceConnectionCard() {
  const [busy, setBusy] = useState(false);
  const [waitingId, setWaitingId] = useState<string | null>(null);
  const [row, setRow] = useState<QueueRow | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!waitingId) return;
    let cancelled = false;
    const poll = async () => {
      const { data } = await supabase.from('trade_queue').select('id, status, result, created_at').eq('id', waitingId).maybeSingle();
      if (cancelled) return;
      if (data && data.status !== 'pending') {
        setRow(data as QueueRow);
        setWaitingId(null);
        setBusy(false);
      }
    };
    poll();
    const timer = setInterval(poll, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [waitingId]);

  const test = async () => {
    setBusy(true);
    setError('');
    setRow(null);
    const res = await enqueueTest();
    if ('error' in res) {
      setBusy(false);
      return setError(res.error);
    }
    setWaitingId(res.id);
  };

  const resultError = row?.result && typeof row.result === 'object' && typeof (row.result as Record<string, unknown>).error === 'string'
    ? String((row.result as Record<string, unknown>).error)
    : null;

  return (
    <section className="rounded-xl border border-slate-700 bg-slate-800/50 p-5">
      <div className="flex flex-wrap items-start gap-4">
        <span className={`p-2.5 rounded-lg border ${row?.status === 'done' ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30' : row?.status === 'failed' ? 'bg-red-500/10 text-red-300 border-red-500/30' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
          <Wallet className="w-5 h-5" />
        </span>
        <div className="flex-1 min-w-[220px]">
          <h2 className="text-white font-semibold">Binance Connection · Binance 連接</h2>
          <p className="text-slate-400 text-sm mt-0.5 leading-6">
            Requests are queued and executed by the VM worker with a whitelisted IP. No order is ever placed — read-only. 要求會排隊，由已加白名單嘅 VM 執行；只讀不落單。
          </p>
        </div>
        <button
          onClick={test}
          disabled={busy}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-black disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wallet className="w-4 h-4" />}
          測試 Binance 連接
        </button>
      </div>

      {waitingId && (
        <p className="mt-4 flex items-center gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
          <Loader2 className="w-4 h-4 animate-spin" /> 等待 VM 執行中... Waiting for the VM worker...
        </p>
      )}

      {row?.status === 'done' && (
        <p className="mt-4 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300 leading-6">
          VM 已執行完成。 {row.result ? <span className="font-mono text-xs break-all">{JSON.stringify(row.result)}</span> : null}
        </p>
      )}

      {row?.status === 'failed' && (
        <p className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300 leading-6">
          VM 執行失敗{resultError ? `：${resultError}` : ''}。 VM execution failed{resultError ? `: ${resultError}` : ''}.
        </p>
      )}

      {error && <p className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300 leading-6">{error}</p>}
    </section>
  );
}
