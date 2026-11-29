import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { FlaskConical, Loader2, Plug, PlugZap, Plus, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { timeAgo } from '@/lib/format';
import { gatewayLive, type RelayGroup } from '@/lib/relay';

interface Mt4Account {
  id: string;
  broker: string;
  server: string;
  login: number;
  host: string;
  port: number;
  desired_state: 'connected' | 'disconnected';
  status: 'connected' | 'disconnected' | 'login_failed';
  positions_count: number;
  last_error: string | null;
  status_at: string | null;
  test_requested_at: string | null;
  test_done_at: string | null;
  test_result: string | null;
}

const COLUMNS =
  'id, broker, server, login, host, port, desired_state, status, positions_count, last_error, status_at, test_requested_at, test_done_at, test_result';

const EMPTY_FORM = { broker: '', server: '', login: '', password: '', host: '', port: '443' };

const inputClass =
  'w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 transition-colors focus:border-amber-500 focus:outline-none';

function testPending(a: Mt4Account) {
  return !!a.test_requested_at && (!a.test_done_at || a.test_done_at < a.test_requested_at);
}

function StatusPill({ account }: { account: Mt4Account }) {
  const fresh = gatewayLive(account.status_at);
  if (fresh && account.status === 'connected') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-300">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> 已連接
      </span>
    );
  }
  if (fresh && account.status === 'login_failed') {
    return (
      <span title={account.last_error ?? ''} className="inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-xs font-medium text-red-300">
        <span className="h-1.5 w-1.5 rounded-full bg-red-400" /> 登入失敗
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-xs font-medium text-slate-300">
      <span className="h-1.5 w-1.5 rounded-full bg-slate-500" /> 未連接
    </span>
  );
}

