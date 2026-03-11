// app/api/supra/latest/route.ts
import { NextResponse } from "next/server";

const CACHE_HEADERS = { "Cache-Control": "s-maxage=5, stale-while-revalidate=25" };
let _latestCache: Record<string, { at: number; body: any }> = {};
let _latestInFlight: Record<string, Promise<void>> = {};
const TTL_MS = 5000;

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const pair = (searchParams.get("pair") ?? "supra_usdt").toLowerCase();

    // 1) Serve warm cache if still fresh
    const hit = _latestCache[pair];
    if (hit && (Date.now() - hit.at) < TTL_MS) {
      return NextResponse.json(hit.body, { headers: CACHE_HEADERS });
    }

    const apiKey = process.env.SUPRA_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: "Missing SUPRA_API_KEY" }, { status: 500 });
    }

    // 2) Coalesce concurrent fetches for the same pair
    if (_latestInFlight[pair]) {
      await _latestInFlight[pair];
      return NextResponse.json(_latestCache[pair].body, { headers: CACHE_HEADERS });
    }

    // 3) Start single in-flight fetch for this pair
    _latestInFlight[pair] = (async () => {
      const upstream = await fetch(
        `https://prod-kline-rest.supra.com/latest?trading_pair=${encodeURIComponent(pair)}`,
        { headers: { "x-api-key": apiKey }, cache: "no-store" }
      );

      const text = await upstream.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch {
        console.error("Supra upstream not JSON:", text);
        // Cache a null price briefly to coalesce repeated failures
        _latestCache[pair] = { at: Date.now(), body: { price: null } };
        return;
      }

      const raw =
        data?.currentPrice ??
        data?.price ??
        data?.data?.currentPrice ??
        (Array.isArray(data?.instruments) ? data.instruments[0]?.currentPrice : undefined);

      const price = Number(raw);
      const body = Number.isFinite(price) ? { price } : { price: null };
      if (!Number.isFinite(price)) {
        console.error("Supra missing/invalid price:", data);
      }

      _latestCache[pair] = { at: Date.now(), body };
    })();

    try {
      await _latestInFlight[pair];
      return NextResponse.json(_latestCache[pair].body, { headers: CACHE_HEADERS });
    } finally {
      delete _latestInFlight[pair];
    }
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 502 });
  }
}