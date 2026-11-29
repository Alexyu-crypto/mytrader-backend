"""ROYAL MASTER FOREX - MT4 direct accounts for the Relay Gateway.

Logs in to every MT4 account on the page's "MT4 - 直連" list through the MTsocketAPI SDK MT4
client (no MetaTrader terminal, no EA), keeps gateway_config.json's "mt4" list in step with the
page and reports status back. Keep this file next to relay_gateway.py.
"""

import inspect
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from mtsocketapi import MT4WebClient, MT4WebClientOptions, Side

SYNC_SECONDS = 5
RETRY_SECONDS = 10
FAILED_RETRY_SECONDS = 60
TEST_SYMBOLS = ("EURUSD", "GBPUSD", "USDJPY", "XAUUSD")
REPORT_CHUNK = 500


def _pick(obj, *names):
    for n in names:
        v = getattr(obj, n, None)
        if v is None and isinstance(obj, dict):
            v = obj.get(n)
        if v is not None:
            return v
    return None


def _params(fn):
    try:
        return set(inspect.signature(fn).parameters)
    except (TypeError, ValueError):
        return None


def _call_first(obj, names, *args):
    for n in names:
        fn = getattr(obj, n, None)
        if callable(fn):
            return fn(*args)
    raise AttributeError("this SDK version has none of: " + ", ".join(names))


def sdk_methods():
    return [n for n in dir(MT4WebClient) if not n.startswith("_")]


