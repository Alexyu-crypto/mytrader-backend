import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Globe2, Loader2, Pencil, Radar, Wifi } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { timeAgo } from '@/lib/format';

const BROKERS = [
  '4XC', 'ACCUINDEX', 'ActivTrades', 'ACY SECURITIES', 'ADROFX', 'ADSS', 'AETOS', 'AFTERPRIME', 'AIMS', 'AIPRIME', 'ALB PRIME',
  'ALPARI', 'AMANA', 'APX PRIME', 'ATFXG', 'ATG', 'ATHENS', 'AXI', 'BITGET', 'BLAZE MARKETS', 'BRILLANTCAPITAL', 'CAMARKETS',
  'CAPITALXTEND', 'CBCX', 'CFH', 'CFI', 'CIDT', 'COINEXX', 'DAMAN', 'DBG MARKETS', 'DCFX', 'DecodeFX', 'DERIV', 'DOLPHIN',
  'DUKASCOPY', 'DUPOIN', 'EIGHTCAP', 'EMPERIO', 'ERRANTE', 'EXCLUSIVE MARKETS', 'EXNESS', 'FBS', 'FINALTO', 'FOCUS MARKETS',
  'FOREX.COM', 'FUSION MARKETS', 'FXCC', 'FXCL', 'FXCM', 'FXPIG', 'FxPro', 'FXVIEW', 'GBE', 'GLOBAL PRIME', 'Grand Capital', 'GTC',
  'IC MARKETS', 'IG', 'Infinox', 'INFINQX', 'INTERSTELLAR', 'JDR', 'JUNO', 'JUSTMARKETS', 'KAMA', 'KEY TO MARKETS', 'KVB',
  'LIBERTEX', 'LITE FINANCE', 'LMAX', 'MagicCompass', 'MARKETSVOX', 'MH MARKETS', 'MILLANCE', 'NAG', 'NCM', 'NOOR', 'NordFX',
  'ONEXAR', 'OQTIMA', 'ORBEX', 'OX SECURITIES', 'PEPPERSTONE', 'PLUS500', 'PRIMEXBT', 'PROSPERITY BULLION', 'RANNFOREX',
  'RICH SMART', 'ROBOFOREX', 'ROCK WEST', 'SCOPEMARKETS', 'SIGMA', 'SINO SOUND', 'SOUTHWEST', 'SPREADEX', 'STRATHOS',
  'SWITCH MARKETS', 'TAUREX', 'TENTRADE', 'TICKMILL', 'TITANFX', 'TOMO TRADER', 'TOPFX', 'TPFX', 'TRADE NATION', 'TRADE.COM',
  'TRADERSWAY', 'TRIO MARKETS', 'TRUSTCAPITAL', 'TVM Global', 'UPWAY', 'VALUTRADES', 'VATEE', 'WCG', 'WE TRADE', 'XBTFX',
  'XTREND SPEED', 'ZENFINEX', 'ZFX', 'TMGM', 'WINDSOR', 'XM GLOBAL', 'FXTM', 'EBC', 'EASYMARKETS', 'NEEX', 'OANDA', 'ONE ROYAL',
  'HANTEC MARKETS', 'CWG MARKETS', 'MARKETS4YOU', 'INGOT', 'MYFX MARKETS', 'TRADERS TRUST', 'FXPRIMUS', 'YADIX', 'GODO', 'HF MARKETS',
];

const BATCH = 10;
const PARALLEL = 3;
const WS_TIMEOUT_MS = 6000;

interface TerminalServer {
  server: string;
  type: string;
  groups: string[];
}

interface BrokerRow {
  name: string;
  domain: string;
  status: 'ok' | 'server-list' | '403' | 'no';
  found_url: string;
  wss_url: string;
  terminal_company: string | null;
  terminal_servers: (TerminalServer | string)[] | null;
  test_ok: boolean | null;
  test_note: string;
  tested_at: string | null;
  checked_at: string;
}

interface ScanResult {
  domain: string;
  found_url: string;
  wss_url: string;
  status?: 'ok' | 'server-list' | '403' | 'no';
  terminal_company?: string;
  terminal_servers?: TerminalServer[];
}

function domainOf(name: string) {
  return name.toLowerCase().replace(/\.com$/, '').replace(/[^a-z0-9]/g, '');
}

