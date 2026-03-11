//app/api/rounds/final/route.ts
import { NextResponse } from "next/server";
import { supabaseAnon } from "@/lib/supabase";

const CACHE_HEADERS = { "Cache-Control": "s-maxage=15, stale-while-revalidate=120" };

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
  const pair = (searchParams.get("pair") ?? "supra_usdt").toLowerCase();
  const index = Number(searchParams.get("index"));
  if (!Number.isFinite(index)) {
    return NextResponse.json({ error: "index required" }, { status: 400 });
  }
  const db = supabaseAnon();
  const { data, error } = await db
    .from("rounds")
    .select(`
      final_price_usd,
      prize_pool_token,
      finalized,
      winning_side,
      payout_up_x,
      payout_down_x
    `)
    .ilike("pair", pair)      // 👈 make this consistent with /locked
    .eq("round_number", index)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: String(error.message) }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json(
      { status: "pending", index },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const prize_pool_raw = toQuants8Str(data.prize_pool_token);
  const hasFinal = Number.isFinite(Number(data.final_price_usd));

  return NextResponse.json({
    index,
    final_price_usd: data.final_price_usd,
    prize_pool_token: data.prize_pool_token,
    prize_pool_raw,
    finalized: data.finalized,
    winning_side: data.winning_side,
    payout_up_x: data.payout_up_x,
    payout_down_x: data.payout_down_x,
  }, {
    headers: hasFinal ? CACHE_HEADERS : { "Cache-Control": "no-store" }
  });
}