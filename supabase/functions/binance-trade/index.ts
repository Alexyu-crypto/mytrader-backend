import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const BINANCE_FAPI = "https://fapi.binance.com";

type BinanceError = { status: number; body: Record<string, unknown> | null };

// Binance reports IP restrictions as HTTP 403 or error codes -2011/-2015; Supabase edge
// functions egress through shared NAT IPs, so an IP whitelist can never be filled in here.
function isIpWhitelistError(res: BinanceError): boolean {
  if (res.status === 403) return true;
  const code = typeof res.body?.code === "number" ? res.body.code : null;
  if (code === -2011 || code === -2015) return true;
  const msg = typeof res.body?.msg === "string" ? res.body.msg.toLowerCase() : "";
  return msg.includes("whitelist") || msg.includes("ip");
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signedBinance(apiKey: string, apiSecret: string, path: string, params: Record<string, string>): Promise<BinanceError | { body: unknown }> {
  const query = new URLSearchParams({ ...params, timestamp: Date.now().toString(), recvWindow: "5000" });
  const signature = await hmacHex(apiSecret, query.toString());
  query.set("signature", signature);
  const res = await fetch(`${BINANCE_FAPI}${path}?${query.toString()}`, {
    headers: { "X-MBX-APIKEY": apiKey },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) return { status: res.status, body: (body && typeof body === "object" ? body : null) as Record<string, unknown> | null };
  return { body };
}

function num(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// DRY_RUN only: compute sizing from client inputs. No order endpoint is ever called.
function previewOrder(input: Record<string, unknown>) {
  const side = input.side === "SELL" ? "SELL" : input.side === "BUY" ? "BUY" : null;
  const entry = num(input.entry);
  const tp = num(input.tp);
  const sl = num(input.sl);
  const quantity = num(input.quantity) ?? 1;
  const leverage = num(input.leverage) ?? 20;

  if (!side) return { error: "bad_side" };
  if (entry === null || entry <= 0 || tp === null || tp <= 0 || sl === null || sl <= 0) return { error: "bad_price" };
  if (quantity <= 0 || quantity > 1_000_000) return { error: "bad_quantity" };
  if (leverage < 1 || leverage > 125) return { error: "bad_leverage" };
  if (side === "BUY" ? !(tp > entry && sl < entry) : !(tp < entry && sl > entry)) return { error: "bad_tp_sl_direction" };

  const notional = entry * quantity;
  const margin = notional / leverage;
  const tpMove = side === "BUY" ? tp - entry : entry - tp;
  const slMove = side === "BUY" ? entry - sl : sl - entry;
  const profitAtTp = tpMove * quantity;
  const lossAtSl = slMove * quantity;

  return {
    ok: true,
    dry_run: true,
    side,
    symbol: typeof input.symbol === "string" && input.symbol.trim() ? input.symbol.trim().toUpperCase().slice(0, 20) : "BTCUSDT",
    entry_price: entry,
    take_profit: tp,
    stop_loss: sl,
    quantity,
    leverage,
    notional_usdt: Number(notional.toFixed(2)),
    margin_usdt: Number(margin.toFixed(2)),
    tp_distance_pct: Number(((Math.abs(tpMove) / entry) * 100).toFixed(3)),
    sl_distance_pct: Number(((Math.abs(slMove) / entry) * 100).toFixed(3)),
    profit_at_tp_usdt: Number(profitAtTp.toFixed(2)),
    loss_at_sl_usdt: Number(lossAtSl.toFixed(2)),
    risk_reward: lossAtSl > 0 ? Number((profitAtTp / lossAtSl).toFixed(2)) : null,
    note: "DRY_RUN preview only — no order was placed. Sizing assumes a USDT-margined futures contract. 僅為預覽，並無落單。",
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });

  try {
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

    const apiKey = Deno.env.get("BINANCE_API_KEY");
    const apiSecret = Deno.env.get("BINANCE_API_SECRET");
    if (!apiKey || !apiSecret) return json({ error: "keys_missing" }, 500);

    const db: SupabaseClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
    });

    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: caller, error: callerErr } = await db.auth.getUser(jwt);
    if (callerErr || !caller.user) return json({ error: "unauthorized" }, 401);
    const { data: me } = await db.from("app_members").select("role, status").eq("user_id", caller.user.id).maybeSingle();
    if (!me || !["admin", "trader"].includes(me.role) || me.status !== "active") return json({ error: "forbidden" }, 403);

    const body = await req.json().catch(() => null);
    const action = body?.action;

    if (action === "get-balance") {
      const res = await signedBinance(apiKey, apiSecret, "/fapi/v2/balance", {});
      if ("status" in res) {
        if (isIpWhitelistError(res)) return json({ error: "ip_whitelist", message: "Supabase IP 未加入 Binance 白名單 / Supabase IP is not whitelisted in Binance" }, 502);
        return json({ error: "binance_rejected", message: typeof res.body?.msg === "string" ? res.body.msg : `HTTP ${res.status}` }, 502);
      }
      const rows = (Array.isArray(res.body) ? res.body : []) as Record<string, unknown>[];
      const balances = rows
        .map((r) => ({
          asset: String(r.asset ?? ""),
          balance: Number(r.balance) || 0,
          available: Number(r.availableBalance) || 0,
          unrealized_pnl: Number(r.crossUnPnl) || 0,
        }))
        .filter((b) => b.asset && (b.balance !== 0 || b.available !== 0));
      return json({ ok: true, account_type: "USDT-M Futures", balances });
    }

    if (action === "preview-order") {
      const preview = previewOrder((body ?? {}) as Record<string, unknown>);
      if ("error" in preview) return json({ error: preview.error }, 400);
      return json(preview);
    }

    return json({ error: "unknown_action" }, 400);
  } catch (err) {
    console.error("binance-trade function failed", err);
    return json({ error: "server_error" }, 500);
  }
});