// Rows saved by the previous scan version hold plain server-name strings; the
// current one holds {server, type, groups}. Normalise both so rendering never
// crashes on old data.
function serverList(raw: (TerminalServer | string)[] | null): TerminalServer[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((s) =>
      typeof s === 'string'
        ? ({ server: s, type: '', groups: [] } as TerminalServer)
        : ({ server: s.server, type: s.type ?? '', groups: s.groups ?? [] } as TerminalServer),
    )
    .filter((s) => !!s.server);
}

function downloadJson(name: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function testSocket(url: string): Promise<{ ok: boolean; note: string }> {
  return new Promise((resolve) => {
    const started = performance.now();
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      return resolve({ ok: false, note: 'Invalid address 地址唔啱' });
    }
    const timer = window.setTimeout(() => {
      ws.close();
      resolve({ ok: false, note: 'No answer in 6s 6 秒冇回應' });
    }, WS_TIMEOUT_MS);
    ws.onopen = () => {
      window.clearTimeout(timer);
      const ms = Math.round(performance.now() - started);
      ws.close();
      resolve({ ok: true, note: `Connected in ${ms}ms 連到` });
    };
    ws.onerror = () => {
      window.clearTimeout(timer);
      resolve({ ok: false, note: 'Connection refused 被拒絕' });
    };
  });
}

