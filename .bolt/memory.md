# Project memory

## Product intent & audience

- React + Vite + Supabase web app for real-time MetaTrader (MT4/MT5) account monitoring, trade history tracking, and multi-broker copy trading management.
- Integrates MetaApi cloud service to relay account/trade data via custom Expert Advisors.
- Target users: traders managing multiple MT accounts across brokers (live monitoring + copy-trade execution).
- Now also integrates Binance Futures (read balance + order preview) via Edge Function.

## Brand personality & voice

- Technical, direct, data-driven communication style.
- User communicates in Traditional Chinese (Cantonese-flavoured); assistant responds in Traditional Chinese.

## Visual design & UX direction

- `.bolt/prompt` specifies: beautiful, production-worthy, non-cookie-cutter designs; Tailwind CSS + Lucide React icons; `@/` path alias. (Not restated.)
- Dashboard-heavy UI: real-time data tables, status indicators, account cards, trade history views.
- Public homepage is "MyTrader Tools"; authenticated homepage is Dashboard — admin/trader-facing controls (e.g. Binance test button) belong on the Dashboard, not the public login page.
- Bilingual (中/EN) success/error messaging pattern in UI feedback.

## Decisions, constraints & rationale

- **`binance-trade` Edge Function (deployed):** actions `get-balance` (Binance USDT-M futures balance) and `preview-order` (BUY/SELL + entry + TP/SL → DRY_RUN calculation only: notional, margin, leverage, TP/SL %, P&L, risk-reward; never places real orders).
- **Secrets policy:** Binance keys must never be hardcoded or placed in frontend; read server-side via `Deno.env.get('BINANCE_API_KEY')` / `BINANCE_API_SECRET` (already present in Supabase Secrets).
- **IP whitelist limitation:** Supabase egress uses shared/non-fixed IPs, so Binance IP whitelisting likely won't work; function returns a clear bilingual error ("Supabase IP 未加入 Binance 白名單") instead of crashing.
- `get-balance` restricted to logged-in admins/traders.
- **Supabase free-tier limits are a critical constraint** (250 MB DB, 100K Edge Function invocations, etc.). Last analysis: DB at 764 MB (app tables ~10 MB; likely job-log bloat, unconfirmed); Edge Function invocations ~864K/month due to 3s MetaApi relay job. No changes made yet; options: slow relay to ~1min, upgrade plan, or fix log bloat first (option 3 recommended first).
- Scaling to ~300 MT accounts: invocation count roughly flat (batch fetch), but DB storage/compute/realtime grow ~27x on trade history.
- Assistant cannot read live Supabase usage meter — estimates derived from app schedules and DB queries.

## Open questions & assumptions

- **Unconfirmed:** background job logs as cause of 764 MB DB bloat (query timed out).
- **Unresolved:** user's choice for Edge Function invocation reduction (slow relay vs upgrade plan).
- **Unresolved:** whether the "測試 Binance 連接" button should move elsewhere (user asked for "CatTraderX 主頁"; no such page exists — placed on Dashboard provisionally).
- **Unconfirmed:** actual Binance connectivity — shared-IP whitelist error expected on first live test; awaiting user's preview test result.
- **Note:** account AC 592264566 / magic 77000 not found in DB; only two MetaApi accounts exist (`M-A-80020103-ICMarketsSC`, `M-CX-460000745-FXPRO`).
- **Assumption:** one Edge Function call fetches all MetaApi accounts in a batch.