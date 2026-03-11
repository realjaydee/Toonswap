// app/hooks/useLockedSnapshot.ts
import useSWR, { SWRConfiguration } from "swr";
import useSWRImmutable from "swr/immutable";

export type LockedSnap = {
  index: number;
  locked_price_usd: string | null;
  prize_pool_token: string | null;
  prize_pool_raw: string; // 8dp quants string
  payout_up_x: string | null;    // e.g. "1.37"
  payout_down_x: string | null;  // e.g. "2.11"
  finalized: boolean;
  winning_side?: "up" | "down" | "tie" | null;
};

type Opts = {
  /** If true, never auto-revalidate (freeze historical rows). */
  immutable?: boolean;
  /**
   * Optional fetcher. If you pass your swrJson here, the hook will use it.
   * Falls back to a local "throwing" fetcher so SWR keeps previous data.
   */
  fetcher?: (url: string) => Promise<any>;
  /** Optional extra SWR config overrides. */
  config?: SWRConfiguration<LockedSnap>;
};

// Local SWR-safe JSON fetcher that throws on non-2xx.
// This keeps previousData intact on errors if no fetcher is provided.
async function defaultSWRJson(url: string) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    const err: any = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    err.url = url;
    try { err.body = await res.text(); } catch {}
    throw err;
  }
  return res.json();
}

export function useLockedSnapshot(
  pair: string,
  index?: number | null,
  opts?: Opts
) {
  const key =
    index != null ? `/api/rounds/locked?pair=${pair}&index=${index}` : null;

  const fetcher = (url: string) =>
    (opts?.fetcher ?? defaultSWRJson)(url);

  const baseCfg: SWRConfiguration<LockedSnap> = {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    shouldRetryOnError: true,
    refreshInterval: 0,
    keepPreviousData: true,
    ...(opts?.config || {}),
  };

  return opts?.immutable
    ? useSWRImmutable<LockedSnap>(key, fetcher, baseCfg)
    : useSWR<LockedSnap>(key, fetcher, { ...baseCfg, dedupingInterval: 2000 });
}

// --- FINAL SNAPSHOT (poll-until-ready, then freeze) --------------------------
export function useFinalSnapshot(
  pair: string,
  index?: number | null,
  refreshMs: number = 3000 // Increased from 1500 to 3000
) {
  const key = index != null ? `/api/rounds/final?pair=${pair}&index=${index}` : null;
  
  return useSWR(key, defaultSWRJson, {
    keepPreviousData: true,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    dedupingInterval: 2000, // Increased deduping
    errorRetryInterval: refreshMs,
    errorRetryCount: 20, // Reduced retry count
    
    // Only refresh if we don't have complete data
    refreshInterval: (data: any) => {
      const hasFinal = !!(data && (data.final_price_usd ?? data.price_usd ?? data.final_price));
      const hasWinner = !!data?.winning_side;
      
      // If we have complete data, stop polling entirely
      if (hasFinal && hasWinner) {
        return 0; // Stop polling
      }
      
      // If we have partial data but it's been more than 30 seconds, poll slowly
      if (hasFinal || hasWinner) {
        return 10000; // Poll every 10 seconds if we have partial data
      }
      
      // No data yet, poll more frequently
      return refreshMs;
    },
  });
}