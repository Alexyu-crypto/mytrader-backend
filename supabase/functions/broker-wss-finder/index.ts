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

async function probe(url: string): Promise<number> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 BrokerWssFinder" } });
    if (res.status === 403) {
      res.body?.cancel().catch(() => {});
      return 403; // host exists and refuses bots - good sign the web terminal is there
    }
    if (res.status !== 200) {
      res.body?.cancel().catch(() => {});
      return res.status;
    }
    return META_MARKER.test(await readSome(res)) ? 200 : 0;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

async function findDomain(domain: string) {
  const urls = PATTERNS.map((p) => `https://${p}.${domain}.com`);
  const codes = await Promise.all(urls.map(probe));
  const index = codes.findIndex((c) => c === 200 || c === 403);
  if (index < 0) return { domain, found_url: "", wss_url: "" };
  const host = new URL(urls[index]).host;
  return { domain, found_url: urls[index], wss_url: `wss://${host}/terminal` };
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
