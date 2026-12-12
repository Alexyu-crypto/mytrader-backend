/*
# Create trade_queue table (Queue + VM worker mode)

1. Why
- Binance blocks Supabase's shared egress IPs (IP whitelist cannot be satisfied),
  so the browser no longer calls Binance directly. Instead, the frontend enqueues
  a row and an external VM worker (with a whitelisted IP) picks it up.

2. New Tables
- `trade_queue`
  - `id` (uuid, primary key, default gen_random_uuid())
  - `side` (text, e.g. BUY / SELL)
  - `symbol` (text, e.g. BTCUSDT)
  - `quantity` (numeric, nullable)
  - `tp` (numeric, nullable take-profit price)
  - `sl` (numeric, nullable stop-loss price)
  - `status` (text, 'pending' | 'done' | 'failed', default 'pending')
  - `result` (jsonb, nullable — worker output / error detail)
  - `created_at` (timestamptz, default now())

3. Security
- RLS enabled. No real orders are placed by this table — it is an inert queue.
- authenticated may INSERT (enqueue) and SELECT (watch progress).
- No UPDATE/DELETE for browser roles: only the VM worker, via service_role, advances status.
- Grants: INSERT/SELECT for authenticated (column-safe), full for service_role.
*/

CREATE TABLE IF NOT EXISTS trade_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  side text,
  symbol text,
  quantity numeric,
  tp numeric,
  sl numeric,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE trade_queue ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "authenticated_can_enqueue" ON trade_queue;
CREATE POLICY "authenticated_can_enqueue"
ON trade_queue FOR INSERT
TO authenticated
WITH CHECK (true);

DROP POLICY IF EXISTS "authenticated_can_watch_queue" ON trade_queue;
CREATE POLICY "authenticated_can_watch_queue"
ON trade_queue FOR SELECT
TO authenticated
USING (true);

GRANT INSERT (side, symbol, quantity, tp, sl) ON trade_queue TO authenticated;
GRANT SELECT ON trade_queue TO authenticated;
GRANT ALL ON trade_queue TO service_role;
