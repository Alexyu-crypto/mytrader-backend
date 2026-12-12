# Project memory

## Product intent & audience

- React + Vite + Supabase web app for real-time MetaTrader (MT4/MT5) account monitoring, trade history tracking, and multi-broker copy trading management.
- Integrates MetaApi cloud service to relay account/trade data via custom Expert Advisors.
- Target users: traders managing multiple MT accounts across brokers (live monitoring + copy-trade execution).
- Also integrates Binance Futures (read balance + order preview) — via Queue + VM mode (see decisions).

## Brand personality & voice

- Technical, direct, data-driven communication style.
- User communicates in Traditional Chinese (Cantonese-flavoured); assistant responds in Traditional Chinese.

## Visual design & UX direction

- Dashboard-heavy UI: real-time data tables, status indicators, account cards, trade history views.
- Public homepage is "MyTrader Tools"; authenticated homepage is Dashboard — admin/trader-facing controls (e.g. Binance test button) belong on the Dashboard, not the public login page.
- Bilingual (中/EN) success/error messaging pattern in UI feedback.

## Decisions, constraints & rationale

- **Queue + VM mode (user-mandated):** Direct Binance calls from Supabase are blocked (shared egress IP not whitelisted). `trade_queue` table: `id, side, symbol, quantity, tp, sl, status (pending/done/failed), result, created_at`, with RLS — frontend may insert/read only; VM (service permissions) updates status/result.
- **VM worker delivered:** `binance_queue_worker.py` (Python stdlib only, no pip; co-located with existing `relay_gateway.py`) polls `trade_queue` every 5s, processes pending rows via Binance Futures REST + HMAC signing, updates to done/failed with result. `start_worker.bat` for Windows. Two-step user setup on VM: whitelist VM IP in Binance, fill Supabase anon + service-role keys in script (or env vars).
- **TEST queue rows:** test button inserts a TEST/BTCUSDT pending row; worker only reads futures balance for TEST rows. BUY/SELL rows are marked failed with "real order execution disabled" — no live orders.
- **Atomic row claiming** in worker prevents duplicate processing if two workers run.
- **Binance keys:** prefer env vars `BINANCE_API_KEY`/`BINANCE_API_SECRET`; fallback to script-top config. Never in frontend; server-side reads via `Deno.env.get(...)`.
- **`binance-trade` Edge Function retained untouched** (actions `get-balance`, `preview-order` — DRY_RUN only), for future use; frontend must not call it for order placement.
- **Hard rule (user):** No trade execution toggle; no real orders; no live trading without explicit user confirmation.
- **Supabase free-tier limits are a critical constraint** (DB at 764 MB, app tables ~10 MB; likely job-log bloat, unconfirmed). Edge Function invocations ~864K/month due to 3s MetaApi relay job. Options: slow relay to ~1min, upgrade plan, or fix log bloat first (option 3 recommended first).
- Scaling to ~300 MT accounts: invocation count roughly flat (batch fetch), but DB storage/compute/realtime grow ~27x on trade history.
- Assistant cannot read live Supabase usage meter — estimates derived from app schedules and DB queries.

## Open questions & assumptions

- **Unconfirmed:** background job logs as cause of 764 MB DB bloat (query timed out).
- **Unresolved:** user's choice for Edge Function invocation reduction (slow relay vs upgrade plan).
- **Awaiting user test:** end-to-end Queue + VM flow — worker delivered; user to run it and press「測試 Binance 連接」to verify.
- **Deferred by user (do not act on in current task):** MT4 / magic 77000 account issues. Note: only two MetaApi accounts exist (`M-A-80020103-ICMarketsSC`, `M-CX-460000745-FXPRO`).
- **Assumption:** one Edge Function call fetches all MetaApi accounts in a batch.