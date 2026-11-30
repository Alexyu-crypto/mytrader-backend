import { useCallback, useEffect, useState } from 'react';
import { useConfirm } from '@/hooks/useConfirm';
import { Download, Loader2, Pencil, Plus, Wifi } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { timeAgo } from '@/lib/format';
import { useConfirm } from '@/hooks/useConfirm';

const WS_TIMEOUT_MS = 6000;
const MAX_NAME = 60;

interface TerminalServer {
  server: string;
  type: string;
  groups: string[];
}

interface BrokerRow {
  name: string;
  domain: string;
  status: 'ok' | 'no';
  source: 'manual' | 'scan';
  found_url: string;
  wss_url: string;
  terminal_company: string | null;
  terminal_servers: (TerminalServer | string)[] | null;
  test_ok: boolean | null;
  test_note: string;
  tested_at: string | null;
  checked_at: string;
}

function domainOf(name: string) {
  return name.toLowerCase().replace(/\.com$/, '').replace(/[^a-z0-9]/g, '');
}

// Rows saved by the previous scan version hold plain server-name strings; manual
// entries hold {server, type}. Normalise both so rendering never crashes.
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

const EMPTY_FORM = { name: '', server: '', serverType: 'demo', wss_url: '' };

export function BrokerWssFinder() {
  const confirm = useConfirm();
  const [rows, setRows] = useState<Map<string, BrokerRow>>(new Map());
  const [loadError, setLoadError] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('relay_broker_wss')
      .select('name, domain, status, source, found_url, wss_url, terminal_company, terminal_servers, test_ok, test_note, tested_at, checked_at');
    if (error) return setLoadError(true);
    setLoadError(false);
    setRows(new Map((data as BrokerRow[]).map((r) => [r.name, r])));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const saveManual = async () => {
    const name = form.name.trim();
    const server = form.server.trim();
    const serverType = form.serverType;
    const wss_url = form.wss_url.trim().replace(/^http/, 'ws').replace(/\/$/, '');
    setFormError('');
    if (!name || name.length > MAX_NAME) return setFormError('Please enter a broker name. 請填券商名。');
    if (!/^wss:\/\/.+/.test(wss_url)) return setFormError('The WSS URL must start with wss:// WSS 地址要以 wss:// 開頭。');
    const now = new Date().toISOString();
    const row: Partial<BrokerRow> & { name: string } = {
      name,
      domain: domainOf(name),
      status: 'ok',
      source: 'manual',
      found_url: wss_url,
      wss_url,
      terminal_company: name,
      terminal_servers: server ? [{ server, type: serverType, groups: [] }] : null,
      checked_at: now,
      test_ok: null,
      test_note: '',
      tested_at: null,
    };
    setSaving(true);
    const { error } = await supabase.from('relay_broker_wss').upsert(row, { onConflict: 'name' });
    setSaving(false);
    if (error) return setFormError('Could not save. Please try again. 儲存唔到，請再試。');
    setRows((prev) => new Map(prev).set(name, row as BrokerRow));
    setForm(EMPTY_FORM);
  };

  const remove = async (name: string) => {
    if (!(await confirm(`Delete the saved WSS entry for ${name}?\n刪除 ${name} 嘅 WSS 記錄？`))) return;
    const { error } = await supabase.from('relay_broker_wss').delete().eq('name', name);
    if (error) return setLoadError(true);
    setRows((prev) => {
      const next = new Map(prev);
      next.delete(name);
      return next;
    });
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
    if (!/^wss:\/\//.test(wss_url)) return;
    const now = new Date().toISOString();
    const patch = { status: 'ok' as const, wss_url, found_url: wss_url, checked_at: now, test_ok: null, test_note: '', tested_at: null };
    const { error } = await supabase.from('relay_broker_wss').update(patch).eq('name', name);
    if (error) return setLoadError(true);
    setRows((prev) => new Map(prev).set(name, { ...prev.get(name)!, ...patch } as BrokerRow));
  };

  const all = [...rows.values()].filter((r) => r.wss_url);

  const exportConfig = () =>
    downloadJson('gateway_config.json', {
      brokers: all.map((r) => {
        const servers = serverList(r.terminal_servers);
        return { name: r.name, web_terminal_url: r.wss_url, server: servers.find((s) => s.type === 'demo')?.server ?? servers[0]?.server ?? '' };
      }),
    });

  const input =
    'w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition-colors focus:border-sky-500';

  return (
    <div className="rounded-lg border border-sky-500/30 bg-sky-500/[0.04] p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30">
          <Plus className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-white">Broker WSS Finder · 手動加入</p>
          <p className="text-xs text-slate-400">Type the broker details yourself — no scanning. 自己填券商資料，唔會自動掃描。 {all.length} saved 已儲存</p>
        </div>
      </div>

      {loadError && <p className="mt-2 text-sm text-red-400">Could not load saved entries. 未能載入已存資料。</p>}

      <div className="mt-4 grid gap-3 md:grid-cols-[1fr_1fr_2fr_auto] md:items-start">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-400">券商名 Broker name</span>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="FxPro" className={input} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-400">Server 名 Server name</span>
          <span className="flex gap-2">
            <input value={form.server} onChange={(e) => setForm({ ...form, server: e.target.value })} placeholder="FxPro-MT5 Demo" className={input} />
            <span className="inline-flex shrink-0 overflow-hidden rounded-lg border border-slate-700 text-xs font-medium">
              {(['demo', 'real'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setForm({ ...form, serverType: t })}
                  className={`px-3 transition-colors ${
                    form.serverType === t
                      ? t === 'demo'
                        ? 'bg-emerald-500 text-black'
                        : 'bg-amber-500 text-black'
                      : 'bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  {t === 'demo' ? 'Demo' : 'Real'}
                </button>
              ))}
            </span>
          </span>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-400">WSS URL（成條貼入 Paste the full URL）</span>
          <input value={form.wss_url} onChange={(e) => setForm({ ...form, wss_url: e.target.value })} placeholder="wss://mt5webtraderdemo.fxpro.com/terminal" className={input} />
        </label>
        <button
          onClick={saveManual}
          disabled={saving}
          className="mt-1 inline-flex h-fit items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-black transition-colors hover:bg-sky-400 disabled:opacity-60 md:mt-[26px]"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} 儲存
        </button>
      </div>
      {formError && <p className="mt-2 text-sm text-red-400">{formError}</p>}

      {all.length > 0 && (
        <>
          <div className="mt-4 max-h-[420px] overflow-auto rounded-lg border border-slate-700">
            <table className="w-full min-w-[680px] text-sm">
              <thead className="sticky top-0 bg-slate-900 text-xs uppercase tracking-wide text-slate-400">
                <tr>
                  <th className="px-3 py-2 text-start font-medium">券商</th>
                  <th className="px-3 py-2 text-start font-medium">來源</th>
                  <th className="px-3 py-2 text-start font-medium">WSS URL / Server</th>
                  <th className="px-3 py-2 text-start font-medium">測試登入</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {all.map((r) => {
                  const servers = serverList(r.terminal_servers);
                  return (
                    <tr key={r.name} className="transition-colors hover:bg-slate-800/40">
                      <td className="px-3 py-2 text-slate-200">
                        {r.name}
                        {r.terminal_company && r.terminal_company !== r.name && (
                          <span className="block text-[11px] text-slate-500">{r.terminal_company}</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {r.source === 'manual' ? (
                          <span className="rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-xs font-semibold text-sky-300">手動</span>
                        ) : (
                          <span className="rounded-full border border-slate-500/40 bg-slate-500/10 px-2 py-0.5 text-xs font-semibold text-slate-300">掃描</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {editing === r.name ? (
                          <span className="flex items-center gap-1">
                            <input
                              value={editValue}
                              autoFocus
                              onChange={(e) => setEditValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') saveEdit(r.name);
                                if (e.key === 'Escape') setEditing(null);
                              }}
                              placeholder="wss://.../terminal"
                              className="w-56 rounded border border-sky-500/50 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100 outline-none"
                            />
                            <button onClick={() => saveEdit(r.name)} className="rounded bg-sky-500 px-2 py-1 text-xs font-medium text-black">Save 儲存</button>
                          </span>
                        ) : (
                          <span className="flex items-center gap-1 font-mono text-xs text-slate-300">
                            {r.wss_url}
                            <button
                              onClick={() => {
                                setEditing(r.name);
                                setEditValue(r.wss_url);
                              }}
                              title="Fix the address yourself 俾你自己改地址"
                              className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-700 hover:text-white"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          </span>
                        )}
                        {servers.length > 0 && (
                          <span className="mt-0.5 block text-[11px] text-slate-400">
                            Server: {servers
                              .map((s) => (s.type === 'demo' || s.type === 'real' ? `${s.server}（${s.type === 'demo' ? 'Demo 示範' : 'Real 真實'}）` : s.server))
                              .join(', ')}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <button
                          onClick={() => test(r)}
                          disabled={testing.has(r.name)}
                          title="Checks that the Gateway can open this address. 測試 Gateway 連唔連到呢個地址。"
                          className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs font-medium text-sky-300 transition-colors hover:bg-sky-500/20 disabled:opacity-50"
                        >
                          {testing.has(r.name) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wifi className="h-3.5 w-3.5" />} 測試登入
                        </button>
                        {r.tested_at && (
                          <span className={`block pt-1 text-[11px] ${r.test_ok ? 'text-emerald-300' : 'text-red-400'}`}>
                            {r.test_note} · {timeAgo(r.tested_at)}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-end">
                        <button
                          onClick={() => remove(r.name)}
                          title="Remove this entry 刪除呢筆"
                          className="rounded p-1 text-slate-400 transition-colors hover:bg-red-500/10 hover:text-red-400"
                        >
                          ✕
                        </button>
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
          disabled={all.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-2 text-sm font-medium text-sky-200 transition-colors hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Download className="h-4 w-4" /> 匯出 gateway_config.json
        </button>
        <span className="text-xs text-slate-500">
          {all.length ? `Exports ${all.length} brokers with their server names. 會匯出 ${all.length} 間券商同 Server 名。` : 'Add a broker first. 請先加入券商。'}
        </span>
      </div>
    </div>
  );
}