export function BrokerWssFinder() {
  const [rows, setRows] = useState<Map<string, BrokerRow>>(new Map());
  const [loadError, setLoadError] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [done, setDone] = useState(0);
  const [scanError, setScanError] = useState('');
  const [testing, setTesting] = useState<Set<string>>(new Set());
  const [onlyOk, setOnlyOk] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('relay_broker_wss')
      .select('name, domain, status, found_url, wss_url, terminal_company, terminal_servers, test_ok, test_note, tested_at, checked_at');
    if (error) return setLoadError(true);
    setLoadError(false);
    setRows(new Map((data as BrokerRow[]).map((r) => [r.name, r])));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const scanBatch = async (names: string[]) => {
    const { data, error } = await supabase.functions.invoke('broker-wss-finder', { body: { domains: names.map(domainOf) } });
    const results: ScanResult[] | null = !error && Array.isArray(data?.results) ? data.results : null;
    if (!results) throw new Error('scan');
    const now = new Date().toISOString();
    const saved = names.map((name, i) => {
      const r = results[i];
      return {
        name,
        domain: domainOf(name),
        status: (r?.status ?? (r?.wss_url ? 'ok' : 'no')) as BrokerRow['status'],
        found_url: r?.found_url ?? '',
        wss_url: r?.wss_url ?? '',
        terminal_company: r?.terminal_company || null,
        terminal_servers: r?.terminal_servers?.length ? r.terminal_servers : null,
        checked_at: now,
      };
    });
    const { error: saveErr } = await supabase.from('relay_broker_wss').upsert(saved, { onConflict: 'name' });
    if (saveErr) throw new Error('save');
    setRows((prev) => {
      const next = new Map(prev);
      for (const s of saved) next.set(s.name, { test_ok: null, test_note: '', tested_at: null, ...prev.get(s.name), ...s });
      return next;
    });
    setDone((d) => d + names.length);
  };

  const scanAll = async () => {
    setScanning(true);
    setScanError('');
    setDone(0);
    const batches: string[][] = [];
    for (let i = 0; i < BROKERS.length; i += BATCH) batches.push(BROKERS.slice(i, i + BATCH));
    let failed = 0;
    let next = 0;
    const worker = async () => {
      while (next < batches.length) {
        const batch = batches[next++];
        try {
          await scanBatch(batch);
        } catch {
          failed += batch.length;
          setDone((d) => d + batch.length);
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    setScanning(false);
    if (failed) setScanError(`${failed} brokers could not be checked. Press the button again. ${failed} 間券商未查到，請再撳一次。`);
  };

  const test = async (row: BrokerRow) => {
    setTesting((s) => new Set(s).add(row.name));
    const result = await testSocket(row.wss_url);
    const tested_at = new Date().toISOString();
    await supabase.from('relay_broker_wss').update({ test_ok: result.ok, test_note: result.note, tested_at }).eq('name', row.name);
    setRows((prev) => new Map(prev).set(row.name, { ...row, test_ok: result.ok, test_note: result.note, tested_at }));
    setTesting((s) => {
      const n = new Set(s);
      n.delete(row.name);
      return n;
    });
  };

  const saveEdit = async (name: string) => {
    const wss_url = editValue.trim().replace(/^http/, 'ws').replace(/\/$/, '');
    setEditing(null);
    if (!/^wss:\/\//.test(wss_url)) {
      if (wss_url !== '') return;
    }
    const now = new Date().toISOString();
    const patch = { status: (wss_url ? 'ok' : 'no') as BrokerRow['status'], wss_url, checked_at: now, test_ok: null, test_note: '', tested_at: null };
    const { error } = await supabase.from('relay_broker_wss').upsert({ name, domain: domainOf(name), found_url: wss_url, ...patch }, { onConflict: 'name' });
    if (error) return setLoadError(true);
    setRows((prev) => new Map(prev).set(name, { ...prev.get(name), name, domain: domainOf(name), found_url: wss_url, ...patch } as BrokerRow));
  };

  const found = useMemo(() => BROKERS.map((n) => rows.get(n)).filter((r): r is BrokerRow => r?.status === 'ok' || r?.status === 'server-list' || r?.status === '403'), [rows]);
  const okFull = rows.size ? BROKERS.filter((n) => rows.get(n)?.status === 'ok').length : 0;
  const okList = BROKERS.filter((n) => rows.get(n)?.status === 'server-list').length;
  const blocked = BROKERS.filter((n) => rows.get(n)?.status === '403').length;
  const checked = BROKERS.filter((n) => rows.has(n)).length;
  const visible = BROKERS.filter((n) => !onlyOk || ['ok', 'server-list', '403'].includes(rows.get(n)?.status ?? ''));

  const exportConfig = () =>
    downloadJson('gateway_config.json', { brokers: found.map((r) => ({ name: r.name, web_terminal_url: r.wss_url })) });

  return (
    <div className="rounded-lg border border-sky-500/30 bg-sky-500/[0.04] p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30">
          <Radar className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-white">Broker WSS Finder</p>
          <p className="text-xs text-slate-400">
            {BROKERS.length} brokers built in · 內置 {BROKERS.length} 間券商 · OK {okFull} + Server List {okList} + 403 {blocked} / {checked} checked 已查
          </p>
        </div>
        <button
          onClick={scanAll}
          disabled={scanning}
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-black transition-colors hover:bg-sky-400 disabled:opacity-60"
        >
          {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Globe2 className="h-4 w-4" />} 自動搵晒所有券商 WSS
        </button>
      </div>

      {scanning && (
        <div className="mt-3">
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
            <div className="h-full rounded-full bg-sky-400 transition-all duration-500" style={{ width: `${(done / BROKERS.length) * 100}%` }} />
          </div>
          <p className="mt-1 text-xs text-slate-400">Checking 查緊 {done}/{BROKERS.length}...</p>
        </div>
      )}
      {scanError && <p className="mt-2 text-sm text-amber-300">{scanError}</p>}
      {loadError && <p className="mt-2 text-sm text-red-400">Could not load saved results. 未能載入已存結果。</p>}

      {checked > 0 && (
        <>
          <label className="mt-4 flex w-fit cursor-pointer items-center gap-2 text-xs text-slate-300">
            <input type="checkbox" checked={onlyOk} onChange={(e) => setOnlyOk(e.target.checked)} className="accent-sky-500" />
            Only show OK 只顯示搵到嘅
          </label>
          <div className="mt-2 max-h-[420px] overflow-auto rounded-lg border border-slate-700">
            <table className="w-full min-w-[680px] text-sm">
              <thead className="sticky top-0 bg-slate-900 text-xs uppercase tracking-wide text-slate-400">
                <tr>
                  <th className="px-3 py-2 text-start font-medium">券商</th>
                  <th className="px-3 py-2 text-start font-medium">狀態</th>
                  <th className="px-3 py-2 text-start font-medium">WSS URL</th>
                  <th className="px-3 py-2 text-start font-medium">測試登入</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {visible.map((name) => {
                  const r = rows.get(name);
                  return (
                    <tr key={name} className="transition-colors hover:bg-slate-800/40">
                      <td className="px-3 py-2 text-slate-200">
                        {name}
                        <span className="block text-[11px] text-slate-500">{domainOf(name)}.com</span>
                        {r?.terminal_company && (
                          <span className="mt-0.5 block text-[11px] text-sky-300/80" title="Read from the broker's official web terminal page 從券商官方 Terminal 頁面讀到">
                            {r.terminal_company}
                          </span>
                        )}
                        {r?.terminal_servers && serverList(r.terminal_servers).length > 0 && (
                          <span className="mt-0.5 block max-w-[240px] text-[11px] text-slate-400">
                            Server: {serverList(r.terminal_servers).map((s) => s.server).join(', ')}
                            {serverList(r.terminal_servers).some((s) => s.groups.length > 0) && (
                              <span className="text-slate-500"> · groups 已讀</span>
                            )}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {!r ? (
                          <span className="text-xs text-slate-500">-</span>
                        ) : r.status === 'ok' ? (
                          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-xs font-semibold text-emerald-300" title="Found the real MetaQuotes terminal 搵到真 Terminal">OK</span>
                        ) : r.status === 'server-list' ? (
                          <span className="rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-xs font-semibold text-sky-300" title="Found the broker's server list on the shell page 外殼頁搵到 Server 清單">OK-SERVER-LIST</span>
                        ) : r.status === '403' ? (
                          <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-semibold text-amber-300" title="Real web trader host that blocks robots — needs browser verification 真 webtrader 網域但擋機械人，需 Browser 驗證">403 - 需 Browser</span>
                        ) : (
                          <span className="rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-xs font-semibold text-slate-400">NO</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {editing === name ? (
                          <span className="flex items-center gap-1">
                            <input
                              value={editValue}
                              autoFocus
                              onChange={(e) => setEditValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') saveEdit(name);
                                if (e.key === 'Escape') setEditing(null);
                              }}
                              placeholder="wss://.../terminal"
                              className="w-56 rounded border border-sky-500/50 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100 outline-none"
                            />
                            <button onClick={() => saveEdit(name)} className="rounded bg-sky-500 px-2 py-1 text-xs font-medium text-black">Save 儲存</button>
                          </span>
                        ) : (
                          <span className="flex items-center gap-1 font-mono text-xs text-slate-300">
                            {r?.wss_url || '-'}
                            {r && (
                              <button
                                onClick={() => {
                                  setEditing(name);
                                  setEditValue(r.wss_url || `wss://${domainOf(name)}.com/terminal`);
                                }}
                                title="Fix the address yourself 俾你自己改返正確地址"
                                className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-700 hover:text-white"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                            )}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {(r?.status === 'ok' || r?.status === 'server-list' || r?.status === '403') && (
                          <>
                            <button
                              onClick={() => test(r)}
                              disabled={testing.has(name)}
                              title="Checks that the Gateway can open this address. 測試 Gateway 連唔連到呢個地址。"
                              className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs font-medium text-sky-300 transition-colors hover:bg-sky-500/20 disabled:opacity-50"
                            >
                              {testing.has(name) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wifi className="h-3.5 w-3.5" />} 測試登入
                            </button>
                            {r.tested_at && (
                              <span className={`block pt-1 text-[11px] ${r.test_ok ? 'text-emerald-300' : 'text-red-400'}`}>
                                {r.test_note} · {timeAgo(r.tested_at)}
                              </span>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Note 注意: some brokers (e.g. FxPro) only accept connections that come from their own web terminal page, so 測試登入 here can show 被拒絕 even when the address is correct. The real test is running the Gateway, which connects with browser headers. 部分券商只接受自己網頁 Terminal 嘅連線，所以呢度被拒絕唔代表地址錯；真正測試要用 Gateway 行一次。
          </p>
        </>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          onClick={exportConfig}
          disabled={found.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-2 text-sm font-medium text-sky-200 transition-colors hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Download className="h-4 w-4" /> 匯出 gateway_config.json
        </button>
        <span className="text-xs text-slate-500">
          {found.length ? `${found.length} brokers with OK go into the file. 會匯出 ${found.length} 間 OK 嘅券商。` : 'Run the finder first. 請先搵 WSS。'}
        </span>
      </div>
    </div>
  );
}
