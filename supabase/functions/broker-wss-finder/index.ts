import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const PATTERNS = ["mt5webtraderdemo", "mt5webtrader", "mt4webtraderdemo", "mt4webtrader", "webtrader", "webterminal", "mt5", "trade"];
const META_MARKER = /metatrader|webtrader/i;
const MAX_DOMAINS = 10;
const TIMEOUT_MS = 7000;
const MAX_BYTES = 300_000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function readSome(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  reader.cancel().catch(() => {});
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c.subarray(0, Math.min(c.length, size - at)), at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

// Pull the inline `window.__terminal_params = {...}` object out of a real MetaQuotes
// terminal page. Brace-balanced with string awareness; null when absent/malformed.
function extractTerminalParams(html: string): Record<string, unknown> | null {
  const marker = html.indexOf("__terminal_params");
  if (marker < 0) return null;
  const start = html.indexOf("{", marker);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        const parsed = JSON.parse(html.slice(start, i + 1));
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

interface TerminalServer {
  server: string;
  type: string;
  groups: string[];
}

interface TerminalInfo {
  company: string;
  servers: TerminalServer[];
}

function infoFromParams(html: string): TerminalInfo | null {
  const params = extractTerminalParams(html);
  if (!params) return null;
  const broker = params.broker && typeof params.broker === "object" ? (params.broker as Record<string, unknown>) : null;
  const company = typeof broker?.name === "string" ? broker.name : "";
  const servers: TerminalServer[] = [];
  const seen = new Set<string>();
  const push = (server: unknown, type: string, groups: unknown) => {
    if (typeof server !== "string" || !server || seen.has(server)) return;
    seen.add(server);
    servers.push({
      server,
      type,
      groups: Array.isArray(groups) ? groups.filter((g): g is string => typeof g === "string").slice(0, 20) : [],
    });
  };
  if (typeof params.trade_server_demo === "string") push(params.trade_server_demo, "demo", null);
  if (typeof params.trade_server_real === "string") push(params.trade_server_real, "real", null);
  if (Array.isArray(params.servers)) {
    for (const s of params.servers) {
      if (s && typeof s === "object") {
        const e = s as Record<string, unknown>;
        push(e.server, typeof e.type === "string" ? e.type : "", e.groups);
      }
    }
  }
  return { company, servers: servers.slice(0, 12) };
}

// Layer-1 shell pages (e.g. IC Markets) embed the real server list as a JS array:
// `mt5servers: [['ICMarkets-MT5', 'mt5web.icmarkets.com.au'], ...]`
function serversFromShell(html: string): TerminalServer[] {
  const out: TerminalServer[] = [];
  const seen = new Set<string>();
  const names = ["mt5servers", "mt4servers"];
  for (const key of names) {
    const at = html.indexOf(key);
    if (at < 0) continue;
    const open = html.indexOf("[", at);
    if (open < 0) continue;
    // Capture up to the closing bracket; shell lists are short arrays.
    let depth = 0;
    let end = -1;
    for (let i = open; i < html.length && i < open + 8000; i++) {
      if (html[i] === "[") depth++;
      else if (html[i] === "]" && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end < 0) continue;
    const raw = html.slice(open, end + 1);
    try {
      // Shell lists are written as JS, not strict JSON: single quotes and trailing
      // commas are common. Normalise both before parsing.
      const arr = JSON.parse(raw.replace(/\r?\n/g, ' ').replace(/'(?:[^'\\]|\\.)*'/g, (s) => `"${s.slice(1, -1).replace(/"/g, '\"')}"`).replace(/,(\s*[\]\}])/g, '$1'));
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (Array.isArray(item) && typeof item[0] === "string") {
          if (!seen.has(item[0])) {
            seen.add(item[0]);
            out.push({ server: item[0], type: key === "mt5servers" ? "mt5" : "mt4", groups: [] });
          }
        } else if (typeof item === "string" && !seen.has(item)) {
          seen.add(item);
          out.push({ server: item, type: key === "mt5servers" ? "mt5" : "mt4", groups: [] });
        }
      }
    } catch {
      // not valid JSON - skip this key
    }
    if (out.length >= 12) break;
  }
  return out.slice(0, 12);
}

// Layer 2 entry points: iframe src or a /terminal jump link inside a shell page.
function innerTerminalUrls(html: string, baseHost: string): string[] {
  const urls = new Set<string>();
  const re = /(?:src|setFrame)\s*[=(]\s*[`'"]https?:\/\/([^/'"\s]+)(\/terminal[^`'"\s]*)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && urls.size < 4) {
    const host = m[1].toLowerCase();
    if (/metatrader|webtrader|webterminal|\.app\b/.test(host) || host.includes(baseHost)) {
      urls.add(`https://${m[1]}${m[2].replace(/\??.*$/, "") || "/terminal"}`);
    }
  }
  // metatraderweb.app style links with version query
  const mtw = html.match(/https:\/\/metatraderweb\.app\/trade\?[^'"\s]*/i);
  if (mtw) urls.add(mtw[0].replace(/&amp;/g, "&"));
  return [...urls];
}

interface ProbeOut {
  status: number;
  info: TerminalInfo | null;
  shellServers: TerminalServer[];
  inner: string[];
}

async function probe(url: string): Promise<ProbeOut> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const empty: ProbeOut = { status: 0, info: null, shellServers: [], inner: [] };
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 BrokerWssFinder" } });
    if (res.status === 403) {
      res.body?.cancel().catch(() => {});
      return { ...empty, status: 403 }; // real web trader host that blocks robots
    }
    if (res.status !== 200) {
      res.body?.cancel().catch(() => {});
      return { ...empty, status: res.status };
    }
    const html = await readSome(res);
    if (!META_MARKER.test(html)) return { ...empty, status: 200 };
    return {
      status: 200,
      info: infoFromParams(html),
      shellServers: serversFromShell(html),
      inner: innerTerminalUrls(html, new URL(url).host),
    };
  } catch {
    return empty;
  } finally {
    clearTimeout(timer);
  }
}

async function probeTerminalPage(url: string): Promise<TerminalInfo | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 BrokerWssFinder" } });
    if (res.status !== 200) {
      res.body?.cancel().catch(() => {});
      return null;
    }
    return infoFromParams(await readSome(res));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface DomainResult {
  domain: string;
  found_url: string;
  wss_url: string;
  status: "ok" | "server-list" | "403" | "no";
  terminal_company: string;
  terminal_servers: TerminalServer[];
}

async function findDomain(domain: string): Promise<DomainResult> {
  const miss: DomainResult = { domain, found_url: "", wss_url: "", status: "no", terminal_company: "", terminal_servers: [] };
  const urls = PATTERNS.map((p) => `https://${p}.${domain}.com`);
  const probes = await Promise.all(urls.map(probe));

  // Layer 2 first: a page with window.__terminal_params is the real terminal.
  let index = probes.findIndex((p) => p.info !== null);
  if (index >= 0) {
    const host = new URL(urls[index]).host;
    return {
      domain,
      found_url: urls[index],
      wss_url: `wss://${host}/terminal`,
      status: "ok",
      terminal_company: probes[index].info!.company,
      terminal_servers: probes[index].info!.servers,
    };
  }

  // A 403 from a known web trader subdomain is a real web trader host that blocks
  // robots - keep it separate from "not found".
  index = probes.findIndex((p) => p.status === 403 && /^(mt5|mt4)?(webtrader|webterminal)?/.test(new URL(urls[index]).host.split(".")[0]));
  if (index >= 0) {
    const host = new URL(urls[index]).host;
    return { domain, found_url: urls[index], wss_url: `wss://${host}/terminal`, status: "403", terminal_company: "", terminal_servers: [] };
  }

  // Layer 1: shell page with an embedded server list.
  index = probes.findIndex((p) => p.shellServers.length > 0);
  if (index >= 0) {
    const host = new URL(urls[index]).host;
    let info = probes[index].info;
    let shellServers = probes[index].shellServers;
    // Step into the shell page's inner terminal links for __terminal_params.
    for (const inner of probes[index].inner.slice(0, 2)) {
      info = await probeTerminalPage(inner);
      if (info) break;
    }
    if (info?.servers.length) {
      return {
        domain,
        found_url: urls[index],
        wss_url: `wss://${host}/terminal`,
        status: "ok",
        terminal_company: info.company,
        terminal_servers: info.servers,
      };
    }
    return {
      domain,
      found_url: urls[index],
      wss_url: `wss://${host}/terminal`,
      status: "server-list",
      terminal_company: "",
      terminal_servers: shellServers,
    };
  }

  return miss;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  try {
    const auth = req.headers.get("Authorization") ?? "";
    const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false },
    });
    const { data: allowed, error: authErr } = await client.rpc("can_operate");
    if (authErr || allowed !== true) return json({ error: "forbidden" }, 403);

    const body = await req.json().catch(() => null);
    const domains = Array.isArray(body?.domains) ? body.domains : null;
    if (!domains || domains.length === 0 || domains.length > MAX_DOMAINS) return json({ error: "send 1-10 domains" }, 400);
    if (!domains.every((d: unknown) => typeof d === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(d))) {
      return json({ error: "invalid domain" }, 400);
    }
    const results = await Promise.all((domains as string[]).map(findDomain));
    return json({ results });
  } catch (e) {
    console.error(e);
    return json({ error: "scan failed" }, 500);
  }
});
