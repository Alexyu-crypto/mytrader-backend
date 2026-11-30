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

// Pull the inline `window.__terminal_params = {...}` object out of a web terminal
// page. Brace-balanced with string awareness; returns null when absent/malformed.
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
  terminal_company: string;
  terminal_servers: TerminalServer[];
}

function terminalInfo(html: string): TerminalInfo | null {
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
  return { terminal_company: company, terminal_servers: servers.slice(0, 12) };
}

interface ProbeResult {
  code: number;
  info: TerminalInfo | null;
}

async function probe(url: string): Promise<ProbeResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 BrokerWssFinder" } });
    if (res.status === 403) {
      res.body?.cancel().catch(() => {});
      return { code: 403, info: null }; // host exists and refuses bots - good sign the web terminal is there
    }
    if (res.status !== 200) {
      res.body?.cancel().catch(() => {});
      return { code: res.status, info: null };
    }
    const html = await readSome(res);
    return { code: META_MARKER.test(html) ? 200 : 0, info: terminalInfo(html) };
  } catch {
    return { code: 0, info: null };
  } finally {
    clearTimeout(timer);
  }
}

async function findDomain(domain: string) {
  const urls = PATTERNS.map((p) => `https://${p}.${domain}.com`);
  const probes = await Promise.all(urls.map(probe));
  // Strict: a hit requires window.__terminal_params (official MetaQuotes web terminal).
  // No more guessing from page text or 403s.
  const index = probes.findIndex((p) => p.info !== null);
  if (index < 0) return { domain, found_url: "", wss_url: "", terminal_company: "", terminal_servers: [] as TerminalServer[] };
  const host = new URL(urls[index]).host;
  return {
    domain,
    found_url: urls[index],
    wss_url: `wss://${host}/terminal`,
    terminal_company: probes[index].info!.terminal_company,
    terminal_servers: probes[index].info!.terminal_servers,
  };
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
