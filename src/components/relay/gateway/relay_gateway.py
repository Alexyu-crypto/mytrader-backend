"""ROYAL MASTER FOREX - Relay Gateway (Relay Test group).

Logs in to the master and follower MT5 accounts through the MTsocketAPI SDK (no MetaTrader
terminal, no EA), reports "connected" to the platform and copies new master positions to the
followers. The MT4 accounts on the page's "MT4 - 直連" tab run from mt4_direct.py in the same
program. Put this file, mt4_direct.py, start_gateway.bat and gateway_config.json in the SDK folder
bindings\\python (next to example_mt5.py) and run start_gateway.bat.
"""

import functools
import importlib
import inspect
import json
import os
import queue
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse


BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
BROWSER_HEADERS = {"User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9"}
ACTIVE_BROWSER_COOKIE = ""


def browser_headers():
    headers = dict(BROWSER_HEADERS)
    if ACTIVE_BROWSER_COOKIE:
        headers["Cookie"] = ACTIVE_BROWSER_COOKIE
    return headers


def _params(fn):
    try:
        signature = inspect.signature(fn)
        params = set(signature.parameters)
        if any(p.kind is inspect.Parameter.VAR_KEYWORD for p in signature.parameters.values()):
            params.add('__kwargs__')
        return params
    except (TypeError, ValueError):
        return None


def _supports(params, name):
    return bool(params and (name in params or '__kwargs__' in params))


def _origin_of(url):
    try:
        p = urlparse(str(url))
        if p.netloc:
            return f"https://{p.netloc}"
    except Exception:
        pass
    return None


def _suppress_origin(url):
    # FxPro's WAF rejects any wss handshake that carries an Origin header
    # (verified: Origin present -> 403, Origin absent + browser UA -> 101).
    try:
        host = urlparse(str(url)).hostname or ""
        return host == "fxpro.group" or host.endswith(".fxpro.group")
    except Exception:
        return False


def _origin_for_terminal(url):
    if _suppress_origin(url):
        return None
    return _origin_of(url)


def _wrap_ws_connect(module, name):
    fn = getattr(module, name, None)
    if fn is None or not callable(fn) or getattr(fn, "_browser_headers", False):
        return

    @functools.wraps(fn)
    def wrapped(url, *args, **kwargs):
        params = _params(fn)
        suppress_origin = _suppress_origin(url)
        origin = _origin_for_terminal(url)
        if params:
            if suppress_origin:
                kwargs.pop("origin", None)
            elif origin and _supports(params, "origin"):
                kwargs.setdefault("origin", origin)
            for key in ("extra_headers", "additional_headers", "header"):
                if _supports(params, key):
                    kwargs.setdefault(key, browser_headers())
                    break
            if _supports(params, "user_agent_header"):
                kwargs.setdefault("user_agent_header", BROWSER_UA)
        return fn(url, *args, **kwargs)

    wrapped._browser_headers = True
    setattr(module, name, wrapped)


def install_browser_ws_headers():
    """Brokers answer 403 to a bare wss connect.

    Patches the websocket libraries underneath the SDK so every connection
    carries browser User-Agent / Accept-Language headers. Most brokers also
    need the web-terminal Origin; FxPro instead rejects any handshake that
    has an Origin header, so _suppress_origin removes it there and disables
    websocket-client's automatic Origin generation. A browser_cookie in the
    local config is added only to the Gateway's outbound WSS request.
    Must be called before mtsocketapi is imported.
    """
    try:
        import websockets
        _wrap_ws_connect(websockets, "connect")
        for sub in ("legacy.client", "asyncio.client"):
            try:
                _wrap_ws_connect(importlib.import_module(f"websockets.{sub}"), "connect")
            except ImportError:
                pass
    except ImportError:
        pass
    try:
        import websocket
        orig_connect = websocket.WebSocket.connect
        if not getattr(orig_connect, "_browser_headers", False):
            params = _params(orig_connect)

            @functools.wraps(orig_connect)
            def ws_connect(self, url, *args, **kwargs):
                suppress_origin = _suppress_origin(url)
                origin = _origin_for_terminal(url)
                if suppress_origin:
                    kwargs.pop("origin", None)
                    if _supports(params, "suppress_origin"):
                        kwargs["suppress_origin"] = True
                elif origin and _supports(params, "origin") and kwargs.get("origin") is None:
                    kwargs["origin"] = origin
                if _supports(params, "header"):
                    extra = kwargs.get("header")
                    if extra is None or isinstance(extra, dict):
                        lines = [f"{k}: {v}" for k, v in (extra or {}).items()]
                    elif isinstance(extra, str):
                        lines = [extra]
                    else:
                        lines = [str(h) for h in extra]
                    if suppress_origin:
                        lines = [line for line in lines if not line.lower().startswith("origin:")]
                    kwargs["header"] = [f"{k}: {v}" for k, v in browser_headers().items()] + lines
                return orig_connect(self, url, *args, **kwargs)

            ws_connect._browser_headers = True
            websocket.WebSocket.connect = ws_connect
    except ImportError:
        pass


