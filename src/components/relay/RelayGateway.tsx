import { useState } from 'react';
import { Download, KeyRound, Loader2, RadioTower } from 'lucide-react';
import { supabase, supabaseAnonKey, supabaseUrl } from '@/lib/supabase';
import { timeAgo } from '@/lib/format';
import type { RelayGroup, RelayMember } from '@/lib/relay';
import gatewayScript from './gateway/relay_gateway.py?raw';
import gatewayBat from './gateway/start_gateway.bat?raw';
import mt4Script from './gateway/mt4_direct.py?raw';

const PROGRAM_FILES = [
  { name: 'relay_gateway.py', text: gatewayScript },
  { name: 'mt4_direct.py', text: mt4Script },
  { name: 'start_gateway.bat', text: gatewayBat.replace(/\r?\n/g, '\r\n') },
];

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function RelayGatewayStatus({ group, live }: { group: RelayGroup; live: boolean }) {
  if (live) {
    return (
      <div className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-sm text-emerald-200 animate-fade-in">
        <span className="relative mt-1 flex h-2.5 w-2.5 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
        </span>
        <span>Relay connected · Relay 已接入 <span className="text-xs text-emerald-300/70">· {timeAgo(group.gateway_seen_at)}</span></span>
      </div>
    );
  }
  return (
    <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-200">
      <RadioTower className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        Relay not connected, testing · Relay 未接入，測試中
        {group.gateway_seen_at && <span className="text-xs text-amber-300/70"> · last seen 最後連線 {timeAgo(group.gateway_seen_at)}</span>}
      </span>
    </div>
  );
}

export function RelayGatewaySetup({ group, members, onChanged }: { group: RelayGroup; members: RelayMember[]; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [issued, setIssued] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const [noWss, setNoWss] = useState<string[]>([]);

  const issueKey = async () => {
    if (group.has_gateway_key && !window.confirm('A new key stops the Gateway that is using the old one. Continue? 新鑰匙會令舊設定檔失效，繼續？')) return;
    setBusy(true);
    setError('');
    const { data, error: err } = await supabase.rpc('relay_gateway_rotate_key', { p_group_id: group.id });
    setBusy(false);
    if (err || typeof data !== 'string') return setError('Could not create the key. 未能產生鑰匙。');
    const names = members.map((m) => m.account_name).filter((n): n is string => !!n);
    const { data: rows } = await supabase.from('accounts').select('id, account_name, broker, broker_server').in('account_name', names);
    const serverOf = new Map((rows ?? []).map((r) => [r.account_name as string, (r.broker_server as string | null) ?? '']));
    const brokerOf = new Map((rows ?? []).map((r) => [r.account_name as string, (r.broker as string | null) ?? '']));
    const idOf = new Map((rows ?? []).map((r) => [r.account_name as string, r.id as string]));
    const { data: creds, error: credErr } = await supabase
      .from('account_credentials')
      .select('account_id, password')
      .in('account_id', [...idOf.values()]);
    const passwordOf = new Map((creds ?? []).map((c) => [c.account_id as string, (c.password as string | null) ?? '']));
    const { data: wssRows } = await supabase.from('relay_broker_wss').select('name, wss_url, terminal_servers').eq('status', 'ok');
    const norm = (s: string) => s.toLowerCase().replace(/\.com$/, '').replace(/[^a-z0-9]/g, '');
    type WssRow = { name: string; wss_url: string; terminal_servers: { server: string; type: string }[] | string[] | null };
    const wssRowsTyped = (wssRows ?? []) as WssRow[];
    const wssOf = new Map(wssRowsTyped.map((r) => [norm(r.name), r]));
    const wssFor = (broker: string) => wssOf.get(norm(broker)) ?? wssOf.get(norm(broker.split(/[\s-]/)[0] ?? '')) ?? null;
    const accounts = names.map((name) => {
      const wss = wssFor(brokerOf.get(name) ?? '');
      // Manual entries store the real server name typed by the operator; prefer a
      // demo-tagged entry, then the first one.
      const list = (wss?.terminal_servers ?? [])
        .map((s) => (typeof s === 'string' ? { server: s, type: '' } : { server: s.server, type: s.type ?? '' }))
        .filter((s) => !!s.server);
      const scanned =
        list.find((s) => s.type === 'demo')?.server ??
        list.find((s) => s.type === 'mt5')?.server ??
        list[0]?.server ??
        '';
      return {
        account_name: name,
        role: members.find((m) => m.account_name === name)!.role,
        login: Number(name.match(/\d{5,}/)?.[0] ?? 0),
        server: scanned || serverOf.get(name) || '',
        password: passwordOf.get(idOf.get(name) ?? '') ?? '',
        web_terminal_url: wss?.wss_url ?? '',
      };
    });
    const noWss = accounts.filter((a) => !a.web_terminal_url).map((a) => a.account_name);
    const config = {
      supabase_url: supabaseUrl,
      anon_key: supabaseAnonKey,
      gateway_key: data,
      web_terminal_url: 'wss://web.metatrader.app/terminal',
      page_url: '',
      browser_cookie: '',
      license_key: '',
      mt5: accounts,
      mt4: [],
    };
    downloadText('gateway_config.json', JSON.stringify(config, null, 2));
    setMissing(credErr ? names : accounts.filter((a) => !a.password).map((a) => a.account_name));
    setIssued(true);
    setNoWss(noWss);
    onChanged();
  };

  return (
    <div className="mt-3 rounded-lg border border-slate-700/80 bg-slate-900/60 p-3">
      <div className="flex flex-wrap items-center gap-2">
        {PROGRAM_FILES.map((f) => (
          <button
            key={f.name}
            onClick={() => downloadText(f.name, f.text)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-500 hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" /> {f.name}
          </button>
        ))}
        <button
          onClick={issueKey}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-500/20 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
          {group.has_gateway_key ? 'New key + config 重新產生設定檔' : 'Key + config 產生設定檔'}
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-400">
        If FxPro still returns 403, open its Web Terminal in a browser, copy the request Cookie value from the WSS connection, and paste it into <span className="font-mono text-slate-300">browser_cookie</span> in gateway_config.json. Keep this file private. 如果 FxPro 仍然 403，請喺瀏覽器開啟 Web Terminal，從 WSS 連線複製 Cookie，貼入 gateway_config.json 嘅 <span className="font-mono text-slate-300">browser_cookie</span>；設定檔必須保密。
      </p>
      {issued && missing.length === 0 && (
        <p className="mt-2 text-xs text-emerald-300">
          gateway_config.json downloaded with passwords filled in. MT4 accounts are added to it by the Gateway itself. Keep it private. 已下載，密碼已自動填好；MT4 戶口會由 Gateway 自動寫入。唔好俾人。
        </p>
      )}
      {issued && missing.length > 0 && (
        <p className="mt-2 text-xs text-amber-300">
          No saved password for {missing.join(', ')}. Type it into gateway_config.json yourself. 平台冇存呢個戶口嘅密碼，要自己填入設定檔。
        </p>
      )}
      {issued && noWss.length > 0 && (
        <p className="mt-2 text-xs text-amber-300">
          No broker WSS found for {noWss.join(', ')} — they will use the shared web_terminal_url. Add the broker in Broker WSS Finder first, then generate the config again. 呢啲戶口未配到所屬券商嘅 WSS，會用返共用嗰個地址；請先喺上面 Broker WSS Finder 加入該券商，再重新產生設定檔。
        </p>
      )}
      {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
    </div>
  );
}
