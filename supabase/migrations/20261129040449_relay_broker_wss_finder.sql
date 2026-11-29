/*
# Broker WSS Finder results

1. New Tables
- `relay_broker_wss`: one row per broker scanned by the Broker WSS Finder on the test page.
  - `name` (text, unique) broker name from the built-in list
  - `domain` (text) domain that was tried (e.g. fxpro)
  - `status` (text) 'ok' or 'no'
  - `found_url` (text) web terminal page that answered with MetaTrader content
  - `wss_url` (text) web terminal address for the Gateway, e.g. wss://mt5webtraderdemo.fxpro.com/terminal
  - `tested_at` / `test_ok` / `test_note`: result of the last connection test from the page
  - `checked_at` (timestamptz) when the scan last ran for this broker
2. Security
- RLS on; operators only (can_operate()) for select/insert/update/delete.
- Grants to authenticated only.
3. Notes
- Test-page data only; it does not touch live copying.
*/

CREATE TABLE IF NOT EXISTS relay_broker_wss (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 60),
  domain text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'no' CHECK (status IN ('ok', 'no')),
  found_url text NOT NULL DEFAULT '',
  wss_url text NOT NULL DEFAULT '',
  test_ok boolean,
  test_note text NOT NULL DEFAULT '',
  tested_at timestamptz,
  checked_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE relay_broker_wss ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON relay_broker_wss TO authenticated;

DROP POLICY IF EXISTS "Operators read broker wss" ON relay_broker_wss;
CREATE POLICY "Operators read broker wss" ON relay_broker_wss FOR SELECT
TO authenticated USING (can_operate());

DROP POLICY IF EXISTS "Operators add broker wss" ON relay_broker_wss;
CREATE POLICY "Operators add broker wss" ON relay_broker_wss FOR INSERT
TO authenticated WITH CHECK (can_operate());

DROP POLICY IF EXISTS "Operators update broker wss" ON relay_broker_wss;
CREATE POLICY "Operators update broker wss" ON relay_broker_wss FOR UPDATE
TO authenticated USING (can_operate()) WITH CHECK (can_operate());

DROP POLICY IF EXISTS "Operators delete broker wss" ON relay_broker_wss;
CREATE POLICY "Operators delete broker wss" ON relay_broker_wss FOR DELETE
TO authenticated USING (can_operate());