install_browser_ws_headers()

from mtsocketapi import MT5WebClient, MT5WebClientOptions, Side

VERSION = "1.3.4"
DEFAULT_WEB_TERMINAL = "wss://web.metatrader.app/terminal"
HEARTBEAT_SECONDS = 5
RECONNECT_SECONDS = 10
MAX_POSITION_AGE_SECONDS = 120
HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(HERE, "gateway_config.json")


def utc_now():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds") if dt else None


def log(msg):
    print(f"[{datetime.now().strftime('%H:%M:%S.%f')[:-3]}] {msg}", flush=True)


def pick(obj, *names):
    for n in names:
        v = getattr(obj, n, None)
        if v is None and isinstance(obj, dict):
            v = obj.get(n)
        if v is not None:
            return v
    return None


def web_client_options(url, page_url=""):
    """MT5WebClientOptions, with the real web-terminal origin and browser headers."""
    params = _params(MT5WebClientOptions)
    kwargs = {}
    if params:
        origin = _origin_for_terminal(url) or (_origin_of(page_url) if not _suppress_origin(url) else None)
        if origin and _supports(params, "origin"):
            kwargs["origin"] = origin
        for name in ("headers", "extra_headers", "additional_headers"):
            if _supports(params, name):
                kwargs[name] = browser_headers()
                break
        if _supports(params, "user_agent"):
            kwargs["user_agent"] = BROWSER_UA
        elif _supports(params, "user_agent_header"):
            kwargs["user_agent_header"] = BROWSER_UA
    return MT5WebClientOptions(**kwargs)


def login_params(client):
    try:
        return set(inspect.signature(client.login).parameters)
    except (TypeError, ValueError):
        return {"page_url"}


def mt5_entries(cfg):
    return cfg.get("mt5") or cfg.get("accounts") or []


def load_config():
    global ACTIVE_BROWSER_COOKIE
    if not os.path.exists(CONFIG_PATH):
        sys.exit("gateway_config.json not found. Download it from the Relay Test group page.")
    with open(CONFIG_PATH, encoding="utf-8") as f:
        cfg = json.load(f)
    ACTIVE_BROWSER_COOKIE = str(cfg.get("browser_cookie") or "").strip()
    if ACTIVE_BROWSER_COOKIE:
        log("Browser session cookie loaded locally for WSS connections.")
    ready = []
    for a in mt5_entries(cfg):
        if not a.get("password"):
            log(f"MT5 {a['account_name']} skipped: fill in its password in gateway_config.json.")
        elif not (a.get("server") or "").strip():
            log(f"MT5 {a['account_name']} skipped: fill in its server (e.g. FxPro-MT5 Demo) in gateway_config.json.")
        else:
            ready.append(a)
    cfg["mt5_ready"] = ready
    return cfg