export function RelayMt4Direct({ group, canEdit }: { group: RelayGroup; canEdit: boolean }) {
  const [rows, setRows] = useState<Mt4Account[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [adding, setAdding] = useState(false);
  const [bulk, setBulk] = useState<'' | 'connected' | 'disconnected'>('');
  const [actionError, setActionError] = useState('');

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('relay_mt4_accounts')
      .select(COLUMNS)
      .eq('group_id', group.id)
      .order('created_at');
    if (error) return setLoadError(true);
    setLoadError(false);
    setRows((data ?? []) as Mt4Account[]);
  }, [group.id]);

  useEffect(() => {
    load();
    const id = window.setInterval(load, 3000);
    return () => window.clearInterval(id);
  }, [load]);

  const set = (key: keyof typeof EMPTY_FORM) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const server = form.server.trim();
    const login = form.login.trim();
    const port = Number(form.port || 443);
    if (!server) return setFormError('Server is required. 要填 Server。');
    if (!/^\d{1,15}$/.test(login) || Number(login) <= 0) return setFormError('Login must be a number. Login 要係數字。');
    if (!form.password) return setFormError('Password is required. 要填密碼。');
    if (!Number.isInteger(port) || port < 1 || port > 65535) return setFormError('Port must be 1-65535. Port 要係 1-65535。');
    setFormError('');
    setAdding(true);
    const { error } = await supabase.from('relay_mt4_accounts').insert({
      group_id: group.id,
      broker: form.broker.trim(),
      server,
      login: Number(login),
      password: form.password,
      host: form.host.trim(),
      port,
    });
    setAdding(false);
    if (error) {
      return setFormError(error.code === '23505' ? 'This login is already in the list. 呢個戶口已經加咗。' : 'Could not add the account. 未能加入戶口。');
    }
    setForm({ ...EMPTY_FORM, broker: form.broker, server: form.server, host: form.host, port: form.port });
    load();
  };

  const setAll = async (state: 'connected' | 'disconnected') => {
    setBulk(state);
    setActionError('');
    const { error } = await supabase.from('relay_mt4_accounts').update({ desired_state: state }).eq('group_id', group.id);
    setBulk('');
    if (error) setActionError('Could not update the accounts. 未能更新戶口。');
    load();
  };

  const requestTest = async (a: Mt4Account) => {
    if (!window.confirm(`Send a 0.01 lot test BUY to ${a.login} and close it right away? 向 ${a.login} 落 0.01 手測試買單，然後即刻平倉？`)) return;
    setActionError('');
    const { error } = await supabase.from('relay_mt4_accounts').update({ test_requested_at: new Date().toISOString() }).eq('id', a.id);
    if (error) setActionError('Could not send the test order. 未能發出測試單。');
    load();
  };

  const remove = async (a: Mt4Account) => {
    if (!window.confirm(`Remove ${a.server} ${a.login} from the MT4 list? 由 MT4 名單移除呢個戶口？`)) return;
    setActionError('');
    const { error } = await supabase.from('relay_mt4_accounts').delete().eq('id', a.id);
    if (error) setActionError('Could not remove the account. 未能移除戶口。');
    load();
  };

  const live = gatewayLive(group.gateway_seen_at);
  const connected = (rows ?? []).filter((a) => gatewayLive(a.status_at) && a.status === 'connected').length;

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-slate-700 bg-slate-900/60 px-3 py-2.5 text-sm text-slate-300">
        Same Gateway program as MT5. It logs in to every MT4 account below by server name, with no MT4 terminal and no EA,
        and writes the list into gateway_config.json by itself.
        <span className="block text-slate-400">同 MT5 用同一個 Gateway。佢用 Server 名直接登入下面每個 MT4 戶口，唔使開 MT4、唔使裝 EA，仲會自動將名單寫入 gateway_config.json。</span>
        {!live && <span className="mt-1 block text-amber-300">Gateway is not running, so every account shows 未連接. Gateway 未開，所以全部顯示未連接。</span>}
      </div>

      {canEdit && (
        <form onSubmit={add} className="rounded-lg border border-slate-700/80 bg-slate-900/40 p-4">
          <p className="mb-3 text-xs font-medium uppercase tracking-wide text-slate-400">Add MT4 account 加入 MT4 戶口</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <input className={inputClass} placeholder="Broker 名 (FxPro)" value={form.broker} onChange={set('broker')} maxLength={60} />
            <input className={inputClass} placeholder="Server (FxPro-MT4)" value={form.server} onChange={set('server')} maxLength={100} />
            <input className={inputClass} placeholder="Login" inputMode="numeric" value={form.login} onChange={set('login')} maxLength={15} />
            <input className={inputClass} placeholder="Password 密碼" type="password" autoComplete="new-password" value={form.password} onChange={set('password')} maxLength={64} />
            <input className={inputClass} placeholder="Host (optional 可留空)" value={form.host} onChange={set('host')} maxLength={200} />
            <input className={inputClass} placeholder="Port" inputMode="numeric" value={form.port} onChange={set('port')} maxLength={5} />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={adding}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-black transition-colors hover:bg-amber-400 disabled:opacity-50"
            >
              {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} 加入 MT4 戶口
            </button>
            <span className="text-xs text-slate-500">Broker, Server and Host stay filled for the next one. 加完會保留 Broker、Server、Host，方便逐個加。</span>
          </div>
          {formError && <p className="mt-2 text-sm text-red-400">{formError}</p>}
        </form>
      )}

      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
            MT4 accounts 戶口 · {connected}/{rows?.length ?? 0} 已連接
          </p>
          {canEdit && (rows?.length ?? 0) > 0 && (
            <div className="flex gap-2">
              <button
                onClick={() => setAll('connected')}
                disabled={!!bulk}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20 disabled:opacity-50"
              >
                {bulk === 'connected' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />} 全部連接
              </button>
              <button
                onClick={() => setAll('disconnected')}
                disabled={!!bulk}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700 disabled:opacity-50"
              >
                {bulk === 'disconnected' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plug className="h-3.5 w-3.5" />} 全部斷線
              </button>
            </div>
          )}
        </div>
        {actionError && <p className="mb-2 text-sm text-red-400">{actionError}</p>}

        {loadError && <p className="text-sm text-red-400">Could not load the MT4 accounts. 未能載入 MT4 戶口。</p>}
        {!loadError && rows === null && (
          <div className="flex items-center gap-2 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading...
          </div>
        )}
        {rows && rows.length === 0 && (
          <p className="rounded-lg border border-dashed border-slate-700 px-4 py-6 text-center text-sm text-slate-400">
            No MT4 accounts yet. Add the first one above. 未有 MT4 戶口，喺上面加第一個。
          </p>
        )}
        {rows && rows.length > 0 && (
          <div className="max-h-[480px] overflow-auto rounded-lg border border-slate-700">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="sticky top-0 bg-slate-900 text-xs uppercase tracking-wide text-slate-400">
                <tr>
                  <th className="px-3 py-2 text-start font-medium">Broker</th>
                  <th className="px-3 py-2 text-start font-medium">Server</th>
                  <th className="px-3 py-2 text-start font-medium">Login</th>
                  <th className="px-3 py-2 text-start font-medium">狀態</th>
                  <th className="px-3 py-2 text-end font-medium">持倉數</th>
                  <th className="px-3 py-2 text-start font-medium">測試落單</th>
                  {canEdit && <th className="w-10 px-3 py-2" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {rows.map((a) => {
                  const pending = testPending(a);
                  const isConnected = gatewayLive(a.status_at) && a.status === 'connected';
                  return (
                    <tr key={a.id} className="transition-colors hover:bg-slate-800/40">
                      <td className="px-3 py-2 text-slate-200">{a.broker || '-'}</td>
                      <td className="px-3 py-2 text-slate-300">
                        {a.server}
                        {a.host && <span className="block text-xs text-slate-500">{a.host}:{a.port}</span>}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-200">{a.login}</td>
                      <td className="px-3 py-2">
                        <StatusPill account={a} />
                        {a.desired_state === 'disconnected' && <span className="block pt-1 text-[11px] text-slate-500">已設斷線</span>}
                        {a.status === 'login_failed' && a.last_error && <span className="block max-w-[220px] truncate pt-1 text-[11px] text-red-400/80" title={a.last_error}>{a.last_error}</span>}
                      </td>
                      <td className="px-3 py-2 text-end font-mono text-slate-200">{isConnected ? a.positions_count : '-'}</td>
                      <td className="px-3 py-2">
                        {canEdit && (
                          <button
                            onClick={() => requestTest(a)}
                            disabled={pending || !isConnected}
                            className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FlaskConical className="h-3.5 w-3.5" />} 測試落單
                          </button>
                        )}
                        {a.test_result && !pending && (
                          <span className="block max-w-[260px] truncate pt-1 text-[11px] text-slate-400" title={a.test_result}>
                            {a.test_result} · {timeAgo(a.test_done_at)}
                          </span>
                        )}
                      </td>
                      {canEdit && (
                        <td className="px-3 py-2">
                          <button onClick={() => remove(a)} aria-label="Remove" className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-red-500/10 hover:text-red-400">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
