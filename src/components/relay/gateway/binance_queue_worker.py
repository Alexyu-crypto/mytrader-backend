"""ROYAL MASTER FOREX - Binance Queue Worker (for your VM).

Runs on the VM whose IP is whitelisted in Binance. Polls the trade_queue table,
executes each pending row against Binance USDT-M Futures, and writes the result
back so the website button stops showing "等待 VM 執行中...".

Setup
1. In Binance Futures, add THIS VM's public IP to the API key's IP whitelist.
2. Fill in SUPABASE_URL, SUPABASE_ANON_KEY and SERVICE_ROLE_KEY below (copy them
   from the project's .env: VITE_SUPABASE_URL is SUPABASE_URL; the service role
   key is in the Supabase dashboard -> Settings -> API).
3. Set BINANCE_API_KEY / BINANCE_API_SECRET (or leave them and export them as
   environment variables instead - the script checks os.environ first).
4. Run:  python binance_queue_worker.py          (or start_worker.bat on Windows)

Safety: READ-ONLY. The worker only reads balances (get-balance test rows) and
marks unknown/test rows as done. It NEVER places orders, even if a queue row
asks for one - real trading requires your explicit confirmation and is not
implemented here.
"""

import hashlib
import hmac
import json
import os
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

# ---------------------------------------------------------------------------
# Config - fill these in
# ---------------------------------------------------------------------------
SUPABASE_URL = "https://tsmjlfyygxcnghfcinzv.supabase.co"
SUPABASE_ANON_KEY = ""      # from .env VITE_SUPABASE_ANON_KEY
SERVICE_ROLE_KEY = ""       # from Supabase dashboard -> Settings -> API (service_role)

BINANCE_API_KEY = ""        # or export BINANCE_API_KEY as an environment variable
BINANCE_API_SECRET = ""     # or export BINANCE_API_SECRET as an environment variable

BINANCE_FAPI = "https://fapi.binance.com"
POLL_SECONDS = 5
READONLY_ACTIONS = ("get-balance", "TEST")

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def log(msg):
    print(f"[{datetime.now().strftime('%H:%M:%S.%f')[:-3]}] {msg}", flush=True)


def env_or(value, name):
    return value or os.environ.get(name) or ""


def http_json(url, payload=None, headers=None, method=None, timeout=15):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method or ("POST" if data else "GET"))
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"null")


def supabase_headers():
    return {
        "apikey": SUPABASE_ANON_KEY,
        "Authorization": "Bearer " + SERVICE_ROLE_KEY,
        "Content-Type": "application/json",
        "Prefer": "return=representation",
    }


def rest_select(path, query=""):
    url = f"{SUPABASE_URL}/rest/v1/{path}{query}"
    return http_json(url, headers=supabase_headers())


def rest_patch(path, query, body):
    url = f"{SUPABASE_URL}/rest/v1/{path}{query}"
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers=supabase_headers(), method="PATCH")
    with urllib.request.urlopen(req, timeout=15) as r:
        r.read()
    return True


def hmac_hex(secret, message):
    return hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest()


def signed_get(path, params):
    key = env_or(BINANCE_API_KEY, "BINANCE_API_KEY")
    secret = env_or(BINANCE_API_SECRET, "BINANCE_API_SECRET")
    if not key or not secret:
        raise RuntimeError("BINANCE_API_KEY / BINANCE_API_SECRET not set. Fill them in the script or as environment variables.")
    query = dict(params)
    query["timestamp"] = str(int(time.time() * 1000))
    query["recvWindow"] = "5000"
    qs = urllib.parse.urlencode(query)
    query["signature"] = hmac_hex(secret, qs)
    url = f"{BINANCE_FAPI}{path}?{urllib.parse.urlencode(query)}"
    req = urllib.request.Request(url, headers={"X-MBX-APIKEY": key})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return True, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return False, json.loads(e.read().decode(errors="replace") or "null")


def is_whitelist_error(body):
    body = body if isinstance(body, dict) else {}
    if body.get("code") in (-2011, -2015):
        return True
    msg = str(body.get("msg", "")).lower()
    return "whitelist" in msg or "ip" in msg


# ---------------------------------------------------------------------------
# Row execution - READ ONLY
# ---------------------------------------------------------------------------

def claim_row(row_id):
    """Atomically claim a pending row so two workers never take the same one."""
    url = f"{SUPABASE_URL}/rest/v1/trade_queue"
    qs = "?id=eq." + row_id + "&status=eq.pending"
    body = {"status": "done", "result": {"worker": "claimed", "at": datetime.now(timezone.utc).isoformat()}}
    req = urllib.request.Request(url + qs, data=json.dumps(body).encode(), headers=supabase_headers(), method="PATCH")
    with urllib.request.urlopen(req, timeout=15) as r:
        rows = json.loads(r.read() or b"[]")
    return bool(rows)


def execute(row):
    """Process one queue row. Returns (done, result_dict).

    Read-only by design: side TEST / get-balance reads the futures balance.
    Any row that asks for an order (BUY/SELL) is NOT executed - it is marked
    failed with a clear note, because real trading is disabled until the owner
    explicitly confirms otherwise.
    """
    side = str(row.get("side") or "").upper()
    if side not in READONLY_ACTIONS:
        return False, {
            "error": "orders_disabled",
            "note": "Real order execution is disabled. No order was placed. 真實落單已停用，並無落單。",
        }

    ok, body = signed_get("/fapi/v2/balance", {})
    if not ok:
        if is_whitelist_error(body):
            return False, {"error": "ip_whitelist", "note": "VM IP 未加入 Binance 白名單 / VM IP is not whitelisted in Binance", "binance": body}
        return False, {"error": "binance_rejected", "binance": body}

    balances = [
        {"asset": b.get("asset"), "balance": b.get("balance"), "available": b.get("availableBalance"), "unrealized_pnl": b.get("crossUnPnl")}
        for b in (body if isinstance(body, list) else [])
        if isinstance(b, dict) and (b.get("balance") not in (0, "0") or b.get("availableBalance") not in (0, "0"))
    ]
    return True, {"ok": True, "source": "vm_worker", "balances": balances}


# ---------------------------------------------------------------------------
# Main loop
# ---------------------------------------------------------------------------

def main():
    if not SUPABASE_ANON_KEY or not SERVICE_ROLE_KEY:
        raise SystemExit("Fill in SUPABASE_ANON_KEY and SERVICE_ROLE_KEY at the top of the script first.")
    log("Binance Queue Worker started (read-only). Polling trade_queue every %ds..." % POLL_SECONDS)
    while True:
        try:
            rows = rest_select("trade_queue", "?status=eq.pending&order=created_at.asc&limit=5")
            for row in rows if isinstance(rows, list) else []:
                row_id = str(row.get("id"))
                if not claim_row(row_id):
                    continue
                log(f"Executing {row_id} side={row.get('side')} symbol={row.get('symbol')}")
                try:
                    done, result = execute(row)
                except Exception as e:
                    done, result = False, {"error": "worker_exception", "detail": str(e)[:300]}
                rest_patch("trade_queue", f"?id=eq.{row_id}", {"status": "done" if done else "failed", "result": result})
                log(f"{row_id} -> {'done' if done else 'failed'}")
        except Exception as e:
            log(f"poll error: {e}")
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
