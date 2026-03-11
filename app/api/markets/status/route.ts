// app/api/markets/status/route.ts
import { NextResponse } from "next/server";
import { safeJson } from "@/lib/safeJson";

const RPC = "https://rpc-mainnet.supra.com/rpc/v2/view";
const CACHE_HEADERS = { "Cache-Control": "s-maxage=3, stale-while-revalidate=27" };

// Read these from .env.local
const PKG = process.env.NEXT_PUBLIC_PKG!;
const SERIES = process.env.NEXT_PUBLIC_SERIES!;
// simple in-memory instance cache (per runtime instance)
let _statusCache: { at: number; body: any } | null = null;
let _statusInFlight: Promise<void> | null = null;
const TTL_MS = 3000;

async function supraView(fn: string, args: unknown[]) {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ function: fn, type_arguments: [], arguments: args }),
    cache: "no-store",
  });
  // ← this throws a helpful error if body is empty or not JSON
  const j = await safeJson(r, `rpc view: ${fn}`);
  return j?.result;
}

async function supraViewSafe(fn: string, args: unknown[]) {
  try {
    return await supraView(fn, args);
  } catch (e) {
    console.warn("[markets/status] supraViewSafe failed:", fn, String(e));
    return null;
  }
}

export async function GET() {
  try {
    // 1) Serve warm cache if still fresh
    if (_statusCache && (Date.now() - _statusCache.at) < TTL_MS) {
      return NextResponse.json(_statusCache.body, { headers: CACHE_HEADERS });
    }

    // 2) If a fetch is already running, wait for it and serve the warmed cache
    if (_statusInFlight) {
      await _statusInFlight;
      return NextResponse.json(_statusCache!.body, { headers: CACHE_HEADERS });
    }

    // 3) Start a single in-flight fetch that everyone else will await
    _statusInFlight = (async () => {
      if (!PKG || !SERIES) {
        throw new Error("Missing NEXT_PUBLIC_PKG or NEXT_PUBLIC_SERIES");
      }

      // current_market_index(series) -> u64 (string in JSON)
      const curRes = await supraView(`${PKG}::crypto_market::current_market_index`, [SERIES]);
      const nextIndex = Number(curRes?.[0]);
      if (!Number.isFinite(nextIndex)) {
        throw new Error("Bad current index");
      }

      const activeIndex = Math.max(0, nextIndex - 1);
      const ended = [activeIndex - 1, activeIndex - 2, activeIndex - 3].filter((n) => n >= 0);
      const later = [nextIndex + 1, nextIndex + 2, nextIndex + 3];

      // Times for "Next" & "Active" — tolerate timeouts
      const nextStartEnd = await supraViewSafe(`${PKG}::crypto_market::start_end`, [SERIES, String(nextIndex)]);
      const activeNextStartEnd = await supraViewSafe(`${PKG}::crypto_market::start_end`, [SERIES, String(activeIndex + 1)]);

      const nextClosesAt = Number(nextStartEnd?.[1]);
      const activeResultsAt = Number(activeNextStartEnd?.[1]);
      const now = Math.floor(Date.now() / 1000);
      const timestamps =
        Number.isFinite(nextClosesAt) && Number.isFinite(activeResultsAt)
          ? { now, nextClosesAt, activeResultsAt }
          : null;

      // Pools/TVL — tolerate timeouts
      const mtActive = await supraViewSafe(`${PKG}::crypto_market::market_totals`, [SERIES, String(activeIndex)]);
      const mtNext   = await supraViewSafe(`${PKG}::crypto_market::market_totals`, [SERIES, String(nextIndex)]);

      const activeTotals = {
        up: Number(mtActive?.[0] ?? 0),
        down: Number(mtActive?.[1] ?? 0),
        total: Number(mtActive?.[2] ?? 0),
      };
      const nextTotals = {
        up: Number(mtNext?.[0] ?? 0),
        down: Number(mtNext?.[1] ?? 0),
        total: Number(mtNext?.[2] ?? 0),
      };

      // Later starts — tolerate timeouts per-item
      const laterStartEnds = await Promise.all(
        later.map((i) => supraViewSafe(`${PKG}::crypto_market::start_end`, [SERIES, String(i)]))
      );
      const laterStartsByIndex: Record<string, number> = {};
      later.forEach((i, k) => {
        const startAt = Number(laterStartEnds[k]?.[0]);
        if (Number.isFinite(startAt)) laterStartsByIndex[String(i)] = startAt;
      });

      const payload = {
        nextIndex, activeIndex, ended, later, timestamps,
        pools: { active: activeTotals, next: nextTotals },
        laterStartsByIndex,
        degraded: timestamps === null,
      };
      _statusCache = { at: Date.now(), body: payload };
    })();

    try {
      await _statusInFlight;
      return NextResponse.json(_statusCache!.body, { headers: CACHE_HEADERS });
    } finally {
      _statusInFlight = null;
    }
  } catch (err: any) {
    console.error("[markets/status] failed:", err);
    return NextResponse.json({ error: String(err?.message || err) }, { status: 502 });
  }
}