/*
# Broker WSS Finder: allow 3 scan states

1. Plain-English explanation
- The Broker WSS Finder now reports three possible results instead of two:
  'ok' = found the real MetaQuotes terminal (window.__terminal_params, layer 2),
  'server-list' = layer-1 shell page that publishes the broker's real server list (mt5servers),
  '403' = the web trader host answered but blocks robots (needs browser verification) —
          this is a real web trader domain, not a miss,
  'no' = nothing found.
- The old data stays valid: existing 'ok' rows keep their meaning. No data is changed or deleted.

2. Modified tables
- `relay_broker_wss`
  - `status`: allowed values widen from ('ok','no') to ('ok','server-list','403','no').

3. Security changes
- None: same RLS policies and grants as before.

4. Important notes
- Idempotent: re-running the CHECK constraint change is safe (checked with a DO block).
*/
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'relay_broker_wss_status_check' AND conrelid = 'relay_broker_wss'::regclass
  ) THEN
    ALTER TABLE relay_broker_wss DROP CONSTRAINT relay_broker_wss_status_check;
  END IF;
END $$;

ALTER TABLE relay_broker_wss
  ADD CONSTRAINT relay_broker_wss_status_check
  CHECK (status IN ('ok', 'server-list', '403', 'no'));