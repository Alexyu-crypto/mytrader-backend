import { supabase } from '@/lib/supabase';

export interface BinanceBalance {
  asset: string;
  balance: number;
  available: number;
  unrealized_pnl: number;
}

export interface BinancePreview {
  side: 'BUY' | 'SELL';
  symbol: string;
  entry_price: number;
  take_profit: number;
  stop_loss: number;
  quantity: number;
  leverage: number;
  notional_usdt: number;
  margin_usdt: number;
  tp_distance_pct: number;
  sl_distance_pct: number;
  profit_at_tp_usdt: number;
  loss_at_sl_usdt: number;
  risk_reward: number | null;
  note: string;
}

const MESSAGES: Record<string, string> = {
  keys_missing: 'Binance API keys are not set in the server secrets yet. 伺服器仍未設定 Binance API 密鑰。',
  ip_whitelist: 'Supabase IP 未加入 Binance 白名單 / Supabase IP is not whitelisted in Binance.',
  binance_rejected: 'Binance rejected the request. Binance 拒絕咗請求。',
  bad_side: 'Side must be BUY or SELL. 方向必須係 BUY 或 SELL。',
  bad_price: 'Entry, TP and SL prices must be positive numbers. 入場價、TP、SL 必須係正數。',
  bad_quantity: 'Quantity must be between 0 and 1,000,000. 數量超出範圍。',
  bad_leverage: 'Leverage must be between 1x and 125x. 槓桿必須喺 1 至 125 倍。',
  bad_tp_sl_direction: 'TP/SL direction does not match the side. TP/SL 方向同 BUY/SELL 唔相符。',
  forbidden: 'Only admins and traders can use Binance tools. 只有管理員同交易員可以用。',
  unauthorized: 'Please sign in first. 請先登入。',
};
const FALLBACK = 'Something went wrong. Please try again. 操作失敗，請再試。';

export async function callBinanceTrade<T = Record<string, unknown>>(
  body: Record<string, unknown>,
): Promise<{ data: T | null; error: string | null }> {
  const { data, error } = await supabase.functions.invoke('binance-trade', { body });
  if (!error && data?.ok) return { data: data as T, error: null };
  let code = typeof data?.error === 'string' ? data.error : '';
  const ctx = (error as { context?: Response } | null)?.context;
  if (!code && ctx && typeof ctx.json === 'function') {
    const parsed = await ctx.json().catch(() => null);
    if (typeof parsed?.error === 'string') code = parsed.error;
  }
  return { data: null, error: MESSAGES[code] ?? FALLBACK };
}

export async function fetchBinanceBalances(): Promise<{ balances: BinanceBalance[] | null; error: string | null }> {
  const { data, error } = await callBinanceTrade({ action: 'get-balance' });
  if (error || !data || !Array.isArray(data.balances)) return { balances: null, error: error ?? FALLBACK };
  return { balances: data.balances as BinanceBalance[], error: null };
}

export async function previewBinanceOrder(input: {
  side: 'BUY' | 'SELL';
  symbol: string;
  entry: number;
  tp: number;
  sl: number;
  quantity?: number;
  leverage?: number;
}): Promise<{ preview: BinancePreview | null; error: string | null }> {
  const { data, error } = await callBinanceTrade({ action: 'preview-order', ...input });
  if (error || !data || data.dry_run !== true) return { preview: null, error: error ?? FALLBACK };
  return { preview: data as unknown as BinancePreview, error: null };
}