class MT4Session:
    def __init__(self, entry, license_key, log):
        self.id = entry["id"]
        self.broker = entry.get("broker") or ""
        self.server = (entry.get("server") or "").strip()
        self.login = int(entry["login"])
        self.password = entry["password"]
        self.host = (entry.get("host") or "").strip()
        self.port = int(entry.get("port") or 443)
        self.license_key = license_key or None
        self.log = log
        self.client = None
        self.status = "disconnected"
        self.error = ""
        self.last_attempt = 0.0
        self.symbols = {}
        self.subscribed = []
        self.ticks = {}
        self.busy = False
        self.test_seen = None
        self.test_result = None

    @property
    def label(self):
        return f"MT4 {self.server} {self.login}"

    def same_login(self, entry):
        return (self.server, self.login, self.password, self.host, self.port) == (
            (entry.get("server") or "").strip(), int(entry["login"]), entry["password"],
            (entry.get("host") or "").strip(), int(entry.get("port") or 443))

    @property
    def connected(self):
        return bool(self.client is not None and self.client.is_connected)

    def _options(self):
        params = _params(MT4WebClientOptions)
        kw = {}
        if params is None or "license_key" in params:
            kw["license_key"] = self.license_key
        if self.host and params:
            for name in ("host", "server_host", "server_address", "address"):
                if name in params:
                    if "port" in params:
                        kw[name], kw["port"] = self.host, self.port
                    else:
                        kw[name] = f"{self.host}:{self.port}"
                    break
        return MT4WebClientOptions(**kw)

    def _on_tick(self, t):
        sym = _pick(t, "symbol")
        name = getattr(sym, "name", sym)
        if name:
            self.ticks[name] = (_pick(t, "bid"), _pick(t, "ask"), time.time())

    def connect(self):
        self.last_attempt = time.time()
        self.close()
        client = None
        try:
            client = MT4WebClient(self.server, self._options())
            client.on_tick = self._on_tick
            client.on_disconnected = lambda info: self.log(f"{self.label} disconnected: {info}")
            client.on_warning = lambda text: self.log(f"{self.label} warning: {text}")
            client.connect()
            client.login(self.login, self.password)
            acc = client.account_info()
            self.symbols = {s.name: s for s in client.load_symbols()}
            self.client = client
            self.subscribed = []
            self.status = "connected"
            self.error = ""
            self.log(f"{self.label} logged in. Balance {_pick(acc, 'balance')} {_pick(acc, 'currency')}, {len(self.symbols)} symbols")
        except Exception as e:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass
            self.status = "login_failed"
            self.error = str(e)[:200]
            self.log(f"{self.label} login failed: {self.error}")
            self.log("  Check the server name matches MT4 exactly and that it is listed in the MT4 web terminal (metatraderweb.app/trade).")

    def close(self):
        if self.client is not None:
            try:
                self.client.close()
            except Exception:
                pass
        self.client = None
        if self.status == "connected":
            self.status = "disconnected"

    def report_status(self):
        if self.status == "connected" and not self.connected:
            self.status = "disconnected"
        return self.status

    def positions(self):
        return list(self.client.positions)

    def positions_count(self):
        try:
            return len(self.positions()) if self.connected else 0
        except Exception:
            return 0

    def find_symbol(self, name):
        if name in self.symbols:
            return self.symbols[name]
        for n, s in self.symbols.items():
            if n.upper().startswith(name.upper()):
                return s
        raise KeyError(f"symbol {name} not found on {self.label}")

    def _subscribe(self, sym):
        if sym.name in self.subscribed:
            return
        self.subscribed = ([sym.name] + self.subscribed)[:5]
        self.client.subscribe([self.symbols[n] for n in self.subscribed])

    def quote(self, symbol, wait=2.0):
        sym = self.find_symbol(symbol)
        self._subscribe(sym)
        end = time.time() + wait
        while time.time() < end:
            if sym.name in self.ticks:
                bid, ask, _ = self.ticks[sym.name]
                return {"symbol": sym.name, "bid": bid, "ask": ask}
            time.sleep(0.05)
        raise TimeoutError(f"no price for {sym.name} yet")

    def market_order(self, symbol, side, lots, sl=None, tp=None, comment=""):
        sym = self.find_symbol(symbol)
        self._subscribe(sym)
        return self.client.open_market_order(sym, Side.SELL if side == "sell" else Side.BUY, lots, sl, tp, comment)

    def pending_order(self, symbol, kind, lots, price, sl=None, tp=None, comment=""):
        sym = self.find_symbol(symbol)
        side = Side.SELL if kind.startswith("sell") else Side.BUY
        names = ("open_limit_order", "place_limit_order") if kind.endswith("limit") else ("open_stop_order", "place_stop_order")
        return _call_first(self.client, names, sym, side, lots, price, sl, tp, comment)

    def close_position(self, ticket):
        return self.client.close_position(ticket)

    def modify(self, ticket, sl, tp):
        return _call_first(self.client, ("modify_position", "modify_order", "change_position"), ticket, sl, tp)

    def test_order(self):
        sym = None
        for name in TEST_SYMBOLS:
            try:
                sym = self.find_symbol(name)
                break
            except KeyError:
                continue
        if sym is None:
            return "FAILED: no EURUSD / GBPUSD / USDJPY / XAUUSD symbol"
        start = time.time()
        r = self.market_order(sym.name, "buy", 0.01, None, None, "RMF test")
        if not r.ok:
            return f"FAILED: {r.retcode} {r.retcode_text}"
        ms = int((time.time() - start) * 1000)
        ticket = _pick(r, "position", "order", "ticket", "deal")
        if not ticket:
            return f"OK BUY 0.01 {sym.name} @ {_pick(r, 'price')} in {ms}ms (no ticket returned, close it by hand)"
        time.sleep(1)
        c = self.close_position(int(ticket))
        closed = "closed" if c.ok else f"close failed {c.retcode_text}"
        return f"OK BUY 0.01 {sym.name} #{ticket} @ {_pick(r, 'price')} in {ms}ms, {closed}"


