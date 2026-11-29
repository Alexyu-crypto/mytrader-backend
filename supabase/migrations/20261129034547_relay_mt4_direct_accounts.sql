/*
# MT4 direct accounts for the Relay Gateway (Relay Test group)

Adds an "MT4 - 直連" list to the Relay Test page. Operators add MT4 accounts one by one
(broker, server, login, password, optional host/port). The Windows Relay Gateway reads the list
with its gateway key, logs every account in through the MTsocketAPI SDK MT4 client (no terminal,
no EA), writes the list into its own gateway_config.json and reports status back.
Nothing here touches the MT5 gateway functions, copy_settings, copy_groups, MetaAPI or crons.

1. New table `relay_mt4_accounts`
- `id` (uuid, pk), `group_id` (uuid -> relay_groups, cascade)
- `broker` (text), `server` (text, e.g. FxPro-MT4), `login` (bigint), `password` (text)
- `host` (text, optional; blank = find by server name), `port` (int, default 443)
- `desired_state` (text: connected / disconnected) - set by the 全部連接 / 全部斷線 buttons
- `status` (text: connected / disconnected / login_failed), `positions_count` (int),
  `last_error` (text), `status_at` (timestamptz) - written by the gateway only
- `test_requested_at`, `test_done_at` (timestamptz), `test_result` (text) - test order button
- `created_at`; unique (group_id, server, login)

2. New functions (gateway key required, same key as the MT5 gateway)
- `relay_gateway_mt4_list(key)`: returns the group's MT4 accounts including passwords.
- `relay_gateway_mt4_report(key, rows)`: batch status update for up to 500 accounts.

3. Security
- RLS on; 4 policies (select/insert/update/delete) limited to can_operate() operators.
- Operators can never read the password column through the API (column-level SELECT grant);
  only the gateway function returns it, and only for a valid gateway key.
- Operators can update only broker/server/login/password/host/port/desired_state/test_requested_at;
  status columns are written only by the gateway function.
*/

CREATE TABLE IF NOT EXISTS relay_mt4_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES relay_groups(id) ON DELETE CASCADE,
  broker text NOT NULL DEFAULT '' CHECK (length(broker) <= 60),
  server text NOT NULL CHECK (length(server) BETWEEN 1 AND 100),
  login bigint NOT NULL CHECK (login > 0),
  password text NOT NULL CHECK (length(password) BETWEEN 1 AND 64),
  host text NOT NULL DEFAULT '' CHECK (length(host) <= 200),
  port int NOT NULL DEFAULT 443 CHECK (port BETWEEN 1 AND 65535),
  desired_state text NOT NULL DEFAULT 'connected' CHECK (desired_state IN ('connected', 'disconnected')),
  status text NOT NULL DEFAULT 'disconnected' CHECK (status IN ('connected', 'disconnected', 'login_failed')),
  positions_count int NOT NULL DEFAULT 0,
  last_error text,
  status_at timestamptz,
  test_requested_at timestamptz,
  test_done_at timestamptz,
  test_result text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, server, login)
);
CREATE INDEX IF NOT EXISTS relay_mt4_accounts_group_idx ON relay_mt4_accounts(group_id, created_at);

ALTER TABLE relay_mt4_accounts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON relay_mt4_accounts FROM anon, authenticated;
GRANT SELECT (id, group_id, broker, server, login, host, port, desired_state, status, positions_count,
  last_error, status_at, test_requested_at, test_done_at, test_result, created_at) ON relay_mt4_accounts TO authenticated;
GRANT INSERT (group_id, broker, server, login, password, host, port) ON relay_mt4_accounts TO authenticated;
GRANT UPDATE (broker, server, login, password, host, port, desired_state, test_requested_at) ON relay_mt4_accounts TO authenticated;
GRANT DELETE ON relay_mt4_accounts TO authenticated;

DROP POLICY IF EXISTS "operator_select_relay_mt4" ON relay_mt4_accounts;
CREATE POLICY "operator_select_relay_mt4" ON relay_mt4_accounts FOR SELECT TO authenticated USING (can_operate());
DROP POLICY IF EXISTS "operator_insert_relay_mt4" ON relay_mt4_accounts;
CREATE POLICY "operator_insert_relay_mt4" ON relay_mt4_accounts FOR INSERT TO authenticated WITH CHECK (can_operate());
DROP POLICY IF EXISTS "operator_update_relay_mt4" ON relay_mt4_accounts;
CREATE POLICY "operator_update_relay_mt4" ON relay_mt4_accounts FOR UPDATE TO authenticated USING (can_operate()) WITH CHECK (can_operate());
DROP POLICY IF EXISTS "operator_delete_relay_mt4" ON relay_mt4_accounts;
CREATE POLICY "operator_delete_relay_mt4" ON relay_mt4_accounts FOR DELETE TO authenticated USING (can_operate());

CREATE OR REPLACE FUNCTION relay_gateway_mt4_list(p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_group uuid; v_rows jsonb;
BEGIN
  SELECT id INTO v_group FROM relay_groups
  WHERE gateway_key_hash IS NOT NULL AND gateway_key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex');
  IF v_group IS NULL THEN RAISE EXCEPTION 'gateway key rejected' USING ERRCODE = '42501'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'broker', a.broker, 'server', a.server, 'login', a.login::text, 'password', a.password,
      'host', a.host, 'port', a.port, 'desired_state', a.desired_state,
      'test_requested_at', a.test_requested_at, 'test_done_at', a.test_done_at) ORDER BY a.created_at), '[]'::jsonb)
  INTO v_rows FROM relay_mt4_accounts a WHERE a.group_id = v_group;
  RETURN v_rows;
END $$;
REVOKE EXECUTE ON FUNCTION relay_gateway_mt4_list(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_gateway_mt4_list(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION relay_gateway_mt4_report(p_key text, p_rows jsonb)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_group uuid; v_count int;
BEGIN
  SELECT id INTO v_group FROM relay_groups
  WHERE gateway_key_hash IS NOT NULL AND gateway_key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex');
  IF v_group IS NULL THEN RAISE EXCEPTION 'gateway key rejected' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 500 THEN RAISE EXCEPTION 'invalid rows'; END IF;

  UPDATE relay_mt4_accounts a SET
    status = CASE WHEN r->>'status' IN ('connected', 'disconnected', 'login_failed') THEN r->>'status' ELSE a.status END,
    positions_count = greatest(0, coalesce((r->>'positions')::int, 0)),
    last_error = left(nullif(r->>'error', ''), 300),
    status_at = now(),
    test_done_at = CASE WHEN r ? 'test_result' THEN now() ELSE a.test_done_at END,
    test_result = CASE WHEN r ? 'test_result' THEN left(r->>'test_result', 300) ELSE a.test_result END
  FROM jsonb_array_elements(p_rows) r
  WHERE a.group_id = v_group AND a.id::text = r->>'id';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;
REVOKE EXECUTE ON FUNCTION relay_gateway_mt4_report(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_gateway_mt4_report(text, jsonb) TO anon, authenticated;
