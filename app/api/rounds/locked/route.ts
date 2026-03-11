// app/api/rounds/locked/route.ts
import { NextResponse } from "next/server";
import { supabaseAnon } from "@/lib/supabase";

const CACHE_HEADERS_FINAL = { "Cache-Control": "s-maxage=15, stale-while-revalidate=120" };

// exact decimal → quants (8dp) as string, tolerant of number or string inputs
function toQuants8Str(v: unknown): string {
  if (v == null) return "0";
  const s = String(v).trim();
  if (!s) return "0";
  if (!s.includes(".")) {
    // integer tokens
    try { return (BigInt(s) * 100000000n).toString(); } catch { /* fallthrough */ }
  }
  const [i, fRaw = ""] = s.split(".");
  const f = (fRaw + "00000000").slice(0, 8); // pad/right-truncate
  let bi = 0n;
  try { bi = BigInt(i || "0"); } catch { bi = 0n; }
  let bf = 0n;
  try { bf = BigInt(f || "0"); } catch { bf = 0n; }
  return (bi * 100000000n + bf).toString();
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const pair  = (searchParams.get("pair") ?? "supra_usdt").toLowerCase();
  const index = Number(searchParams.get("index"));
  if (!Number.isFinite(index)) {
    return NextResponse.json({ error: "index required" }, { status: 400 });
  }

  const db = supabaseAnon();
  const { data, error } = await db
    .from("rounds")
    .select(`
      locked_price_usd,
      prize_pool_token,
      finalized,
      winning_side,
      payout_up_x,
      payout_down_x
    `)
    .ilike("pair", pair)
    .eq("round_number", index)
    .maybeSingle();

  if (error) return NextResponse.json({ error: String(error.message) }, { status: 500 });
  if (!data) {
    // optional: kick an ingest job once; harmless if endpoint is idempotent
    try {
      const base = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
      await fetch(`${base}/api/ingest/lock?index=${index}`, { method: "POST", cache: "no-store" });
    } catch {}

    return NextResponse.json(
      { status: "pending", index },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const prize_pool_raw = toQuants8Str(data.prize_pool_token);

  const hasLocked = Number.isFinite(Number(data.locked_price_usd));
  const headers = hasLocked ? CACHE_HEADERS_FINAL : { "Cache-Control": "no-store" };

  return NextResponse.json({
    index,
    locked_price_usd: data.locked_price_usd,
    prize_pool_token: data.prize_pool_token,
    prize_pool_raw,
    finalized: data.finalized,
    winning_side: data.winning_side,
    payout_up_x: data.payout_up_x,
    payout_down_x: data.payout_down_x,
  }, { headers });
}