class Platform:
    def __init__(self, cfg):
        self.base = cfg["supabase_url"].rstrip("/") + "/rest/v1/rpc/"
        self.anon = cfg["anon_key"]
        self.key = cfg["gateway_key"]

    def rpc(self, name, body):
        req = urllib.request.Request(
            self.base + name,
            data=json.dumps({"p_key": self.key, **body}).encode(),
            headers={"apikey": self.anon, "Authorization": "Bearer " + self.anon, "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=8) as r:
                return json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")
            if "gateway key rejected" in detail:
                raise PermissionError("Gateway key rejected. Download a new gateway_config.json from the page.")
            raise RuntimeError(f"{name}: HTTP {e.code} {detail[:200]}")


class Account:
    def __init__(self, cfg, entry):
        self.name = entry["account_name"]
        self.login = int(entry["login"])
        self.password = entry["password"]
        self.server = (entry.get("server") or "").strip()
        self.url = (entry.get("web_terminal_url") or cfg.get("web_terminal_url") or DEFAULT_WEB_TERMINAL).strip()
        self.page_url = cfg.get("page_url") or ""
        self.client = None
        self.offset = 0
        self.symbols = {}
        self.subscribed = []
        self.last_attempt = 0.0
        self.error = ""
        self.wake = None

    @property
    def connected(self):
        return bool(self.client is not None and self.client.is_connected)

    def connect(self, wake):
        self.wake = wake
        self.last_attempt = time.time()
        try:
            if self.client is not None:
                try:
                    self.client.close()
                except Exception:
                    pass
            self.client = MT5WebClient(self.url, web_client_options(self.url, self.page_url))
            self.client.on_trade_event = lambda _e: self.wake.set()
            self.client.on_disconnected = lambda info: log(f"{self.name} disconnected: {info}")
            self.client.on_warning = lambda text: log(f"{self.name} warning: {text}")
            self.client.connect()
            self.client.login(self.login, self.password, **self.login_extras())
            acc = self.client.account_info()
            self.offset = int(pick(acc, "server_offset") or 0)
            self.symbols = {s.name: s for s in self.client.load_symbols()}
            self.error = ""
            log(f"{self.name} logged in to {self.server or self.url}. Balance {pick(acc, 'balance')} {pick(acc, 'currency')}, {len(self.symbols)} symbols")
            return True
        except Exception as e:
            self.error = str(e)[:200]
            log(f"{self.name} login failed ({self.server or '-'} via {self.url}): {self.error}")
            if "403" in self.error or "forbidden" in self.error.lower():
                hint = "FxPro-style broker: Origin is suppressed. Add a fresh browser_cookie to gateway_config.json if the WSS requires a browser session." if _suppress_origin(self.url) else "Browser Origin / User-Agent headers are already sent."
                log(f"  {hint} If this keeps failing, the broker wants a browser session (cookies); the next step is the browser-session route.")
            elif self.url == DEFAULT_WEB_TERMINAL and self.server and not self.server.startswith("MetaQuotes"):
                log("  Hint: put your broker's MT5 web terminal address (wss://...) in web_terminal_url for this account.")
            return False

    def login_extras(self):
        params = login_params(self.client)
        extras = {}
        if "page_url" in params:
            extras["page_url"] = self.page_url
        if self.server:
            for name in ("server", "server_name", "broker_server"):
                if name in params:
                    extras[name] = self.server
                    break
        return extras

    def ensure_subscribed(self, symbol_name):
        if symbol_name in self.subscribed or symbol_name not in self.symbols:
            return
        self.subscribed = ([symbol_name] + self.subscribed)[:5]
        self.client.subscribe([self.symbols[n] for n in self.subscribed])

    def broker_to_utc(self, value):
        if value is None:
            return None
        if isinstance(value, datetime):
            if value.tzinfo is not None:
                return value.astimezone(timezone.utc)
            return (value - timedelta(seconds=self.offset)).replace(tzinfo=timezone.utc)
        if isinstance(value, (int, float)):
            secs = value / 1000.0 if value > 1e11 else float(value)
            return datetime.fromtimestamp(secs - self.offset, tz=timezone.utc)
        return None


def position_info(p):
    sym = pick(p, "symbol")
    side = pick(p, "side", "type")
    return {
        "id": int(pick(p, "id", "position_id", "position", "ticket")),
        "symbol": getattr(sym, "name", sym) or "",
        "side": "sell" if "SELL" in str(side).upper() else "buy",
        "lots": float(pick(p, "lots", "volume") or 0),
        "sl": pick(p, "sl", "stop_loss"),
        "tp": pick(p, "tp", "take_profit"),
        "time": pick(p, "time", "open_time", "time_create", "opened_at"),
    }


def follower_symbol(member, symbol):
    name = symbol
    strip = member.get("strip_suffix") or ""
    if strip and name.endswith(strip):
        name = name[: -len(strip)]
    mapped = (member.get("symbol_map") or {}).get(symbol) or (member.get("symbol_map") or {}).get(name)
    if mapped:
        return mapped
    return (member.get("add_prefix") or "") + name + (member.get("add_suffix") or "")


def follower_lots(member, master_lots):
    if member.get("mode") == "fixed":
        lots = float(member.get("fixed_lot") or 0.01)
    else:
        lots = master_lots * float(member.get("lot_multiplier") or 1)
    lots = max(float(member.get("min_lot") or 0.01), min(float(member.get("max_lot") or 20), lots))
    return round(lots, 2)


class Gateway:
    def __init__(self, cfg):
        self.platform = Platform(cfg)
        self.cfg = cfg
        self.accounts = {a["account_name"]: Account(cfg, a) for a in cfg["mt5_ready"]}
        self.mt4 = None
        self.members = []
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.logs = queue.Queue()
        self.known = set()
        self.copies = {}
        self.stop = threading.Event()

    def master_member(self):
        with self.lock:
            return next((m for m in self.members if m["role"] == "master"), None)

    def follower_members(self):
        with self.lock:
            return [m for m in self.members if m["role"] == "follower" and m.get("enabled")]

    def heartbeat(self):
        status = {
            "version": VERSION,
            "accounts": {n: {"connected": a.connected, "error": a.error} for n, a in self.accounts.items()},
            "mt4": self.mt4.summary() if self.mt4 else None,
        }
        res = self.platform.rpc("relay_gateway_heartbeat", {"p_status": status})
        with self.lock:
            self.members = res.get("members", [])
        return res

    def heartbeat_loop(self):
        while not self.stop.wait(HEARTBEAT_SECONDS):
            try:
                self.heartbeat()
            except PermissionError as e:
                log(str(e))
                self.stop.set()
                self.wake.set()
            except Exception as e:
                log(f"Heartbeat failed (will retry): {e}")

    def log_loop(self):
        while True:
            row = self.logs.get()
            for attempt in range(3):
                try:
                    self.platform.rpc("relay_gateway_log", row)
                    break
                except Exception as e:
                    log(f"Log write failed ({attempt + 1}/3): {e}")
                    time.sleep(1)

    def queue_log(self, info, follower, master_opened, received, done, lots, ticket, status, reason):
        self.logs.put({
            "p_master_ticket": info["id"], "p_follower": follower, "p_symbol": info["symbol"], "p_side": info["side"],
            "p_master_lots": info["lots"], "p_follower_lots": lots, "p_master_opened_at": iso(master_opened),
            "p_gateway_received_at": iso(received), "p_follower_received_at": iso(done),
            "p_follower_ticket": ticket, "p_status": status, "p_reason": reason,
        })

    def snapshot_master(self, master):
        time.sleep(2)
        self.known = {position_info(p)["id"] for p in master.client.positions}
        log(f"Master has {len(self.known)} open position(s); only new positions will be copied.")

    def copy_position(self, master, info, received):
        opened = master.broker_to_utc(info["time"])
        if opened is None or abs((received - opened).total_seconds()) > 600:
            opened = received
        if (received - opened).total_seconds() > MAX_POSITION_AGE_SECONDS:
            return
        log(f"MASTER OPEN #{info['id']} {info['side'].upper()} {info['lots']} {info['symbol']} (opened {iso(opened)})")
        for m in self.follower_members():
            name = m["account_name"]
            acc = self.accounts.get(name)
            allowed, blocked = m.get("allowed_symbols") or [], m.get("blocked_symbols") or []
            if (allowed and info["symbol"] not in allowed) or info["symbol"] in blocked:
                continue
            lots = follower_lots(m, info["lots"])
            if acc is None or not acc.connected:
                self.queue_log(info, name, opened, received, None, lots, None, "missed", "follower not logged in to the Gateway")
                continue
            sym_name = follower_symbol(m, info["symbol"])
            sym = acc.symbols.get(sym_name)
            if sym is None:
                self.queue_log(info, name, opened, received, None, lots, None, "failed", f"symbol {sym_name} not found on follower")
                continue
            side = info["side"]
            if m.get("reverse"):
                side = "buy" if side == "sell" else "sell"
            sl = info["sl"] if m.get("copy_sl") and not m.get("reverse") and info["sl"] else None
            tp = info["tp"] if m.get("copy_tp") and not m.get("reverse") and info["tp"] else None
            try:
                acc.ensure_subscribed(sym_name)
                r = acc.client.open_market_order(sym, Side.SELL if side == "sell" else Side.BUY, lots, sl, tp, f"RMF {info['id']}")
                done = utc_now()
                if r.ok:
                    ticket = pick(r, "position", "order", "deal")
                    ticket = int(ticket) if ticket else None
                    self.copies.setdefault(info["id"], {})[name] = ticket
                    self.queue_log(info, name, opened, received, done, lots, ticket, "copied", None)
                    log(f"  -> {name} {side.upper()} {lots} {sym_name} #{ticket} in {(done - opened).total_seconds():.2f}s")
                else:
                    reason = f"{r.retcode} {r.retcode_text}"
                    self.queue_log(info, name, opened, received, done, lots, None, "failed", reason)
                    log(f"  -> {name} FAILED: {reason}")
            except Exception as e:
                self.queue_log(info, name, opened, received, utc_now(), lots, None, "failed", str(e)[:250])
                log(f"  -> {name} ERROR: {e}")

    def close_copies(self, master_id):
        for name, ticket in self.copies.pop(master_id, {}).items():
            acc = self.accounts.get(name)
            if not ticket or acc is None or not acc.connected:
                continue
            try:
                r = acc.client.close_position(ticket)
                log(f"MASTER CLOSE #{master_id} -> {name} close #{ticket}: {'ok' if r.ok else r.retcode_text}")
            except Exception as e:
                log(f"MASTER CLOSE #{master_id} -> {name} close #{ticket} ERROR: {e}")

    def start_mt4(self):
        try:
            from mt4_direct import MT4Manager
        except ImportError as e:
            log(f"MT4 direct is off: {e}. Put mt4_direct.py next to relay_gateway.py and use an SDK with MT4WebClient.")
            return
        self.mt4 = MT4Manager(self.platform, CONFIG_PATH, self.cfg.get("license_key") or "", log)
        self.mt4.start()

    def run(self):
        log(f"Relay Gateway {VERSION} starting: MT5 (wss) {len(self.accounts)} account(s) + MT4 (direct) from the page, no terminals")
        try:
            log(f"SDK login options: {inspect.signature(MT5WebClient.login)}")
        except (TypeError, ValueError):
            pass
        res = self.heartbeat()
        log(f"Platform OK: group '{res.get('group')}', engine {res.get('engine')}")
        self.start_mt4()
        master_m = self.master_member()
        if master_m is None or master_m["account_name"] not in self.accounts:
            log("No MT5 master in gateway_config.json: MT5 copying is off, MT4 direct keeps running.")
            threading.Thread(target=self.heartbeat_loop, daemon=True).start()
            self.stop.wait()
            return
        master = self.accounts[master_m["account_name"]]
        for acc in self.accounts.values():
            acc.connect(self.wake)
        if not master.connected:
            log("Master not logged in yet; retrying every 10 seconds.")
        else:
            self.snapshot_master(master)
        self.heartbeat()
        threading.Thread(target=self.heartbeat_loop, daemon=True).start()
        threading.Thread(target=self.log_loop, daemon=True).start()
        log("Gateway running. The page now shows 'Relay 已接入'. Press Ctrl+C to stop.")

        while not self.stop.is_set():
            self.wake.wait(0.05)
            self.wake.clear()
            for acc in self.accounts.values():
                if not acc.connected and time.time() - acc.last_attempt > RECONNECT_SECONDS:
                    if acc.connect(self.wake) and acc is master:
                        self.snapshot_master(master)
            if not master.connected:
                continue
            received = utc_now()
            try:
                current = {i["id"]: i for i in (position_info(p) for p in master.client.positions)}
            except Exception as e:
                log(f"Could not read master positions: {e}")
                continue
            for pid, info in current.items():
                if pid not in self.known:
                    self.known.add(pid)
                    self.copy_position(master, info, received)
            for pid in list(self.known - current.keys()):
                self.known.discard(pid)
                self.close_copies(pid)


if __name__ == "__main__":
    try:
        Gateway(load_config()).run()
    except KeyboardInterrupt:
        log("Stopped.")
    except Exception as e:
        log(f"Gateway stopped: {e}")
        sys.exit(1)
