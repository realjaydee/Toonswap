//app/hooks/prediction.ts
"use client";

import { useEffect, useMemo, useState, useRef } from "react";
import { ENV, getCurrentIndex, getSupraBalance, getMarketTotals, getPrizePool, getSeriesConfig, getStartEnd, getUnclaimed, getUserClaimable, getStakeByAddress, getResolutionView } from "@/lib/supra-rpc";
import { fromBase } from "@/lib/units";
import useSWR from "swr";

// jitter helper for polling (spreads load a bit)
const jitter = (ms: number) => Math.round(ms * (0.85 + Math.random() * 0.3));

function useInterval(callback: () => void, ms: number, deps: any[] = []) {
  const saved = useRef(callback);
  useEffect(() => { saved.current = callback; }, [callback]);
  useEffect(() => {
    const id = setInterval(() => saved.current(), ms);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, ...deps]);
}

/** One-time series init + refresh every 30s in case admin updates */
export function useSeries() {
  const [cfg, setCfg] = useState<Awaited<ReturnType<typeof getSeriesConfig>> | null>(null);
  useEffect(() => {
    getSeriesConfig(ENV.SERIES).then(setCfg).catch(console.error);
  }, []);
  useInterval(() => { getSeriesConfig(ENV.SERIES).then(setCfg).catch(() => {}); }, 30_000, []);
  return cfg;
}

/** Current index (poll 1s) */
export function useCurrentIndex() {
  const [idx, setIdx] = useState<bigint>(0n);
  useEffect(() => { getCurrentIndex().then(setIdx).catch(console.error); }, []);
  useInterval(() => { getCurrentIndex().then(setIdx).catch(() => {}); }, jitter(1200), []);
  return idx;
}

/** Start/end + countdowns for an index (poll 1s) */
export function useClock(idx: bigint) {
  const [se, setSe] = useState<{start: bigint, end: bigint} | null>(null);
  useEffect(() => {
    if (idx < 0n) return;
    getStartEnd(ENV.SERIES, idx).then(setSe).catch(console.error);
  }, [idx]);

  const [now, setNow] = useState<number>(Math.floor(Date.now()/1000));
  useInterval(() => setNow(Math.floor(Date.now()/1000)), 1000, []);

  const closingIn = useMemo(() => {
    if (!se) return 0;
    const left = Number(se.end) - now;
    return left > 0 ? left : 0;
  }, [se, now]);

  return { start: se?.start ?? 0n, end: se?.end ?? 0n, now, closingIn };
}

/** Totals + multipliers (poll 1s) */
export function useTotals(idx: bigint) {
  const [t, setT] = useState<{up: bigint, down: bigint, total: bigint}>({ up: 0n, down: 0n, total: 0n });
  useEffect(() => {
    if (idx < 0n) return;
    getMarketTotals(ENV.SERIES, idx).then(setT).catch(console.error);
  }, [idx]);
  useInterval(() => {
    if (idx < 0n) return;
    getMarketTotals(ENV.SERIES, idx).then(setT).catch(() => {});
  }, jitter(1200), [idx]);

  const upMult = useMemo(() => {
    const den = t.up === 0n ? 1n : t.up;
    return Number(t.total) / Number(den || 1n);
  }, [t]);
  const downMult = useMemo(() => {
    const den = t.down === 0n ? 1n : t.down;
    return Number(t.total) / Number(den || 1n);
  }, [t]);

  return { ...t, upMult, downMult };
}

/** Prize pool (poll 1s) */
export function usePrizePool(idx: bigint) {
  const [pool, setPool] = useState<bigint>(0n);
  useEffect(() => {
    if (idx < 0n) return;
    getPrizePool(ENV.SERIES, idx).then(setPool).catch(console.error);
  }, [idx]);
  useInterval(() => {
    if (idx < 0n) return;
    getPrizePool(ENV.SERIES, idx).then(setPool).catch(() => {});
  }, jitter(1200), [idx]);
  return pool;
}

