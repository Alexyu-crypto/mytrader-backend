import { useState } from 'react';
import { Loader2, Wallet } from 'lucide-react';
import { fetchBinanceBalances, type BinanceBalance } from '@/lib/binanceTrade';
import { formatCurrency } from '@/lib/format';

export function BinanceConnectionCard() {
  const [busy, setBusy] = useState(false);
  const [balances, setBalances] = useState<BinanceBalance[] | null>(null);
  const [error, setError] = useState('');

  const test = async () => {
    setBusy(true);
    setError('');
    setBalances(null);
    const { balances: rows, error: err } = await fetchBinanceBalances();
    setBusy(false);
    if (err) return setError(err);
    setBalances(rows ?? []);
  };

  return (
    <section className="rounded-xl border border-slate-700 bg-slate-800/50 p-5">
      <div className="flex flex-wrap items-start gap-4">
        <span className={`p-2.5 rounded-lg border ${balances ? 'bg-amber-500/10 text-amber-300 border-amber-500/30' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
          <Wallet className="w-5 h-5" />
        </span>
        <div className="flex-1 min-w-[220px]">
          <h2 className="text-white font-semibold">Binance Connection · Binance 連接</h2>
          <p className="text-slate-400 text-sm mt-0.5 leading-6">
            Reads the USDT-M Futures balance directly from Binance via the server. Keys are stored server-side only. 經伺服器直接讀取 Binance 合約戶口結餘，API 密鑰只存喺伺服器。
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

      {balances && (
        balances.length === 0 ? (
          <p className="mt-4 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">Connected, but the futures account holds no assets yet. 已連接，但合約戶口暫無資產。</p>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-lg border border-slate-700">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-400 border-b border-slate-700">
                  <th className="px-3 py-2 font-medium">Asset</th>
                  <th className="px-3 py-2 font-medium text-right">Balance 結餘</th>
                  <th className="px-3 py-2 font-medium text-right">Available 可用</th>
                  <th className="px-3 py-2 font-medium text-right">Unrealized P&L 未實現</th>
                </tr>
              </thead>
              <tbody>
                {balances.map((b) => (
                  <tr key={b.asset} className="border-b border-slate-800 last:border-0">
                    <td className="px-3 py-2 font-medium text-white">{b.asset}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-200">{formatCurrency(b.balance)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-300">{formatCurrency(b.available)}</td>
                    <td className={`px-3 py-2 text-right tabular-nums ${b.unrealized_pnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{formatCurrency(b.unrealized_pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      {error && <p className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300 leading-6">{error}</p>}
    </section>
  );
}
