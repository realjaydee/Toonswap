// app/api/markets/seriesconfig/route.ts
import { NextResponse } from "next/server";
import { getSeriesConfig, ENV } from "@/lib/supra-rpc";

export async function GET() {
  try {
    const cfg = await getSeriesConfig(ENV.SERIES);
    return NextResponse.json({
      minBetRaw: cfg.minBet.toString(),
      feeBps: cfg.feeBps,
      openSec: Number(cfg.openSec),
      pairId: cfg.pairId,
      firstTs: Number(cfg.firstTs),
    });
  } catch (e: any) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}