class MT4Manager:
    def __init__(self, platform, config_path, license_key, log):
        self.platform = platform
        self.config_path = config_path
        self.license_key = license_key
        self.log = log
        self.sessions = {}
        self.pool = ThreadPoolExecutor(max_workers=16)
        self.stop = threading.Event()

    def summary(self):
        sessions = list(self.sessions.values())
        return {"accounts": len(sessions), "connected": sum(1 for s in sessions if s.connected)}

    def start(self):
        self.log(f"MT4 direct ready. SDK MT4 methods: {', '.join(sdk_methods())}")
        threading.Thread(target=self.loop, daemon=True).start()

    def loop(self):
        while not self.stop.is_set():
            try:
                self.sync()
            except PermissionError as e:
                self.log(f"MT4: {e}")
                return
            except Exception as e:
                self.log(f"MT4 sync failed (will retry): {e}")
            self.stop.wait(SYNC_SECONDS)

    def _run(self, session, fn):
        session.busy = True

        def work():
            try:
                fn()
            except Exception as e:
                session.log(f"{session.label} error: {e}")
            finally:
                session.busy = False

        self.pool.submit(work)

    def _run_test(self, session):
        def work():
            try:
                session.test_result = session.test_order()
            except Exception as e:
                session.test_result = f"FAILED: {str(e)[:200]}"
            session.log(f"{session.label} test order: {session.test_result}")

        self._run(session, work)

    def sync(self):
        entries = self.platform.rpc("relay_gateway_mt4_list", {}) or []
        self.write_config(entries)
        seen = set()
        reports = []
        for e in entries:
            s = self.sessions.get(e["id"])
            if s is not None and not s.busy and not s.same_login(e):
                s.close()
                s = None
            if s is None:
                s = MT4Session(e, self.license_key, self.log)
                self.sessions[e["id"]] = s
            seen.add(e["id"])
            s.broker = e.get("broker") or ""

            requested, done = e.get("test_requested_at"), e.get("test_done_at")
            wants_test = requested and requested != s.test_seen and (not done or done < requested)

            if not s.busy:
                if e.get("desired_state") == "connected":
                    if not s.connected:
                        wait = FAILED_RETRY_SECONDS if s.status == "login_failed" else RETRY_SECONDS
                        if time.time() - s.last_attempt > wait:
                            self._run(s, s.connect)
                    elif wants_test:
                        s.test_seen = requested
                        self._run_test(s)
                elif s.client is not None:
                    s.close()
                    s.status = "disconnected"
                    self.log(f"{s.label} disconnected (全部斷線)")

            if wants_test and s.test_seen != requested and not s.connected and not s.busy:
                s.test_seen = requested
                s.test_result = "FAILED: account not connected"

            row = {"id": s.id, "status": s.report_status(), "positions": s.positions_count(),
                   "error": s.error if s.status == "login_failed" else ""}
            if s.test_result is not None and not s.busy:
                row["test_result"] = s.test_result
                s.test_result = None
            reports.append(row)

        for sid in list(self.sessions):
            if sid not in seen:
                self.sessions.pop(sid).close()

        for i in range(0, len(reports), REPORT_CHUNK):
            self.platform.rpc("relay_gateway_mt4_report", {"p_rows": reports[i:i + REPORT_CHUNK]})

    def write_config(self, entries):
        wanted = [{"broker": e.get("broker") or "", "server": e["server"], "login": str(e["login"]),
                   "password": e["password"], "host": e.get("host") or "", "port": int(e.get("port") or 443)}
                  for e in entries]
        try:
            with open(self.config_path, encoding="utf-8") as f:
                cfg = json.load(f)
        except (OSError, ValueError) as e:
            self.log(f"MT4: could not read gateway_config.json: {e}")
            return
        if cfg.get("mt4") == wanted and "accounts" not in cfg:
            return
        if "accounts" in cfg:
            cfg["mt5"] = cfg.pop("accounts")
        cfg["mt4"] = wanted
        tmp = self.config_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2, ensure_ascii=False)
        os.replace(tmp, self.config_path)
        self.log(f"gateway_config.json updated: {len(wanted)} MT4 account(s)")
