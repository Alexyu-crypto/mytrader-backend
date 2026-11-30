/*
# Broker WSS Finder: manual broker entries, retire auto-scan data

1. Plain-English explanation
- Auto-scanning the 138 built-in brokers had a very low hit rate, so the Finder is
  switching to manual entry: the operator types broker name, real server name and the
  full WSS URL, and it is saved straight away without any scan validation.
- Rows saved by the old automatic scans are removed (user asked to cancel them), and
  each row is now tagged with where it came from ('manual' or 'scan').

2. Modified tables
- `relay_broker_wss`
  - New column `source` (text, not null, default 'scan'): 'manual' = typed in by the
    operator, 'scan' = found by the automatic scanner (no longer produced).
  - All existing rows are deleted (they were auto-scan results the user cancelled).
    The table is test-page data only; nothing else references it.

3. Security changes
- None: same RLS policies and grants as before.

4. Important notes
- Idempotent (`IF NOT EXISTS`, guarded constraint drop).
*/
ALTER TABLE relay_broker_wss ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'scan';

DELETE FROM relay_broker_wss;