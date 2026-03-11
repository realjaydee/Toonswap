// app/api/ingest/finalize/route.ts
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { ENV, getResolutionView, getStartEnd } from "@/lib/supra-rpc";

const DELAY_SEC = 6;

function toDecimalString(raw: bigint, decimals: number): string {
  const d = Math.max(0, Math.abs(decimals));
  const s = raw.toString();
  if (d === 0) return s;
  const neg = s.startsWith("-");
  const ns = neg ? s.slice(1) : s;
  const needPad = d - ns.length;
  const whole = needPad >= 0 ? "0" : ns.slice(0, -d);
  const frac = (needPad > 0 ? "0".repeat(needPad) + ns : ns.slice(-d)).padEnd(d, "0");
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

    // Delay gate
    const { end } = await getStartEnd(ENV.SERIES, BigInt(index));
    const closeTs = Number(end) + Number(ENV.OPEN_SEC);
    const now = Math.floor(Date.now() / 1000);
    if (now < closeTs + DELAY_SEC) {
      return NextResponse.json(
        { error: "too_early", closeTs, delaySec: DELAY_SEC },
        { status: 409 }
      );
    }

    const db = supabaseAdmin();

    // Must already have a row (created at lock time); otherwise do not post
    const { data: existing, error: selErr } = await db
      .from("rounds")
      .select("finalized, locked_price_usd")
      .eq("pair", pair)
      .eq("round_number", index)
      .maybeSingle();
    if (selErr) throw selErr;

    if (!existing) {
      // explicit: row must exist; do nothing if missing
      return NextResponse.json(
        { error: "round_missing", pair, index },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (existing.finalized) {
      return NextResponse.json(
        { ok: true, index, alreadyFinalized: true },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    // Only finalize if a lock was captured previously
    if (!existing.locked_price_usd) {
      return NextResponse.json(
        { error: "lock_missing" },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Fetch resolution (no prize-pool checks anymore)
    const resolution = await getResolutionView(ENV.SERIES, BigInt(index));
    if (!resolution.exists || !resolution.resolved) {
      return NextResponse.json(
        { error: "final_missing_not_due_yet" },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Format prices to fixed decimals
    const dec = ENV.ORACLE_DECIMALS;

    const rawFinal = resolution.finalRaw;
    let final_price_usd = toDecimalString(rawFinal, dec);
    {
      const pad = Math.max(0, dec);
      const [w, f = ""] = final_price_usd.split(".");
      final_price_usd = `${w}.${(f + "0".repeat(pad)).slice(0, pad)}`;
    }

    const rawLocked = resolution.lockedRaw;
    let locked_price_usd = toDecimalString(rawLocked, dec);
    {
      const pad = Math.max(0, dec);
      const [w, f = ""] = locked_price_usd.split(".");
      locked_price_usd = `${w}.${(f + "0".repeat(pad)).slice(0, pad)}`;
    }

    const winning_side: "up" | "down" | "tie" =
      resolution.tie ? "tie" : (resolution.upWon ? "up" : "down");

    const payload = {
      locked_price_usd, // keep in case not set
      final_price_usd,
      winning_side,
      finalized: true,
      finalized_at: new Date().toISOString(),
    };

    // Update only if the existing row is not finalized
    const { error: updErr } = await db
      .from("rounds")
      .update(payload)
      .eq("pair", pair)
      .eq("round_number", index)
      .eq("finalized", false);
    if (updErr) throw updErr;

    return NextResponse.json(
      { ok: true, index, winning_side },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e: any) {
    return NextResponse.json(
      { error: String(e?.message || e) },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}