/** User FA balance (poll 5s) */
export function useUserBalance(address?: string | null) {
  const [bal, setBal] = useState<bigint>(0n);
  useEffect(() => {
    if (!address) { setBal(0n); return; }
    getSupraBalance(address).then(setBal).catch(() => setBal(0n));
  }, [address]);
  useInterval(() => {
    if (!address) return;
    getSupraBalance(address).then(setBal).catch(() => {});
  }, jitter(5500), [address]);
  return bal;
}

/** Unclaimed idxs + per-idx claimable (poll 5s) */
export function useUnclaimed(series: string, user?: string | null) {
  const [idxs, setIdxs] = useState<bigint[]>([]);
  const [byIdx, setByIdx] = useState<Record<string, string>>({}); // idx -> human "123.45"

  useEffect(() => {
    if (!user) { setIdxs([]); setByIdx({}); return; }
    getUnclaimed(series, user).then(setIdxs).catch(() => setIdxs([]));
  }, [series, user]);

  useInterval(() => {
    if (!user) return;
    getUnclaimed(series, user).then(setIdxs).catch(() => {});
  }, jitter(5500), [series, user]);

  useEffect(() => {
    if (!user || idxs.length === 0) { setByIdx({}); return; }
    (async () => {
      const entries = await Promise.all(
        idxs.map(async (i) => {
          const amt = await getUserClaimable(series, i, user);
          return [i.toString(), fromBase(amt, 2)] as const;
        })
      );
      setByIdx(Object.fromEntries(entries));
    })();
  }, [series, user, idxs.join(",")]);

  return { idxs, byIdx };
}

const json = (u: string) => fetch(u, { cache: "no-store" }).then(r => r.json());

export function useLivePrice(pair = "supra_usdt", refreshMs = 1500) {
  const { data } = useSWR<{ price: number }>(
    `/api/supra/latest?pair=${encodeURIComponent(pair)}`,
    json,
    { refreshInterval: refreshMs, revalidateOnFocus: true }
  );
  return Number(data?.price || 0);
}

// === NEW: per-user stake for a given round (poll 1s) ===
export function useStake(series: string, idx: bigint, user?: string | null) {
  const [st, setSt] = useState<{ up: bigint; down: bigint } | null>(null);

  useEffect(() => {
    if (!user || idx < 0n) { setSt(null); return; }
    getStakeByAddress(series, idx, user)
      .then(setSt)
      .catch(() => setSt(null));
  }, [series, user, idx.toString()]);

  useInterval(() => {
    if (!user || idx < 0n) return;
    getStakeByAddress(series, idx, user)
      .then(setSt)
      .catch(() => {});
  }, jitter(1200), [series, user, idx.toString()]);

  return st;
}

// === NEW: finished round summary (poll 5s) ===
// Returns lockedPrice/finalPrice via your oracle, plus totals and prize pool.
// We consider the round resolved once "end(idx+1)" has passed.
export function useRound(series: string, idx: bigint) {
  const [data, setData] = useState<{
    lockedPrice: number | null;
    finalPrice: number | null;
    prizePool: bigint;
    up: bigint;
    down: bigint;
    total: bigint;
    resolved: boolean;
  } | null>(null);

  async function fetchOnce() {
    if (idx < 0n) { setData(null); return; }
    const [se, totals, prize, resolution] = await Promise.all([
      getStartEnd(series, idx),
      getMarketTotals(series, idx),
      getPrizePool(series, idx),
      getResolutionView(series, idx),
    ]);
    const dec = ENV.ORACLE_DECIMALS;
    const lockedPrice = resolution.lockedRaw > 0n ? Number(resolution.lockedRaw) / (10 ** dec) : null;
    const finalPrice = resolution.finalRaw > 0n ? Number(resolution.finalRaw) / (10 ** dec) : null;
    const now = Math.floor(Date.now() / 1000);
    const resolved = resolution.resolved && now >= Number(se.end);
    setData({
      lockedPrice,
      finalPrice,
      prizePool: prize ?? 0n,
      up: totals?.up ?? 0n,
      down: totals?.down ?? 0n,
      total: totals?.total ?? 0n,
      resolved,
    });
  }

  useEffect(() => { fetchOnce().catch(() => {}); }, [series, idx.toString()]);
  useInterval(() => { fetchOnce().catch(() => {}); }, jitter(6000), [series, idx.toString()]);

  return data;
}