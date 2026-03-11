// app/api/supra/at-or-before/route.ts
import { NextResponse } from "next/server";

const NEAR_NOW_SEC = 5 * 60; // treat <= 5 minutes old as "now"

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const pair = (searchParams.get("pair") ?? "supra_usdt").toLowerCase();
  const tsStr = searchParams.get("ts");

  if (!tsStr) {
    return NextResponse.json({ error: "Missing ts" }, { status: 400 });
  }

  const ts = Number(tsStr);
  if (!Number.isFinite(ts) || ts <= 0) {
    return NextResponse.json({ error: "Bad ts" }, { status: 400 });
  }

  const now = Math.floor(Date.now() / 1000);
  const age = Math.max(0, now - ts);

  // Close to now? Defer to "latest" (keeps things snappy and avoids extra infra).
  if (age <= NEAR_NOW_SEC) {
    const r = await fetch(`/api/supra/latest?pair=${encodeURIComponent(pair)}`, { cache: "no-store" });
    const j = await r.json();
    return NextResponse.json({ price: Number(j?.price ?? 0) || 0, tsActual: now });
  }

  // Historical lookups not wired in this build. Return null so callers can degrade gracefully.
  // TODO: replace with your historical price fetch once you finalize the upstream.
  return NextResponse.json({ price: null, tsActual: ts });
}