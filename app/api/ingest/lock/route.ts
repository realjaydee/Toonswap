// app/api/ingest/lock/route.ts
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { ENV, getOutcomeView, getPrizePool, getStartEnd, getMarketTotals } from "@/lib/supra-rpc";

const DELAY_SEC = 8;

function toDecimalString(raw: bigint, decimals: number): string {
  const d = Math.max(0, Math.abs(decimals));
  const s = raw.toString();
  if (d === 0) return s;
  const neg = s.startsWith("-");
  const ns = neg ? s.slice(1) : s;
  const needPad = d - ns.length;
  const whole = needPad >= 0 ? "0" : ns.slice(0, -d);
  const frac  = (needPad > 0 ? "0".repeat(needPad) + ns : ns.slice(-d)).padEnd(d, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

export async function POST(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const index = Number(searchParams.get("index"));
    const pair = "supra_usdt";
    if (!Number.isFinite(index)) {
      return NextResponse.json({ error: "index required" }, { status: 400 });
    }
    const { end } = await getStartEnd(ENV.SERIES, BigInt(index));
    const lockTs = Number(end);
    const now = Math.floor(Date.now()/1000);
    if (now < lockTs + DELAY_SEC) {
      return NextResponse.json({ error: "too_early", lockTs, delaySec: DELAY_SEC }, { status: 409 });
    }
    const prizeRaw = await getPrizePool(ENV.SERIES, BigInt(index));
    const outcome = await getOutcomeView(ENV.SERIES, BigInt(index));
    if (!outcome.exists || outcome.lockedRaw === 0n) {
      return NextResponse.json({ error: "lock_missing", delaySec: DELAY_SEC }, { status: 409 });
    }
    let locked_price_usd = toDecimalString(outcome.lockedRaw, ENV.ORACLE_DECIMALS);
    // pad/right-truncate to ENV.ORACLE_DECIMALS so you get e.g. 0.0013265000
    {
      const pad = Math.max(0, ENV.ORACLE_DECIMALS);
      const [w, f = ""] = locked_price_usd.split(".");
      locked_price_usd = `${w}.${(f + "0".repeat(pad)).slice(0, pad)}`;
    }
    const totals = await getMarketTotals(ENV.SERIES, BigInt(index));
    let up = totals.up ?? 0n, down = totals.down ?? 0n, total = up + down;

    // if pool is empty, still store locked price; prize pool = 0
    if (prizeRaw <= 0n) {
      up = 0n; down = 0n; total = 0n;
    }
    const prize_pool_token = toDecimalString(total, 8);
    function ratioTo2dp(numer: bigint, denom: bigint): string {
      if (denom === 0n) return "—";
      const scaled = (numer * 1000n) / denom;
      const rounded = (scaled + 5n) / 10n;
      const int = rounded / 100n;
      const frac = (rounded % 100n).toString().padStart(2, "0");
      return `${int}.${frac}x`;
    }
    const payout_up_x = up === 0n ? null : ratioTo2dp(total, up).replace("x", "");
    const payout_down_x = down === 0n ? null : ratioTo2dp(total, down).replace("x", "");
    const db = supabaseAdmin();
    const { data: existing, error: selErr } = await db
      .from("rounds")
      .select("finalized, locked_price_usd")
      .eq("pair", pair)
      .eq("round_number", index)
      .maybeSingle();
    if (selErr) throw selErr;
    if (existing?.finalized) {
      return NextResponse.json({ ok: true, alreadyFinalized: true });
    }
    if (existing?.locked_price_usd) {
      return NextResponse.json({ ok: true, alreadyLocked: true });
    }
    const payload = {
      pair,
      round_number: index,
      prize_pool_token,
      locked_price_usd,
      payout_up_x,
      payout_down_x,
      locked_captured_at: new Date().toISOString(),
      finalized: false,
    };
    if (!existing) {
      const { error: insErr } = await db.from("rounds").insert(payload);
      if (insErr) throw insErr;
    } else {
      const { error: updErr } = await db
        .from("rounds")
        .update(payload)
        .eq("pair", pair)
        .eq("round_number", index);
      if (updErr) throw updErr;
    }
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error("[ingest/lock] failed:", e);
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}