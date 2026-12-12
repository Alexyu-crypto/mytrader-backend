# Project memory

## Product intent & audience

- React + Vite + Supabase web app for real-time MetaTrader (MT4/MT5) account monitoring, trade history tracking, and multi-broker copy trading management.
- Integrates MetaApi cloud service to relay account/trade data via custom Expert Advisors.
- Target users: traders managing multiple MT accounts across brokers (live monitoring + copy-trade execution).
- Also integrates Binance Futures (read balance + order preview) — now via Queue + VM mode (see decisions).

## Brand personality & voice

- Technical, direct, data-driven communication style.
- User communicates in Traditional Chinese (Cantonese-flavoured); assistant responds in Traditional Chinese.

## Visual design & UX direction

- `.bolt/prompt` specifies: beautiful, production-worthy, non-cookie-cutter designs; Tailwind CSS + Lucide React icons; `@/` path alias. (Not restated.)
- Dashboard-heavy UI: real-time data tables, status indicators, account cards, trade history views.
- Public homepage is "MyTrader Tools"; authenticated homepage is Dashboard — admin/trader-facing controls (e.g. Binance test button) belong on the Dashboard, not the public login page.
- Bilingual (中/EN) success/error messaging pattern in UI feedback.

## Decisions, constraints & rationale

- **Queue + VM mode (current, user-mandated):** Direct Binance calls from Supabase are blocked (shared egress IP not whitelisted / blocked by Binance). New `trade_queue` table: `id, side, symbol, quantity, tp, sl, status (pending/done/failed), result, created_at`, with RLS — frontend may insert/read only; VM (service permissions) updates status/result.
- **"測試 Binance 連接" button no longer calls Binance directly.** It inserts a `trade_queue` row with `status = pending` (test row: side = TEST / BTCUSDT, connection test only), shows「等待 VM 執行中...」, and polls every 3s until the VM worker writes done/failed + result.
- **`binance-trade` Edge Function retained untouched** (actions `get-balance`, `preview-order` — DRY_RUN only), for possible future use; frontend must not call it for order placement.
- **Hard rule (user):** No trade execution toggle; no real orders; no live trading without explicit user confirmation.
- **Pending infra piece:** a VM worker script that polls `trade_queue` for pending rows, calls Binance from the VM's whitelisted IP, and updates status/result. Offered to user; not yet written.
- **Secrets policy:** Binance keys never hardcoded or in frontend; read server-side via `Deno.env.get(...)` (already in Supabase Secrets).
- **Supabase free-tier limits are a critical constraint** (DB at 764 MB, app tables ~10 MB; likely job-log bloat, unconfirmed). Edge Function invocations ~864K/month due to 3s MetaApi relay job. Options: slow relay to ~1min, upgrade plan, or fix log bloat first (option 3 recommended first).
- Scaling to ~300 MT accounts: invocation count roughly flat (batch fetch), but DB storage/compute/realtime grow ~27x on trade history.
- Assistant cannot read live Supabase usage meter — estimates derived from app schedules and DB queries.

## Open questions & assumptions

- **Unconfirmed:** background job logs as cause of 764 MB DB bloat (query timed out).
- **Unresolved:** user's choice for Edge Function invocation reduction (slow relay vs upgrade plan).
- **Unresolved:** whether to write the VM worker script — awaiting user's go-ahead.
- **Deferred by user (do not act on in current task):** MT4 / magic 77000 account issues. Note: only two MetaApi accounts exist (`M-A-80020103-ICMarketsSC`, `M-CX-460000745-FXPRO`).
- **Unconfirmed:** end-to-end Queue + VM flow — awaiting user's test result after VM worker runs.
- **Assumption:** one Edge Function call fetches all MetaApi accounts in a batch.