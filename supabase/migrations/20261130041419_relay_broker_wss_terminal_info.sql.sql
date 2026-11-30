/*
# Broker WSS Finder: store broker info from web terminal pages

1. Plain-English explanation
- The Broker WSS Finder now checks each broker's web terminal page for the official
  MetaQuotes marker (`window.__terminal_params`). When found, it also reads the real
  broker company name and the real trade server names (demo/real) printed in that page,
  so the user no longer has to guess or hand-type server names.
- This migration adds columns to store that extra info. No data is deleted or changed.

2. Modified tables
- `relay_broker_wss`
  - `terminal_company` (text, nullable): the broker company name read from the web terminal page.
  - `terminal_servers` (jsonb, nullable): list of trade server names found on the page
    (e.g. ["FxPro-MT5 Demo", "FxPro-MT5 Real"]).

3. Security changes
- No policy changes: the table already has RLS with can_operate() policies for authenticated.
- New columns are covered by the existing table-level grants for authenticated.

4. Important notes
- Fully idempotent (`IF NOT EXISTS`). Safe to re-run.
*/
ALTER TABLE relay_broker_wss ADD COLUMN IF NOT EXISTS terminal_company text;
ALTER TABLE relay_broker_wss ADD COLUMN IF NOT EXISTS terminal_servers jsonb;