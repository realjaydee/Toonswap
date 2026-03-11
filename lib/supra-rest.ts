// app/lib/supra-rest.ts
const BASE = process.env.SUPRA_REST_BASE!;
const KEY  = process.env.SUPRA_API_KEY!;

type LatestInstrument = {
  tradingPairs: string;
  currentPrice: string;
  timestamp: string | number;
};

function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit = {}, timeoutMs = 3500) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(input, { ...init, signal: ctrl.signal }).finally(() => clearTimeout(id));
}

// --------- Latest (kept) ---------
export async function supraLatest(pair: string) {
  const url = `${BASE}/latest?trading_pair=${encodeURIComponent(pair)}`;
  const res = await fetchWithTimeout(url, {
    headers: { "x-api-key": KEY },
    cache: "no-store",
  }, 3500);

  if (!res.ok) throw new Error(`Supra latest failed: ${res.status}`);
  const json = await res.json();

  // Normalize common shapes
  const row: LatestInstrument | undefined =
    Array.isArray(json?.instruments) ? json.instruments[0] : undefined;

  const priceRaw =
    json?.currentPrice ??
    json?.price ??
    row?.currentPrice;

  const tsRaw =
    json?.timestamp ??
    row?.timestamp;

  return {
    pair: (json?.pair ?? row?.tradingPairs ?? pair) as string,
    price: Number(priceRaw),
    ts: Number(tsRaw),
  };
}

// ---------- Helpers for history ----------
function extractPoints(json: any): Array<{ ts: number; price: number }> {
  const candidates =
    json?.candles ?? json?.points ?? json?.data ?? json?.klines ?? json?.kline ?? json?.prices ?? [];

  const arr = Array.isArray(candidates) ? candidates : [];

  return arr
    .map((r: any) => {
      const ts =
        Number(r.timestamp ?? r.ts ?? r.time ?? r.t ?? (Array.isArray(r) ? r[0] : NaN));
      const price =
        Number(
          r.price ??
          r.close ??
          r.c ??
          (Array.isArray(r) ? r[1] : NaN)
        );
      return { ts, price };
    })
    .filter(p => Number.isFinite(p.ts) && Number.isFinite(p.price));
}

async function tryHistoryURL(url: string) {
  const res = await fetchWithTimeout(url, {
    headers: { "x-api-key": KEY },
    cache: "no-store",
  }, 3500);
  if (!res.ok) return null; // don’t throw—let caller try alternates
  const json = await res.json();
  const pts = extractPoints(json);
  return pts;
}

/**
 * Get last price **at or before** targetTs (seconds) for UI display.
 * We try several URL shapes + windows, then fall back to latest (only if latest.ts <= targetTs).
 */
export async function supraPriceAtOrBefore(pair: string, targetTsSec: number) {
  const nowSec = Math.floor(Date.now() / 1000);

  // If asking for a time near-now or in the future, just use latest immediately.
  // (Latest is guaranteed <= target for any future target.)
  if (targetTsSec >= nowSec - 5) {
    try {
      const latest = await supraLatest(pair);
      if (Number.isFinite(latest.price)) {
        return { price: latest.price, ts: Number.isFinite(latest.ts) ? latest.ts : nowSec };
      }
    } catch { /* ignore and continue to history probe */ }
  }

  // Hard deadline so this never blocks the route > ~4s
  const DEADLINE_MS = 4000;
  const deadline = Date.now() + DEADLINE_MS;

  const windows = [120, 900]; // fewer, wider passes
  const urlPatterns = [
    (from: number, to: number) =>
      `${BASE}/history?trading_pair=${encodeURIComponent(pair)}&from_ts=${from}&to_ts=${to}&resolution=1s`,
    (from: number, to: number) =>
      `${BASE}/candles?trading_pair=${encodeURIComponent(pair)}&from_ts=${from}&to_ts=${to}&resolution=1s`,
  ];

  for (const lookbackSec of windows) {
    const from = targetTsSec - lookbackSec;

    for (const build of urlPatterns) {
      if (Date.now() > deadline) break;

      try {
        const url = build(from, targetTsSec);
        const pts = await tryHistoryURL(url);
        if (!pts || pts.length === 0) continue;

        const last = pts
          .filter(p => p.ts <= targetTsSec)
          .sort((a, b) => b.ts - a.ts)[0];

        if (last && Number.isFinite(last.price)) {
          return { price: last.price, ts: last.ts };
        }
      } catch { /* try next pattern/window */ }
    }
  }

  // Final fallback: latest, but only if it's not *after* the target
  try {
    const latest = await supraLatest(pair);
    if (
      Number.isFinite(latest.price) &&
      (!Number.isFinite(latest.ts) || latest.ts <= targetTsSec)
    ) {
      return { price: latest.price, ts: Number.isFinite(latest.ts) ? latest.ts : nowSec };
    }
  } catch { /* ignore */ }

  // Still nothing: signal "no data yet"
  return null;
}