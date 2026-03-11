// app/api/markets/totals/route.ts
import { NextResponse } from "next/server";
import { getMarketTotals, ENV } from "@/lib/supra-rpc";

const CACHE_HEADERS = { "Cache-Control": "s-maxage=5, stale-while-revalidate=25" };

// in-memory coalescing (see status route)
let _totalsCache: Record<number, { at: number; body: any }> = {};
let _totalsInFlight: Record<number, Promise<void>> = {};
const TTL_MS = 5000;

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const indexStr = searchParams.get("index");
    const index = Number(indexStr);
    if (!Number.isFinite(index)) {
      return NextResponse.json({ error: "index required" }, { status: 400 });
    }

    // 1) Serve warm cache if fresh
    const hit = _totalsCache[index];
    if (hit && (Date.now() - hit.at) < TTL_MS) {
      return NextResponse.json(hit.body, { headers: CACHE_HEADERS });
    }

    // 2) Coalesce concurrent fetches by index
    if (_totalsInFlight[index]) {
      await _totalsInFlight[index];
      return NextResponse.json(_totalsCache[index].body, { headers: CACHE_HEADERS });
    }

    // 3) Start single in-flight for this index
    _totalsInFlight[index] = (async () => {
      const t = await getMarketTotals(ENV.SERIES, BigInt(index));
      const body = {
        index,
        upRaw: (t.up ?? 0n).toString(),
        downRaw: (t.down ?? 0n).toString(),
        totalRaw: ((t.up ?? 0n) + (t.down ?? 0n)).toString(),
      };
      _totalsCache[index] = { at: Date.now(), body };
    })();

    try {
      await _totalsInFlight[index];
      return NextResponse.json(_totalsCache[index].body, { headers: CACHE_HEADERS });
    } finally {
      delete _totalsInFlight[index];
    }
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}