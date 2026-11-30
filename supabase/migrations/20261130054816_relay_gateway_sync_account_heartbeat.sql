/*
# Sync Relay Gateway account heartbeats

1. Purpose
- Keep the account list's Online / Offline indicator consistent with the Windows Relay Gateway.
- The Gateway already reports each MT5 account's `connected` state in `relay_groups.gateway_status`.
- This change also refreshes `accounts.last_seen` for Relay group members that the Gateway reports as connected.

2. Modified functions
- `relay_gateway_heartbeat(text, jsonb)`
  - Continues recording the Gateway heartbeat on `relay_groups`.
  - Updates `accounts.last_seen` only for accounts that are members of the matching Relay group and are reported as connected.
  - Does not erase older `last_seen` values when an account is disconnected, preserving the last known heartbeat for troubleshooting.

3. Data and security
- No tables, columns, policies, grants, keys, passwords, or account records are created or deleted.
- The update is restricted by the already-validated Gateway key and the matching `relay_group_members` rows.
- The function remains `SECURITY DEFINER` with the existing fixed `search_path` and existing anon/authenticated execution grants required by the Gateway RPC call.

4. Important notes
- The frontend already refreshes account data every 5 seconds and already uses `last_seen` for EA account status, so no frontend change is required.
- A connected Relay account will appear Online after the next Gateway heartbeat; disconnected accounts will naturally become Offline after the existing timeout.
*/

CREATE OR REPLACE FUNCTION relay_gateway_heartbeat(p_key text, p_status jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_group relay_groups%ROWTYPE; v_members jsonb;
BEGIN
  SELECT * INTO v_group FROM relay_groups
  WHERE gateway_key_hash IS NOT NULL AND gateway_key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex');
  IF NOT FOUND THEN RAISE EXCEPTION 'gateway key rejected' USING ERRCODE = '42501'; END IF;
  IF pg_column_size(p_status) > 4000 THEN p_status := '{}'::jsonb; END IF;

  UPDATE relay_groups SET gateway_seen_at = now(), gateway_status = coalesce(p_status, '{}'::jsonb) WHERE id = v_group.id;

  UPDATE accounts a
  SET last_seen = now()
  FROM relay_group_members m
  WHERE m.group_id = v_group.id
    AND m.account_name = a.account_name
    AND p_status->'accounts'->m.account_name->>'connected' = 'true';

  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'slot', m.slot, 'role', m.role, 'account_name', m.account_name, 'broker', m.broker,
      'enabled', m.enabled, 'mode', m.mode, 'lot_multiplier', m.lot_multiplier, 'fixed_lot', m.fixed_lot,
      'min_lot', m.min_lot, 'max_lot', m.max_lot, 'reverse', m.reverse, 'copy_sl', m.copy_sl, 'copy_tp', m.copy_tp,
      'allowed_symbols', m.allowed_symbols, 'blocked_symbols', m.blocked_symbols, 'symbol_map', m.symbol_map,
      'strip_suffix', m.strip_suffix, 'add_prefix', m.add_prefix, 'add_suffix', m.add_suffix,
      'broker_server', a.broker_server) ORDER BY m.slot), '[]'::jsonb)
  INTO v_members
  FROM relay_group_members m LEFT JOIN accounts a ON a.account_name = m.account_name
  WHERE m.group_id = v_group.id AND m.account_name IS NOT NULL;

  RETURN jsonb_build_object('group_id', v_group.id, 'group', v_group.name, 'engine', v_group.engine,
                            'server_time', now(), 'members', v_members);
END $$;

REVOKE EXECUTE ON FUNCTION relay_gateway_heartbeat(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_gateway_heartbeat(text, jsonb) TO anon, authenticated;