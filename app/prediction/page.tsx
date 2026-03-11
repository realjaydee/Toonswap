//app/prediction/page.tsx
"use client"

import { useState, useMemo, useLayoutEffect, useRef, useEffect, useCallback } from "react"
import { Button } from "@/components/ui/button"
import { Clock, ChevronDown, HelpCircleIcon, ChevronLeft, ChevronRight, ArrowUp, ArrowDown, ArrowLeft, RotateCcw } from "lucide-react"
import { AnimatePresence, motion } from "framer-motion"
import { useWallet } from "@/app/providers";
import { placeBetTx, toQuantsBigint, claimRoundTx } from "@/lib/tx";
import { SupraClient, TransactionStatus } from "supra-l1-sdk";
import {
  ENV,
  getUnclaimed,
  getHistoryLatest,
  type HistoryDTO,
} from "@/lib/supra-rpc";
import { getRoundIndexFromHistory } from "@/lib/rounds";
import useSWR, { mutate } from "swr";
import { SWRConfig } from "swr";
import { useLockedSnapshot, useFinalSnapshot } from "@/hooks/useLockedSnapshot";
import dynamic from 'next/dynamic'
import { useToast } from "@/components/ui/use-toast";
import { ToastAction } from "@/components/ui/toast";

// ----- refresh cadence (single-shot hydrations) -----
const FIRST_HYDRATE_DELAY_MS = 10_000; // initial wait on arrival/reload
const POST_ADVANCE_DELAY_MS  = 10_000; // wait after timer hits 0 / cards advance
// ----------------------------------------------------

// --- debug helpers (turn off by setting DEBUG=false) ---
const DEBUG = true;
const dbg = (...args: any[]) => {
  if (typeof window !== "undefined" && DEBUG) console.log("[prediction]", ...args);
};
const warn = (...args: any[]) => {
  if (typeof window !== "undefined") console.warn("[prediction]", ...args);
};

const json = (url: string) => fetch(url).then(r => r.json());

const TVSupraChart = dynamic(() => import('@/components/Chart'), { ssr: false })

// ---- Unified API key builder (one source of truth) ----
const API = {
  status:        () => `/api/markets/status`,
  seriesConfig:  () => `/api/markets/seriesconfig`,
  supraLatest:   () => `/api/supra/latest?pair=supra_usdt`,
  totals:        (i: number) => `/api/markets/totals?index=${i}`,
  stake:         (i: number, addr: string) => `/api/markets/stake?index=${i}&addr=${addr}`,
  locked:        (i: number) => `/api/rounds/locked?pair=supra_usdt&index=${i}`,
  final:         (i: number) => `/api/rounds/final?pair=supra_usdt&index=${i}`,
  ingestLock:    (i: number) => `/api/ingest/lock?index=${i}`,
  ingestFinalize:(i: number) => `/api/ingest/finalize?index=${i}`,
  volume: (q?: { pkg?: string; scope?: string; hours?: number }) => {
    const p = new URLSearchParams();
    if (q?.pkg)   p.set("pkg", q.pkg);
    if (q?.scope) p.set("scope", q.scope);
    if (q?.hours) p.set("hours", String(q.hours));
    const qs = p.toString();
    return `/api/volume${qs ? `?${qs}` : ""}`;
  },
};

// Lowercase the wallet for stable SWR keys
const addrKey = (a?: string | null) => (a ?? "").toLowerCase();

// ---- Idempotent lock-ingest helper (dedup + cooldown) ----
const LOCK_POST_TTL_MS = 30_000; // keep a result for 30s to avoid stampede
const _lockPostMemo = new Map<number, { until: number; p: Promise<Response> }>();

function idemKeyFor(index: number) {
  // stable per series + round; backend can dedupe if it supports the header
  return `${ENV.SERIES}:${index}`;
}

async function postLockIngest(index: number): Promise<Response> {
  const now = Date.now();
  const hit = _lockPostMemo.get(index);
  if (hit && now < hit.until) return hit.p; // reuse in-flight/recent promise

  const p = fetch(API.ingestLock(index), {
    method: "POST",
    cache: "no-store",
    headers: { "Idempotency-Key": idemKeyFor(index) },
  }).finally(() => {
    // keep it cached for a short TTL so concurrent callers don’t flood
    setTimeout(() => _lockPostMemo.delete(index), LOCK_POST_TTL_MS);
  });

  _lockPostMemo.set(index, { until: now + LOCK_POST_TTL_MS, p });
  return p;
}

// --- pause client polling when the browser tab is hidden ---
function usePageVisible() {
  const [visible, setVisible] = useState(
    typeof document === "undefined" ? true : !document.hidden
  );
  useEffect(() => {
    const onVis = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  return visible;
}

function every(ms: number, fn: () => void, jitter = 0.2) {
  let t: any, cancelled = false;
  const kick = async () => {
    if (cancelled) return;
    await fn();
    const wiggle = ms * (1 + (Math.random()*2 - 1) * jitter);
    t = setTimeout(kick, Math.max(500, wiggle));
  };
  t = setTimeout(kick, ms * (1 + Math.random()*jitter));
  return () => { cancelled = true; clearTimeout(t); };
}

function usePageFocused() {
  const [focused, setFocused] = useState(true);
  useEffect(() => {
    const on = () => setFocused(true);
    const off = () => setFocused(false);
    window.addEventListener("focus", on);
    window.addEventListener("blur", off);
    return () => { window.removeEventListener("focus", on); window.removeEventListener("blur", off); };
  }, []);
  return focused;
}

export default function ToonSwapPage() {
  const { toast } = useToast();
  const { connected, chainId, connect, switchToSupraTestnet, address } = useWallet();
  const [activeTab, setActiveTab] = useState<"chart" | "claim">("chart")
  const [nextFlipped, setNextFlipped] = useState(false)
  const [nextDirection, setNextDirection] = useState<"up" | "down">("down")
  const [amountPct, setAmountPct] = useState(30)
  const [seriesCfg, setSeriesCfg] = useState<null | {
    minBetRaw: string;
    feeBps: number;
    openSec: number;
    pairId: number;
    firstTs: number;
  }>(null);
  const MIN_AMOUNT = useMemo(() => 0.0, [seriesCfg]);
  const [amount, setAmount] = useState("")
  const knobLeft = useMemo(() => `calc(${amountPct}% - 10px)`, [amountPct])
  const pageVisible = usePageVisible();
  const pageFocused = usePageFocused();
  // --- cross-tab fanout (one tab polls, all tabs receive) ---
  const bcRef = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const bc = new BroadcastChannel("pp-feed");
    bcRef.current = bc;

    // accept shared status payloads
    bc.onmessage = (e) => {
      const { type, payload } = (e?.data || {}) as any;
      if (type === "status") {
        const j = payload;
        if (j?.nextIndex != null && j?.activeIndex != null) {
          setIdx({ next: j.nextIndex, active: j.activeIndex, ended: j.ended || [], later: j.later || [] });
          setTimes(j.timestamps ?? null);
          setLaterStarts(j.laterStartsByIndex || null);
        }
      }
      if (type === "price" && typeof payload === "number" && Number.isFinite(payload)) {
        setSupraPrice(payload);
      }
    };

    return () => bc.close();
  }, []);
  const nextFrontRef = useRef<HTMLDivElement>(null)
  const nextBackRef = useRef<HTMLDivElement>(null)
  const finalizeInFlight = useRef<Set<number>>(new Set());
  const [showHelp, setShowHelp] = useState(false);
  const helpWrapRef = useRef<HTMLDivElement>(null);
  const [claimableSet, setClaimableSet] = useState<Set<number>>(new Set());
  const [claimedSet, setClaimedSet] = useState<Set<number>>(new Set());
  const [payoutsByIndex, setPayoutsByIndex] = useState<Record<number, { upX: number | null; downX: number | null }>>({});
  const [nextCardHeight, setNextCardHeight] = useState<number | null>(null)
  const [supraPrice, setSupraPrice] = useState<number | null>(null);
  const [laterStarts, setLaterStarts] = useState<Record<string, number> | null>(null);
    // --- Total Volume (keeper snapshot) ---
  const [totalVolumeQuants, setTotalVolumeQuants] = useState<string | null>(null);
  // display helper: format quants -> SUPRA
  const fmtSUPRAfromQuants = (raw: string | null | undefined, max = 2) =>
    raw == null ? "0" : (Number(raw) / 1e8).toLocaleString(undefined, { maximumFractionDigits: max });
  // --- Volume chart state (24h) ---
  type VolPoint = { t: number; supra: number; iso: string };

  const [volPts, setVolPts] = useState<VolPoint[]>([]);
  const [volHover, setVolHover] = useState<{ x: number; y: number; i: number } | null>(null);
  const VOL_VB_W = 100;  // viewBox width
  const VOL_VB_H = 40;   // viewBox height
  const VOL_PAD_T = 4;   // top padding
  const VOL_PAD_B = 4;   // bottom padding
  const VOL_PAD_L = 0;   // left padding (kept 0 to match your static path)
  const VOL_PAD_R = 0;

  // Build scaled SVG points (0..100 x, 0..40 y) from raw points
  function scaleVolumePoints(pts: VolPoint[]) {
    if (!pts.length) return { xy: [] as { x: number; y: number }[], min: 0, max: 1 };
    const t0 = pts[0].t;
    const t1 = pts[pts.length - 1].t || (t0 + 1);
    const vMin = Math.min(...pts.map(p => p.supra));
    const vMax = Math.max(...pts.map(p => p.supra));
    // Avoid divide-by-zero: expand a flat line a little so the path is visible
    const span = Math.max(1e-9, vMax - vMin);
    const innerH = VOL_VB_H - VOL_PAD_T - VOL_PAD_B;
    const innerW = VOL_VB_W - VOL_PAD_L - VOL_PAD_R;

    const xy = pts.map(p => {
      const tx = (p.t - t0) / (t1 - t0 || 1);
      const vx = (p.supra - vMin) / span;
      const x = VOL_PAD_L + tx * innerW;
      const y = VOL_PAD_T + (1 - vx) * innerH; // higher value → smaller y
      return { x, y };
    });

    return { xy, min: vMin, max: vMax };
  }

  // Turn XY points into SVG path strings
  function polylinePath(xy: { x: number; y: number }[]) {
    if (!xy.length) return "";
    let s = `M${xy[0].x.toFixed(2)},${xy[0].y.toFixed(2)}`;
    for (let i = 1; i < xy.length; i++) {
      s += ` L${xy[i].x.toFixed(2)},${xy[i].y.toFixed(2)}`;
    }
    return s;
  }

  function areaPath(xy: { x: number; y: number }[]) {
    if (!xy.length) return "";
    // Close to bottom of chart
    const bottom = VOL_VB_H;
    let s = `M${xy[0].x.toFixed(2)},${bottom} L${xy[0].x.toFixed(2)},${xy[0].y.toFixed(2)}`;
    for (let i = 1; i < xy.length; i++) {
      s += ` L${xy[i].x.toFixed(2)},${xy[i].y.toFixed(2)}`;
    }
    s += ` L${xy[xy.length - 1].x.toFixed(2)},${bottom} Z`;
    return s;
  }

  // Map mouse clientX to nearest point index (works for any spacing)
  function nearestIndexFromMouse(evt: React.MouseEvent<SVGSVGElement>, xy: { x: number; y: number }[]) {
    const rect = (evt.currentTarget as SVGSVGElement).getBoundingClientRect();
    const px = ((evt.clientX - rect.left) / rect.width) * VOL_VB_W;
    // Linear scan is fine for ~24 points; keeps code simple
    let best = 0, bestD = Infinity;
    for (let i = 0; i < xy.length; i++) {
      const d = Math.abs(xy[i].x - px);
      if (d < bestD) { best = i; bestD = d; }
    }
    return best;
  }

  // Add claimed state persistence
  const claimedStorageKey = useMemo(
    () => (address ? `pp_claimed:${ENV.SERIES}:${address}` : null),
    [address]
  );

  useEffect(() => {
    if (!claimedStorageKey) { setClaimedSet(new Set()); return; }
    try {
      const raw = localStorage.getItem(claimedStorageKey);
      const arr = raw ? (JSON.parse(raw) as number[]) : [];
      setClaimedSet(new Set(arr));
    } catch {}
  }, [claimedStorageKey]);

  const persistClaimed = useCallback((next: Set<number>) => {
    if (!claimedStorageKey) return;
    try { localStorage.setItem(claimedStorageKey, JSON.stringify([...next])); } catch {}
  }, [claimedStorageKey]);

  // derived: SUPRA total and USD total (no extra fetches)
  const totalVolumeSUPRA = useMemo(
    () => (totalVolumeQuants != null ? Number(totalVolumeQuants) / 1e8 : 0),
    [totalVolumeQuants]
  );
  const totalVolumeUSD = useMemo(
    () => (supraPrice != null ? totalVolumeSUPRA * supraPrice : null),
    [totalVolumeSUPRA, supraPrice]
  );
  // neat $xx.xx formatter
  const fmtUsd2 = (n: number | null | undefined) =>
    n == null
      ? "$0.00"
      : "$" + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // immutable once captured
  const [lockedByIndex, setLockedByIndex] = useState<Record<number, string | null>>({});
  // live polled ONLY for "next"
  const [poolByIndex, setPoolByIndex] = useState<Record<number, string | null>>({});
  // help dedupe request at the boundary
  const lockingInFlight = useRef<Set<number>>(new Set());
  const ingestNextAllowed = useRef(new Map<number, number>()); // index -> epoch ms (don’t retry before)
  const ingestBackoff     = useRef(new Map<number, number>()); // index -> backoff ms (exp)
  const fmtUsd6 = (n: number | null | undefined) =>
  n == null ? "$0.000000" : "$" + Number(n).toLocaleString(undefined, { maximumFractionDigits: 6, minimumFractionDigits: 6 });
  const toNumberSafe = (v: any): number | null => {
  const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  };
  // USD formatter that always shows 7 decimals; falls back to $0.0000000
  const fmtUsdFixed7 = (v: any): string => {
    const n = toNumberSafe(v);
    return n == null
      ? "$0.0000000"
      : "$" + n.toLocaleString(undefined, { minimumFractionDigits: 7, maximumFractionDigits: 7 });
  };
  const fmtSUPRA = (raw: string | null | undefined) =>
  raw == null ? "0" : (Number(raw) / 1e8).toLocaleString(undefined, { maximumFractionDigits: 2 });

  // --- History pagination & filtering (non-ties only) ---
  const PAGE_SIZE = 5;
  const [page, setPage] = useState(1);

  const [history, setHistory] = useState<HistoryDTO[] | null>(null);
  const [historyErr, setHistoryErr] = useState<string | null>(null);
  const histBuildBusyRef = useRef(false);
  const [histReady, setHistReady] = useState(false); // true after first successful build
  const [histIndices, setHistIndices] = useState<number[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [histError, setHistError] = useState<string | null>(null);
  const warmedFinalRef = useRef<Set<number>>(new Set());
  const lastHistSigRef = useRef<string>("");
  const totalPages  = Math.max(1, Math.ceil(histIndices.length / PAGE_SIZE));
  const pageStart   = (page - 1) * PAGE_SIZE;
  const pageIndices = histIndices.slice(pageStart, pageStart + PAGE_SIZE);
  const [switchMaskOn, setSwitchMaskOn] = useState(false);
  const startMask = useCallback((ms = 15_000) => {
    if (maskTimerRef.current) clearTimeout(maskTimerRef.current);
    setSwitchMaskOn(true);
    maskTimerRef.current = setTimeout(() => setSwitchMaskOn(false), ms);
  }, []);
  const maskTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const goPrev = () => setPage((p) => Math.max(1, p - 1));
  const goNext = () => setPage((p) => Math.min(totalPages, p + 1));

  // remember the previously active index to detect close -> finalize
  const prevActiveRef = useRef<number | null>(null);

  // market totals (per index): { up, down, total } — all in raw quants (u64)
  const [totalsByIndex, setTotalsByIndex] = useState<Record<number, { up: bigint; down: bigint; total: bigint }>>({});

  // has the connected wallet already entered this index? 'up' | 'down'
  const [enteredByIndex, setEnteredByIndex] = useState<Record<number, "up" | "down">>({});

  const DEC = 7; // 👈 change to whatever you want

  // === index / round tracking ===
  const [idx, setIdx] = useState<{
    next: number;
    active: number;
    ended: number[];
    later: number[];
  } | null>(null);

  // --- hydrate helpers (single-shot refresh) ---
  const keyTotals = (i:number) => `/api/markets/totals?index=${i}`;
  const keyLocked = (i:number) => `/api/rounds/locked?pair=supra_usdt&index=${i}`;
  const keyFinal  = (i:number) => `/api/rounds/final?pair=supra_usdt&index=${i}`;

  const hydrateAllOnce = useCallback(async () => {
    try {
      // 1) Read status so we know indices & timestamps
      const res = await fetch(API.status(), { cache: "no-store" });
      const j = await res.json();

      const nextIndex   = Number(j?.nextIndex);
      const activeIndex = Number(j?.activeIndex);
      const endedArr: number[] = Array.isArray(j?.ended) ? j.ended : [];
      const laterArr: number[] = Array.isArray(j?.later) ? j.later : [];

      if (Number.isFinite(nextIndex) && Number.isFinite(activeIndex)) {
        setIdx({ next: nextIndex, active: activeIndex, ended: endedArr, later: laterArr });
        setTimes(j?.timestamps ?? null);
        setLaterStarts(j?.laterStartsByIndex || null);
        bcRef.current?.postMessage({ type: "status", payload: j });
      }

      // 2) Revalidate snapshots/totals for active, next, and last ~12 ended
      const endedToWarm = endedArr.slice(-12);
      const targets = [activeIndex, nextIndex, ...endedToWarm].filter(n => Number.isFinite(n) && n >= 0) as number[];

      await Promise.all([
        ...targets.map(i => mutate(keyLocked(i), undefined, { revalidate: true })),
        ...targets.map(i => mutate(keyFinal(i),  undefined, { revalidate: true })),
        ...targets.map(i => mutate(keyTotals(i), undefined, { revalidate: true })),
      ]);

      // 3) Stake for active/next (if wallet present)
      if (connected && address) {
        await Promise.all(
          [activeIndex, nextIndex]
            .filter(n => Number.isFinite(n))
            .map(i => mutate(API.stake(i, addrKey(address as string)), undefined, { revalidate: true }))
        );
      }

      // 4) History rows (only when History tab open)
      if (connected && address && activeTab === "claim") {
        try {
          const rows = await getHistoryLatest(address as string, 50);
          setHistory(rows);
        } catch {}
      }
    } catch {}
  }, [connected, address, activeTab, mutate]);

  const prevNextRef = useRef<number | null>(null);

  const [times, setTimes] = useState<{
    now: number;
    nextClosesAt: number;
    activeResultsAt: number;
  } | null>(null);

  // Always-fresh status fetch + apply (one place to keep it DRY)
  async function refreshStatusNow() {
    try {
      const res = await fetch(API.status(), { cache: "no-store" });
      const j = await res.json();

      const nextIndex   = Number(j?.nextIndex);
      const activeIndex = Number(j?.activeIndex);
      const endedArr: number[] = Array.isArray(j?.ended) ? j.ended : [];
      const laterArr: number[] = Array.isArray(j?.later) ? j.later : [];

      if (Number.isFinite(nextIndex) && Number.isFinite(activeIndex)) {
        setIdx({ next: nextIndex, active: activeIndex, ended: endedArr, later: laterArr });
        setTimes(j?.timestamps ?? null);
        setLaterStarts(j?.laterStartsByIndex || null);
        bcRef.current?.postMessage({ type: "status", payload: j });
        return { nextIndex, activeIndex };
      }
    } catch {}
    return null;
  }

  // user participation cache
  const [participatedEver, setParticipatedEver] = useState<Set<number>>(new Set());

  // derive activeIndex only AFTER idx exists
  const activeIndex = idx?.active;

  // localStorage key for participation for this wallet
  const storageKey = useMemo(
    () => (address ? `pp_participated:${ENV.SERIES}:${address}` : null),
    [address]
  );

  useEffect(() => {
    startMask(15_000);
  }, [startMask]);

  // close on outside click
  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!helpWrapRef.current) return;
      if (!helpWrapRef.current.contains(e.target as Node)) setShowHelp(false);
    }
    if (showHelp) document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [showHelp]);

  // clear timer on unmount
  useEffect(() => {
    return () => {
      if (maskTimerRef.current) clearTimeout(maskTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!storageKey) { setParticipatedEver(new Set()); return; }
    try {
      const raw = localStorage.getItem(storageKey);
      const arr = raw ? (JSON.parse(raw) as number[]) : [];
      setParticipatedEver(new Set(arr));
    } catch {}
  }, [storageKey]);

  const persistParticipated = useCallback((next: Set<number>) => {
    if (!storageKey) return;
    try { localStorage.setItem(storageKey, JSON.stringify([...next])); } catch {}
  }, [storageKey]);

  const sanitizeAmount = (raw: string) => {
    let s = raw.replace(/,/g, ".").replace(/[^\d.]/g, "");
    const i = s.indexOf(".");
    if (i !== -1) s = s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "");
    s = s.replace(/^0+(?!\.)/, "");
    if (s.startsWith(".")) s = "0" + s;
    return s;
  };

  const clampMinAmount = (s: string) => {
    if (!s) return MIN_AMOUNT.toString();
    if (s.endsWith(".")) s = s.slice(0, -1);
    const n = Number(s);
    if (!Number.isFinite(n) || n < MIN_AMOUNT) return MIN_AMOUNT.toString();
    return String(n);
  };

  const formatNumberUpTo = (val: string | number | null | undefined, max = DEC) => {
    if (val == null) return "0";
    const n = Number(val);
    if (!Number.isFinite(n)) return "0";
    return n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: max });
  };

  const formatUsd = (n: number | null, max = DEC) =>
    n == null ? "$0" : "$" + Number(n).toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: max,
    });

  useEffect(() => {
    if (!pageVisible || !pageFocused) return;
    let mounted = true;

    const fetchPrice = async () => {
      try {
        const res = await fetch(API.supraLatest());
        const json = await res.json();
        const p = Number(json?.price ?? json?.currentPrice ?? json?.data?.currentPrice);
        if (mounted && Number.isFinite(p)) setSupraPrice(p);
        bcRef.current?.postMessage({ type: "price", payload: p });
      } catch {}
    };

    fetchPrice();
    const cancel = every(5000, fetchPrice, 0.25);
    return () => { mounted = false; cancel(); };
  }, [pageVisible]);

  // === SUPRA coin info ===
  const SUPRA_COIN_TYPE = process.env.NEXT_PUBLIC_SUPRA_COIN || "0x1::supra_coin::SupraCoin";

  const [tokenDecimals, setTokenDecimals] = useState<number>(8);
  const [walletBalance, setWalletBalance] = useState<number | null>(null);

  const RPC = process.env.NEXT_PUBLIC_RPC || "https://rpc-mainnet.supra.com";
  const clientRef = useRef<SupraClient | null>(null);

  async function getClient(): Promise<SupraClient> {
    if (clientRef.current) return clientRef.current;
    const c = await SupraClient.init(RPC);
    clientRef.current = c;
    return c;
  }

  async function waitForTransactionConfirmation(
    txHash: string,
    { maxAttempts = 60, delayMs = 2000 } = {}
  ): Promise<void> {
    for (let i = 0; i < maxAttempts; i++) {
      // null or undefined clientRef means we just keep waiting
      const status = await clientRef.current?.getTransactionStatus(txHash);

      if (status === TransactionStatus.Success || status === "Success") return;
      if (status === TransactionStatus.Failed || status === "Failed") {
        throw new Error(`Transaction failed: ${txHash}`);
      }

      // treat null/undefined/Pending as still confirming
      await new Promise((r) => setTimeout(r, delayMs));
    }
    throw new Error(`Transaction confirmation timeout: ${txHash}`);
  }

  async function readSupraBalance(addr: string): Promise<number> {
    try {
      const c = await getClient();
      const quants: bigint = await c.getAccountSupraCoinBalance(addr);
      // 1 SUPRA = 1e8 quants
      return Number(quants) / 1e8;
    } catch (e) {
      warn("balance read failed:", String(e));
      return 0;
    }
  }

  useEffect(() => { setTokenDecimals(8); }, []);

  // Keep balance fresh
  useEffect(() => {
    let aborted = false;
    const ok = connected && (chainId === 8 || chainId === "8") && !!address;
    dbg("balance poll: state", { connected, chainId, address, ok, tokenDecimals });

    async function load() {
      if (!ok) {
        setWalletBalance(null);
        return;
      }
      const b = await readSupraBalance(address as string);
      if (!aborted) setWalletBalance(b);
    }

    load();
    const cancel = every(8000, load, 0.25);
    return () => { aborted = true; cancel(); };
  }, [connected, chainId, address, tokenDecimals]);

  // Kick finalize the instant the timer hits 0, then fast-refresh status until it flips
  const advanceKickRef = useRef<number | null>(null);

  useEffect(() => {
    if (!times || idx?.active == null) return;
    const delta = times.activeResultsAt - times.now;

    // Only once per active round, when we cross <= 0 seconds
    if (delta > 0 || advanceKickRef.current === idx.active) return;
    advanceKickRef.current = idx.active;

    (async () => {
      const k = idx.active;

      // 1) Best effort: make sure lock row exists before finalize (harmless if already present)
      try { await postLockIngest(k); } catch {}

      // 2) Request finalize immediately (server should be idempotent)
      try { await fetch(API.ingestFinalize(k), { method: "POST", cache: "no-store" }); } catch {}

      // 3) Aggressive short polling: grab fresh status until we see active index advance (max ~12s)
      const prevActive = k;
      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline) {
        const stat = await refreshStatusNow();
        if (stat && stat.activeIndex > prevActive) break;
        await new Promise(r => setTimeout(r, 1500));
      }

      // 4) Do your normal post-advance hydrate ~10s later (for snapshots/totals warmup)
      setTimeout(() => { void hydrateAllOnce(); }, POST_ADVANCE_DELAY_MS);
    })();
  }, [times?.now, times?.activeResultsAt, idx?.active]);

  // Initial wait-then-hydrate (10s after arrival/reload)
  useEffect(() => {
    const t = setTimeout(() => { void hydrateAllOnce(); }, FIRST_HYDRATE_DELAY_MS);
    return () => clearTimeout(t);
  }, [hydrateAllOnce]);

  /* History: poll only while the History tab is open & visible */
  useEffect(() => {
    let aborted = false;
    if (!connected || !address) { setHistory([]); return; }
    if (!pageVisible || activeTab !== "claim") return;

    const load = async () => {
      try {
        const rows = await getHistoryLatest(address as string, 50);
        if (!aborted) setHistory(rows);
      } catch (e: any) {
        if (!aborted) setHistoryErr(String(e?.message || e));
      }
    };

    load();
    const cancel = every(15000, load, 0.25);
    return () => { aborted = true; cancel(); };
  }, [pageVisible, connected, address, activeTab]);

  // Build filtered indices when History tab opens/updates.
  useEffect(() => {
    // nothing to do if we have no data at all yet
    if (!history && claimableSet.size === 0) return;
    if (histBuildBusyRef.current) return;
    histBuildBusyRef.current = true;

    // Only show the spinner when user opens the History tab for the first time
    const firstOpen = activeTab === "claim" && !histReady && histIndices.length === 0;
    if (firstOpen) { setHistLoading(true); setHistError(null); }

    let stale = false;

    (async () => {
      try {
        dbg("history filter (eager)", { haveHistory: !!history, activeTab, firstOpen });

        // 1) Build the unique set (skip active/next) + SKIP TIES
        const all = new Set<number>();
        if (history) {
          for (const row of history) {
            const k = getRoundIndexFromHistory(row);
            if (k != null && k !== idx?.active && k !== idx?.next) all.add(k);
          }
        }
        for (const k of claimableSet) {
          if (k !== idx?.active && k !== idx?.next) all.add(k);
        }

        const filtered = Array.from(all)
          .filter(k => Number.isFinite(k) && k >= 0)
          .sort((a, b) => b - a);

        // 2) If nothing changed since last build, bail early (no spurious prefetch/mutate)
        const sig = filtered.join("|");
        if (sig === lastHistSigRef.current) {
          if (!stale && firstOpen) { setHistLoading(false); setHistReady(true); }
          return;
        }
        lastHistSigRef.current = sig;

        // 3) Update list + pagination just once
        if (stale) return;
        setHistIndices(filtered);
        setPage(p => {
          const newPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
          return Math.min(Math.max(1, p), newPages);
        });
        setHistReady(true);

        // 4) Warm **only new** indices in the background (no endless revalidate loop)
        const toWarm = filtered.filter(k => !warmedFinalRef.current.has(k));
        if (toWarm.length) {
          setTimeout(async () => {
            try {
              for (const k of toWarm) {
                ensureLocked(k);
                warmedFinalRef.current.add(k);
                mutate(API.final(k), undefined, { revalidate: true });
              }
            } catch (e) {
              console.warn("Background history warm failed:", e);
            }
          }, 0);
        }

      } catch (e: any) {
        if (!stale && firstOpen) setHistError(String(e?.message || e));
      } finally {
        histBuildBusyRef.current = false;
        if (!stale && firstOpen) setHistLoading(false);
      }
    })();

    return () => { stale = true; };
  }, [history, claimableSet, idx?.active, idx?.next, activeTab, histReady, histIndices.length]);

  // Add this effect to refresh history when rounds end
  useEffect(() => {
    if (!idx?.active || !connected || !address) return;

    const refreshHistory = async () => {
      try {
        const rows = await getHistoryLatest(address as string, 50);
        setHistory(rows);
      } catch (e: any) {
        console.warn("Failed to refresh history:", e);
      }
    };

    refreshHistory();
  }, [idx?.active, connected, address]);

  useEffect(() => {
    if (activeTab !== "claim" || !history || !DEBUG) return;
    console.table((history ?? []).slice(0, 8).map(r => ({
      idx: getRoundIndexFromHistory(r),
      market_index: (r as any)?.market_index,
      rolled_to: (r as any)?.rolled_to,
      status_tag: (r as any)?.status_tag,
    })));
  }, [activeTab, history]);

  const toAmountString = (n: number) =>
    n.toLocaleString(undefined, { useGrouping: false, maximumFractionDigits: 7 });

  // Clamp amount only when balance changes (don’t recompute from amountPct)
  useEffect(() => {
    if (walletBalance == null) return;
    setAmount(prev => {
      if (prev === "" || prev === "0.") return prev;
      const n = Number(prev);
      if (!Number.isFinite(n)) return prev;
      const clamped = Math.min(Math.max(n, MIN_AMOUNT), walletBalance);
      return toAmountString(clamped);
    });
  }, [walletBalance, MIN_AMOUNT]);

  const onTestnet = chainId === 8 || chainId === "8";
  const insufficient =
    connected && onTestnet && walletBalance != null && Number(amount) > walletBalance;

  async function onEnter() {
    if (insufficient) return;
    if (idx?.next   == null) return;
    try {
      const SERIES_OBJ = process.env.NEXT_PUBLIC_SERIES as string;
      const betUp = nextDirection === "up";

      // raw user amount in quants
      const amountQuants = toQuantsBigint(amount, 8);
      const minBetQuants = seriesCfg ? BigInt(seriesCfg.minBetRaw) : 0n;
      // compute net stake after fee (for optimistic UI). We fetch fee once below.
      const feeBps = seriesCfg?.feeBps ?? 0;
      const fee = (amountQuants * BigInt(feeBps)) / BigInt(10_000);
      const stakeNet = amountQuants - fee;

      if (seriesCfg && amountQuants < minBetQuants) {
        setAmount((Number(seriesCfg.minBetRaw) / 1e8).toString());
        return;
      }

      const txHash = await placeBetTx(SERIES_OBJ, betUp, amountQuants);
      dbg("place_bet tx", { txHash });

      setParticipatedEver(prev => {
        const s = new Set(prev);
        if (idx?.next != null) s.add(idx.next);
        persistParticipated(s);
        return s;
      });

      // Optimistic updates: mark entered & bump totals/pool
      setEnteredByIndex((m) => ({ ...m, [idx.next]: betUp ? "up" : "down" }));

      setTotalsByIndex((prev) => {
        const cur = prev[idx.next] ?? { up: 0n, down: 0n, total: 0n };
        const up = cur.up + (betUp ? stakeNet : 0n);
        const down = cur.down + (!betUp ? stakeNet : 0n);
        return { ...prev, [idx.next]: { up, down, total: up + down } };
      });

      setPoolByIndex((prev) => {
        const cur = BigInt(prev[idx.next] ?? "0");
        const next = cur + stakeNet;
        return { ...prev, [idx.next]: next.toString() };
      });

      // optionally: toast or UI note with tx hash

    } catch (e) {
      console.error(e);
      alert(String(e));
    }
  }

  // keep a ticking 'now' so countdowns update every second
  useEffect(() => {
    const t = setInterval(() => setTimes((t0) => (t0 ? { ...t0, now: Math.floor(Date.now()/1000) } : t0)), 1000);
    return () => clearInterval(t);
  }, []);

  // Seed state once without polling (hydrations handle the rest)
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const r = await fetch(API.status(), { cache: "no-store" });
        const j = await r.json();
        if (!mounted) return;
        const nextIndex  = Number(j?.nextIndex);
        const activeIndex = Number(j?.activeIndex);
        const endedArr = Array.isArray(j?.ended) ? j.ended : [];
        const laterArr = Array.isArray(j?.later) ? j.later : [];
        if (Number.isFinite(nextIndex) && Number.isFinite(activeIndex)) {
          setIdx({ next: nextIndex, active: activeIndex, ended: endedArr, later: laterArr });
          setTimes(j?.timestamps ?? null);
          setLaterStarts(j?.laterStartsByIndex || null);
          bcRef.current?.postMessage({ type: "status", payload: j });
        }
      } catch {}
    })();
    return () => { mounted = false; };
  }, []);

  // Fetch total volume ONCE per reload/visit
  useEffect(() => {
    let aborted = false;
    (async () => {
      try {
        // ask only for the last 24h of hourly rows
        const r = await fetch(API.volume({ hours: 24 }), { cache: "no-store" });
        const j = await r.json();

        if (aborted) return;

        // 1) For the big number at top
        setTotalVolumeQuants(j?.latest?.total_quants ?? null);

        // 2) Build 24h chart points (hourly cumulative total)
        const rows: Array<{ hour: string; total_quants: string | number | null }> = Array.isArray(j?.hourly) ? j.hourly : [];
        let pts: VolPoint[] = rows
          .filter(r => r && r.hour != null)
          .map(r => {
            const t = Date.parse(String(r.hour));
            const q = Number(r.total_quants ?? 0);
            return {
              t,
              supra: q / 1e8,        // convert quants → SUPRA
              iso: new Date(t).toISOString(),
            };
          });

        // Fallback: if we have no rows but we do have a latest snapshot, make a flat 2-point line
        if (pts.length === 0) {
          const now = Date.now();
          const last = Number(j?.latest?.total_quants ?? 0) / 1e8;
          pts = [
            { t: now - 23 * 3600_000, supra: last, iso: new Date(now - 23 * 3600_000).toISOString() },
            { t: now,                   supra: last, iso: new Date(now).toISOString() },
          ];
        }

        // If only 1 datapoint, duplicate to make a visible line
        if (pts.length === 1) pts = [pts[0], { ...pts[0], t: pts[0].t + 1 }];

        setVolPts(pts);
      } catch {
        // ignore; card will show 0 + empty chart
        setVolPts([]);
      }
    })();
    return () => { aborted = true; };
  }, []);

  useEffect(() => {
    if (!idx) return;
    const prev = prevNextRef.current;

    // first render: just store it
    if (prev == null) {
      prevNextRef.current = idx.next;
      return;
    }

    // market advanced -> animate as if cards moved LEFT
    if (idx.next > prev) {
      setSlideDir("right"); // "right" makes exiting go left & entering come from right
    } else if (idx.next < prev) {
      // (rare) if it ever goes backward, animate the opposite way
      setSlideDir("left");
    }

    prevNextRef.current = idx.next;
  }, [idx?.next]);

  function ensureLocked(i: number) {
    const haveLocked = lockedByIndex[i] != null;
    const havePayouts = payoutsByIndex[i] != null;

    const now = Date.now();
    const nextAt = ingestNextAllowed.current.get(i) ?? 0;
    if (now < nextAt) return;

    if ((haveLocked && havePayouts) || lockingInFlight.current.has(i)) return;
    lockingInFlight.current.add(i);

    (async () => {
      let deferDelete = false;
      try {
        const res = await fetch(API.locked(i));

        const backfillAndRetry = async () => {
          deferDelete = true;
          let waitMs = 1200; // default small wait

          try {
            const ing = await postLockIngest(i);
            if (ing.status === 409) {
              try {
                const j = await ing.json();
                if ((j?.error === "too_early" || j?.error === "lock_missing") && j?.delaySec) {
                  // Server told us when to retry → use it and reset our backoff
                  waitMs = (Number(j.delaySec) + 1) * 1000;
                  ingestBackoff.current.delete(i);
                } else {
                  // No hint → exponential backoff per index (cap 60s)
                  const prev = ingestBackoff.current.get(i) ?? 2000;
                  const next = Math.min(prev * 2, 60000);
                  ingestBackoff.current.set(i, next);
                  waitMs = next;
                }
              } catch {
                const prev = ingestBackoff.current.get(i) ?? 2000;
                const next = Math.min(prev * 2, 60000);
                ingestBackoff.current.set(i, next);
                waitMs = next;
              }
            } else if (!ing.ok) {
              const prev = ingestBackoff.current.get(i) ?? 2000;
              const next = Math.min(prev * 2, 60000);
              ingestBackoff.current.set(i, next);
              waitMs = next;
            } else {
              // Success → clear backoff and do a short follow-up
              ingestBackoff.current.delete(i);
              waitMs = 400;
            }
          } catch {
            const prev = ingestBackoff.current.get(i) ?? 2000;
            const next = Math.min(prev * 2, 60000);
            ingestBackoff.current.set(i, next);
            waitMs = next;
          }

          // Don’t let any caller retry before this timestamp
          ingestNextAllowed.current.set(i, Date.now() + waitMs);

          setTimeout(async () => {
            try {
              const r2 = await fetch(API.locked(i));
              if (!r2.ok) return;
              const j2 = await r2.json();
              const lp2 = Number(j2?.locked_price_usd);
              if (!Number.isFinite(lp2)) return; // still not ready; next caller will try again

              setLockedByIndex(prev => ({ ...prev, [i]: String(lp2) }));
              if (j2.prize_pool_raw != null) {
                setPoolByIndex(prev => ({ ...prev, [i]: String(j2.prize_pool_raw) }));
              }
              setPayoutsByIndex(prev => ({
                ...prev,
                [i]: {
                  upX:   j2?.payout_up_x   == null ? null : Number(j2.payout_up_x),
                  downX: j2?.payout_down_x == null ? null : Number(j2.payout_down_x),
                }
              }));
              mutate(API.locked(i), undefined, { revalidate: true });
            } finally {
              lockingInFlight.current.delete(i);
            }
          }, waitMs);
        };

        if (res.status === 404) {
          await backfillAndRetry();
          return;
        }
        if (!res.ok) return;

        const j = await res.json();
        const lp = Number(j?.locked_price_usd);

        // 🔁 If the row exists but the lock isn't populated yet, treat it like 404:
        if (!Number.isFinite(lp)) {
          await backfillAndRetry();
          return;
        }

        setLockedByIndex(prev => ({ ...prev, [i]: String(lp) }));
        if (j.prize_pool_raw != null) {
          setPoolByIndex(prev => ({ ...prev, [i]: String(j.prize_pool_raw) }));
        }
        setPayoutsByIndex(prev => ({
          ...prev,
          [i]: {
            upX:   j?.payout_up_x   == null ? null : Number(j.payout_up_x),
            downX: j?.payout_down_x == null ? null : Number(j.payout_down_x),
          }
        }));
        mutate(API.locked(i), undefined, { revalidate: true });
      } finally {
        if (!deferDelete) lockingInFlight.current.delete(i);
      }
    })();
  }

  useEffect(() => {
    if (idx?.next   == null) return;
    const prev = prevNextRef.current;
    if (prev != null && idx.next > prev) {
      ensureLocked(prev);
      postLockIngest(prev).catch(() => {});
    }
    prevNextRef.current = idx.next;
  }, [idx?.next]);

  function hhmmss(secs: number) {
    const s = Math.max(0, secs|0);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2,"0")} m : ${String(r).padStart(2,"0")} s`;
  }

  const endedQueue = useMemo(
    () => (Array.isArray(idx?.ended) ? [...idx!.ended].sort((a, b) => a - b) : []),
    [idx?.ended]
  );

  const laterQueue = useMemo(
    () => (Array.isArray(idx?.later) ? idx!.later : []),
    [idx?.later]
  );

  // then build cards with real ids:
  const allCards = useMemo(() => {
    if (!idx) {
      // initial skeleton: keep your previous placeholders, or return empty
      return [
        { kind: "active" as const },
        { kind: "next" as const },
      ];
    }
    return [
      ...endedQueue.map((n) => ({ kind: "ended" as const, index: n })),
      { kind: "active" as const, index: idx.active },
      { kind: "next" as const, index: idx.next },
      ...laterQueue.map((n) => ({ kind: "later" as const, index: n })),
    ];
  }, [idx, endedQueue, laterQueue]);

  const [slideDir, setSlideDir] = useState<"left" | "right">("right")

  const itemVariants = {
    enter: (dir: "left" | "right") => ({
      x: dir === "right" ? "110%" : "-110%",
      opacity: 0,
      transition: { type: "tween", duration: 0.24, ease: "easeOut" },
    }),
    center: {
      x: "0%",
      opacity: 1,
      transition: { type: "tween", duration: 0.28, ease: "easeOut" },
    },
    exit: (dir: "left" | "right") => ({
      x: dir === "right" ? "-110%" : "110%",
      opacity: 0,
      transition: { type: "tween", duration: 0.28, ease: "easeIn" },
    }),
  } as const

  useEffect(() => {
    if (!idx) return;

    const targets = [
      idx.active,
      ...endedQueue.slice(-12)
    ].filter((n) => Number.isFinite(n));

    for (const i of targets) {
      ensureLocked(i);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx?.active, endedQueue.join("|")]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(API.seriesConfig());
        const j = await res.json();
        setSeriesCfg(j);
      } catch (e) {
        warn("failed to load series-config", e);
      }
    })();
  }, []);

  useEffect(() => {
    if (!pageVisible || idx?.next == null) return;
    let aborted = false;

    const run = async () => {
      try {
        const r = await fetch(API.totals(idx.next)); // ⬅️ cacheable
        const j = await r.json();
        if (aborted) return;
        const up = BigInt(j.upRaw || "0");
        const down = BigInt(j.downRaw || "0");
        setTotalsByIndex((m) => ({ ...m, [idx.next!]: { up, down, total: up + down } }));
        setPoolByIndex((p) => ({ ...p, [idx.next!]: (up + down).toString() })); // keep in sync
      } catch {}
    };

    run();
    const cancel = every(8000, run, 0.25);
    return () => { aborted = true; cancel(); };
  }, [pageVisible, idx?.next]);

  useEffect(() => {
    if (!pageVisible || !connected || !address || idx?.next == null) return;
    const alreadyKnown = participatedEver.has(idx.next);
    let aborted = false;

    const run = async () => {
      try {
        const r = await fetch(API.stake(idx.next, addrKey(address))); // cacheable
        const j = await r.json();
        if (aborted) return;
        const up = BigInt(j.upRaw || "0");
        const down = BigInt(j.downRaw || "0");

        if (up > 0n || down > 0n) {
          setParticipatedEver(prev => { const s = new Set(prev); s.add(idx.next!); persistParticipated(s); return s; });
        }

        if (up > 0n) setEnteredByIndex(m => ({ ...m, [idx.next!]: "up" }));
        else if (down > 0n) setEnteredByIndex(m => ({ ...m, [idx.next!]: "down" }));
        else setEnteredByIndex(m => { const c = { ...m }; delete c[idx.next!]; return c; });
      } catch {}
    };

    run();
    const cancel = every(alreadyKnown ? 15000 : 7000, run, 0.25);
    return () => { aborted = true; cancel(); };
  }, [pageVisible, connected, address, idx?.next, participatedEver, persistParticipated]);

  useEffect(() => {
    if (idx?.active == null) return;
    const prev = prevActiveRef.current;

    const attemptFinalize = async (k: number) => {
      if (finalizeInFlight.current.has(k)) return;
      finalizeInFlight.current.add(k);

      const retry = (ms: number) => {
        setTimeout(() => {
          finalizeInFlight.current.delete(k);
          attemptFinalize(k);
        }, ms);
      };

      try {
        // ensure we have a lock row first
        ensureLocked(k);

        const res = await fetch(API.ingestFinalize(k), { method: "POST", cache: "no-store" });
        if (res.status === 409) {
          try {
            const j = await res.json();
            const ms = (Number(j?.delaySec ?? 2) + 1) * 1000;
            return retry(ms);
          } catch {
            return retry(2000);
          }
        }
        if (!res.ok) return retry(2000);
      } catch {
        return retry(2000);
      }
    };

    if (prev != null && idx.active > prev) {
      // round just closed → kick finalize on the previous round
      attemptFinalize(prev);

      // show your blur + spinner while we wait for writes/animation
      startMask(15_000);

      // AFTER the countdown hits 0 and animations play, wait 10s and hydrate once
      const t = setTimeout(() => { void hydrateAllOnce(); }, POST_ADVANCE_DELAY_MS);
      return () => clearTimeout(t);
    }
    prevActiveRef.current = idx.active;
  }, [idx?.active, hydrateAllOnce]);

  useEffect(() => {
    if (!pageVisible || !connected || !address || idx?.active == null) return;
    let aborted = false;

    const run = async () => {
      try {
        const r = await fetch(API.stake(idx.active, addrKey(address as string))); // cacheable
        const j = await r.json();
        if (aborted) return;
        const up = BigInt(j.upRaw || "0");
        const down = BigInt(j.downRaw || "0");

        if (up > 0n || down > 0n) {
          setParticipatedEver(prev => {
            const s = new Set(prev); s.add(idx.active!); persistParticipated(s); return s;
          });
        }
      } catch {}
    };

    run();
    const cancel = every(20000, run, 0.25);
    return () => { aborted = true; cancel(); };
  }, [pageVisible, connected, address, idx?.active, persistParticipated]);

  // poll which ended rounds are claimable by this user
  useEffect(() => {
    if (!connected || !address) { setClaimableSet(new Set()); return; }
    if (!pageVisible || activeTab !== "claim") return; // ⬅️ only when user looks at it
    let aborted = false;

    async function load() {
      try {
        const indices = await getUnclaimed(ENV.SERIES, address as string);
        if (aborted) return;
        setClaimableSet(new Set(indices.map(Number)));
      } catch {}
    }

    load();
    const cancel = every(15000, load, 0.25);
    return () => { aborted = true; cancel(); };
  }, [pageVisible, connected, address, activeTab]);

  useEffect(() => {
    if (!idx) return;
    const targets = endedQueue.slice(-3);
    targets.forEach((i) => ensureLocked(i));
  }, [idx?.ended, endedQueue.join("|")]);

  // Pre-warm all History rows (locked snapshot, final result, stake)
  useEffect(() => {
    if (!address || histIndices.length === 0 || activeTab !== "claim" || !pageVisible) return;
    for (const k of histIndices) {
      ensureLocked(k);
      mutate(API.final(k), undefined, { revalidate: true });
      mutate(API.stake(k, addrKey(address)), undefined, { revalidate: true });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageVisible, activeTab, address, histIndices.join("|")]);

  const renderCard = (card: (typeof allCards)[number]) => {
    if (card.kind === "ended") {
      return <EndedCard id={String(card.index)} />;
    }
    if (card.kind === "active") {
      return <ActiveCard id={card.index!} supraPrice={supraPrice} times={times} />;
    }

    if (card.kind === "next") {
      return (
        <div className="relative w-full">
          <div style={{ perspective: "1200px" }}>
            <div
              className={[
                "relative w-full transition-transform duration-500 [transform-style:preserve-3d]",
                nextFlipped ? "[transform:rotateY(180deg)]" : ""
              ].join(" ")}
              style={{ height: nextCardHeight ?? 420 }}
            >
              <div className="absolute inset-0 [backface-visibility:hidden]">
                <div
                  ref={nextFrontRef}
                  className="relative overflow-hidden rounded-2xl border-2 bg-[#475355] p-4 shadow-[0_8px_24px_rgba(0,0,0,0.25)] border-4 border-[rgba(36,44,46,1)] bg-[rgba(72,83,85,1)]"
                >
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-sm font-medium text-[#9db0ba]">#{idx ? idx.next : "0"}</span>
                    <span className="rounded-md bg-[#e1ad50] py-1.5 text-xs font-bold text-white shadow-[0_2px_0_rgba(0,0,0,0.15)] px-4 bg-[rgba(226,173,81,1)]">
                      Next
                    </span>
                  </div>

                  <div className="rounded-2xl border bg-[#2d3637] p-3 py-0 px-0 border-[3px] border-[rgba(36,44,46,1)] mb-3">
                    <div className="rounded-t-2xl bg-[#6e777a] px-3 py-2.5 text-[#cfd5d7]">
                      <div className="flex items-center justify-between mt-0 mb-3">
                        <span className="text-sm font-semibold text-white">Closing In</span>
                        <span className="flex items-center gap-1.5 text-sm font-medium text-white">
                          <Clock className="h-4 w-4 opacity-90" />
                          {times ? hhmmss(times.nextClosesAt - times.now) : "00:00"}
                        </span>
                      </div>
                    </div>

                    <div className="-mt-3 rounded-2xl border border-[#232d2e] bg-[#303a3c] p-4 bg-[rgba(55,66,68,1)]">
                      <div className="flex flex-col items-center mb-3">
                        <span className="text-white font-extrabold text-sm">Prize Pool</span>
                        <span className="text-white font-extrabold leading-tight text-center">
                          {idx
                          ? (totalsByIndex[idx.next]?.total != null
                              ? (Number(totalsByIndex[idx.next]!.total) / 1e8).toLocaleString(undefined, { maximumFractionDigits: 2 })
                              : fmtSUPRA(poolByIndex[idx.next]))
                          : "0"} SUPRA
                        </span>
                      </div>

                      <div className="space-y-3 mt-3.5 mb-2">
                        <button
                          onClick={() => { setNextDirection("up"); setNextFlipped(true); }}
                          className="bg-[#00c896] hover:bg-[#00c896]/90 py-3 text-base font-semibold text-white w-full h-12 rounded-lg border-[3px] border-[rgba(36,44,46,1)] leading-4"
                        >
                          Enter Up
                        </button>
                        <button
                          onClick={() => { setNextDirection("down"); setNextFlipped(true); }}
                          className="w-full bg-[#ff5b55] hover:bg-[#ff5b55]/90 py-3 text-base font-semibold text-white h-12 rounded-lg border-[3px] border-[rgba(36,44,46,1)] leading-4"
                        >
                          Enter Down
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="flex gap-2 mt-3">
                    <button className="flex-1 items-center justify-between bg-[#00c896] px-3 rounded-full py-2.5 bg-[rgba(21,165,130,1)]">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-white text-[12px]">{payoutXFor("up")}</span>
                        <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/20 border text-white">
                          <ArrowUp className="h-3.5 w-3.5 text-white" />
                        </span>
                      </div>
                    </button>

                    <button className="flex-1 items-center justify-between border bg-[#374244] px-3 py-2.5 rounded-full border-0 bg-[rgba(198,79,81,1)]">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-[#9db0ba] text-[12px] text-white">{payoutXFor("down")}</span>
                        <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/10 border">
                          <ArrowDown className="h-3.5 w-3.5 text-[#9db0ba] border-0 text-white" />
                        </span>
                      </div>
                    </button>
                  </div>
                </div>
              </div>

              <div className="absolute inset-0 [backface-visibility:hidden] [transform:rotateY(180deg)]">
                <div
                  ref={nextBackRef}
                  className="relative rounded-2xl border-4 border-[rgba(36,44,46,1)] bg-[rgba(72,83,85,1)] p-4 shadow-[0_8px_24px_rgba(0,0,0,0.25)] h-94.5 flex flex-col overflow-hidden"
                >
                  <div className="mb-4 flex items-center justify-between">
                    <button
                      onClick={() => setNextFlipped(false)}
                      className="flex items-center gap-2 text-white/90 hover:text-white"
                    >
                      <ArrowLeft className="h-5 w-5" />
                      <span className="text-base font-semibold">Go Back</span>
                    </button>

                    <span
                      className={[
                        "rounded-md py-1.5 text-xs font-bold text-white shadow-[0_2px_0_rgba(0,0,0,0.15)]",
                        nextDirection === "up" ? "bg-[#00c896] px-5" : "bg-[#cf5450] px-3"
                      ].join(" ")}
                    >
                      {nextDirection === "up" ? "Up" : "Down"}
                    </span>
                  </div>

                  <div className="mb-4 rounded-2xl border-[3px] border-[#232d2e] bg-[#2d3637] p-3 py-0 px-0">
                    <div className="flex items-center justify-between rounded-2xl bg-[#2d3637] px-4 py-3 bg-[rgba(55,66,68,1)]">
                      <input
                        type="text"
                        inputMode="decimal"
                        pattern="[0-9]*[.]?[0-9]*"
                        placeholder="Min: 100"
                        value={amount}
                        onChange={(e) => {
                          const s = sanitizeAmount(e.target.value);
                          if (s === "") { setAmount(""); return; }
                          if (s === "0.") { setAmount(s); return; }

                          const n = Number(s);
                          if (!Number.isFinite(n)) return;

                          let next = Math.max(MIN_AMOUNT, n);
                          if (connected && walletBalance != null) {
                            next = Math.min(next, walletBalance);
                          }

                          // update amount
                          setAmount(toAmountString(next));

                          // ALSO move the slider to match the typed amount
                          if (walletBalance != null && walletBalance > 0) {
                            const pct = Math.round((next / walletBalance) * 100);
                            setAmountPct(Math.max(0, Math.min(100, pct)));
                          }
                        }}
                        onBlur={() => {
                          // clamp to min, then sync slider again
                          const clampedStr = clampMinAmount(sanitizeAmount(amount));
                          setAmount(clampedStr);

                          const clamped = Number(clampedStr);
                          if (walletBalance != null && walletBalance > 0 && Number.isFinite(clamped)) {
                            const pct = Math.round((clamped / walletBalance) * 100);
                            setAmountPct(Math.max(0, Math.min(100, pct)));
                          }
                        }}
                        onPaste={(e) => {
                          e.preventDefault();
                          const t = (e.clipboardData || (window as any).clipboardData).getData("text");
                          const s = sanitizeAmount(t);
                          const clampedStr = clampMinAmount(s);
                          setAmount(clampedStr);

                          const clamped = Number(clampedStr);
                          if (walletBalance != null && walletBalance > 0 && Number.isFinite(clamped)) {
                            const pct = Math.round((clamped / walletBalance) * 100);
                            setAmountPct(Math.max(0, Math.min(100, pct)));
                          }
                        }}
                        className="flex-1 min-w-0 bg-transparent text-3xl font-semibold text-white outline-none placeholder:text-white/60 [&::placeholder]:text-xl"
                      />
                      <span className="ml-3 inline-flex items-center gap-2 bg-[#3b4446]/70 px-3 py-1.5 shrink-0 bg-[rgba(72,83,85,1)] rounded-xl border border-[rgba(36,44,46,1)]">
                        <img
                          src="/tokens/supra.png"
                          alt="SUPRA"
                          className="inline-block h-5 w-5 rounded-full object-cover"
                        />
                        <span className="text-sm font-semibold text-white">SUPRA</span>
                      </span>
                    </div>
                  </div>

                  <div className="mb-4 rounded-2xl border-[3px] border-[#232d2e] bg-[#2d3637] p-4 bg-[rgba(55,66,68,1)]">
                    <div className="relative mb-4 h-3 rounded-full bg-[#2a2f30]">
                      <div
                        className={`absolute left-0 top-0 h-3 rounded-full ${
                          nextDirection === "down" ? "bg-[#cf544f]" : "bg-[#00c896]"
                        }`}
                        style={{ width: `${amountPct}%` }}
                      />
                      <div
                        className={`absolute top-1/2 h-5 w-5 -translate-y-1/2 rounded-full ${
                          nextDirection === "down"
                            ? "bg-[#cf544f] shadow-[0_0_0_3px_rgba(255,255,255,0.1),0_2px_10px_rgba(207,84,79,0.6)]"
                            : "bg-[#22d3a7] shadow-[0_0_0_3px_rgba(255,255,255,0.1),0_2px_10px_rgba(0,200,150,0.6)]"
                        }`}
                        style={{ left: knobLeft }}
                      />
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={amountPct}
                        onChange={(e) => {
                          const pct = parseInt(e.target.value);
                          setAmountPct(pct);
                          if (walletBalance != null && walletBalance > 0) {
                            const next = Math.max(MIN_AMOUNT, (walletBalance * pct) / 100);
                            setAmount(toAmountString(next));
                          }
                        }}
                        className="absolute inset-0 h-3 w-full cursor-pointer opacity-0"
                      />
                    </div>

                    <div className="grid grid-cols-5 gap-2">
                      {[10, 25, 50, 75, 100].map((p) => (
                        <button
                          key={p}
                          onClick={() => {
                            setAmountPct(p);
                            if (walletBalance != null && walletBalance > 0) {
                              const next = Math.max(MIN_AMOUNT, (walletBalance * p) / 100);
                              setAmount(toAmountString(next));
                            }
                          }}
                          className={[
                            "rounded-full px-2 py-1.5 text-center text-[10px] font-semibold",
                            amountPct === p
                              ? (nextDirection === "down" ? "bg-[#cf544f] text-white" : "bg-[#00c896] text-white")
                              : "bg-[#3a4345] text-white/90 hover:bg-[#445053]"
                          ].join(" rounded-sm leading-4 px-px border border-[rgba(110,121,123,1)] ")}
                        >
                          {p}%
                        </button>
                      ))}
                    </div>
                  </div>

                  <p className="mb-0 text-center text-[13px] text-[#9db0ba]">
                    You will not be able to change, remove or add to your position once you enter.
                  </p>

                  {!connected ? (
                    <button
                      className="mx-auto mt-6 block w-full bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 text-base font-semibold text-white leading-4 py-2.5 rounded-lg border-2 border-[rgba(36,44,46,1)] h-10"
                      onClick={connect}
                    >
                      Connect Wallet
                    </button>
                  ) : chainId !== 8 && chainId !== "8" ? (
                    <button
                      className="mx-auto mt-6 block w-full bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 text-base font-semibold text-white leading-4 py-2.5 rounded-lg border-2 border-[rgba(36,44,46,1)] h-10"
                      onClick={switchToSupraTestnet}
                      title="Switch to Supra Mainnet"
                    >
                      Switch Network
                    </button>
                  ) : (
                    <>
                      {(() => {
                        const already = idx?.next != null ? enteredByIndex[idx.next] : undefined;
                        const isEntered = already === "up" || already === "down";
                        const label = isEntered
                          ? `Entered ${already === "up" ? "Up" : "Down"}`
                          : "Enter";

                        return (
                          <button
                            onClick={onEnter}
                            disabled={insufficient || isEntered}
                            className={[
                              "mx-auto mt-6 block w-full text-base font-semibold leading-4 py-2.5 rounded-lg border-2 h-10",
                              "border-[rgba(36,44,46,1)]",
                              (insufficient || isEntered)
                                ? "cursor-not-allowed bg-[#6e777a] text-white"
                                : nextDirection === "up"
                                  ? "bg-[#00c896] hover:bg-[#00c896]/90 text-white"
                                  : "bg-[#ff5b55] hover:bg-[#ff5b55]/90 text-white",
                            ].join(" ")}
                          >
                            {label}
                          </button>
                        );
                      })()}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )
    }

    return <LaterCard index={card.index!} startsAt={laterStarts?.[String(card.index!)]} />
  }

  // === Fixed card layout + responsive counts ===
  const CARD_PX = 275;                 // <- the fixed width of each card (px). Keep in sync with w-[275px] below.
  const rowRef = useRef<HTMLDivElement>(null);
  const [visibleCount, setVisibleCount] = useState<1 | 2 | 3>(3);

  // We pivot the carousel around a "center" index so the middle card survives when counts change
  const [centerIndex, setCenterIndex] = useState(3);

  // First index is derived from center + visibleCount (keeps middle card steady)
  const firstIndex = useMemo(() => {
    const half = visibleCount === 1 ? -1 : Math.ceil(visibleCount / 2) - 1;
    const maxStart = Math.max(0, allCards.length - visibleCount);
    return Math.max(0, Math.min(centerIndex - half, maxStart));
  }, [centerIndex, visibleCount, allCards.length]);

  const canSlideLeft  = firstIndex > 0;
  const canSlideRight = firstIndex < allCards.length - visibleCount;

  useLayoutEffect(() => {
    const front = nextFrontRef.current
    const back = nextBackRef.current
    if (!front) return

    const measureNow = () => {
      const h1 = front?.getBoundingClientRect().height || 0
      const h2 = back?.getBoundingClientRect().height || 0
      const h = Math.max(h1, h2, 420)
      if (h) setNextCardHeight(Math.round(h))
    }

    const raf1 = requestAnimationFrame(measureNow)
    const raf2 = requestAnimationFrame(measureNow)

    const roList: ResizeObserver[] = []
    const attach = (el?: Element | null) => {
      if (!el) return
      const ro = new ResizeObserver(measureNow)
      ro.observe(el)
      roList.push(ro)
    }
    attach(front)
    attach(back)

    window.addEventListener("load", measureNow)

    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      roList.forEach((ro) => ro.disconnect())
      window.removeEventListener("load", measureNow)
    }
  }, [])

  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;

    const measure = () => {
      const width = el.clientWidth;
      const styles = getComputedStyle(el);
      // Flex gap in px (Tailwind gap-4 is 16px by default; measuring here keeps this robust)
      const gap = parseFloat((styles.columnGap || styles.gap || "16").toString()) || 16;

      const need3 = 3 * CARD_PX + 2 * gap;
      const need2 = 2 * CARD_PX + 1 * gap;

      setVisibleCount(width >= need3 ? 3 : width >= need2 ? 2 : 1);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);

    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  function payoutXFor(side: "up" | "down"): string {
    // was: if (!idx?.next) return "—";  // buggy when next = 0
    if (idx?.next == null) return "1.00x";

    const t = totalsByIndex[idx.next] ?? { up: 0n, down: 0n };
    const U = t.up ?? 0n;
    const D = t.down ?? 0n;
    const total = U + D;

    // If no bets placed on either side, show 1.00x for both
    if (total === 0n) return "1.00x";

    // Pure pool odds (ignores your pending stake)
    const denom = side === "up" ? U : D;
    if (denom === 0n) return "1.00x";
    const x = Number(total) / Number(denom);
    return `${x.toFixed(2)}x`;
  }

  // track in-flight claims (prevents double clicks)
  const claimingRef = useRef<Set<number>>(new Set());
  const [claimingByIndex, setClaimingByIndex] = useState<Record<number, boolean>>({});

  async function onClaim(index: number) {
    if (claimingRef.current.has(index)) return;
    claimingRef.current.add(index);
    setClaimingByIndex(m => ({ ...m, [index]: true }));

    try {
      const txHash = await claimRoundTx(index);
      
      await waitForTransactionConfirmation(txHash);
      
      // Only update state after confirmation
      setClaimableSet(prev => {
        const s = new Set(prev);
        s.delete(index);
        return s;
      });
      setClaimedSet(prev => {
        const s = new Set(prev);
        s.add(index);
        persistClaimed(s);
        return s;
      });

      // revalidate the finalized row & stake
      mutate(`/api/rounds/final?pair=supra_usdt&index=${index}`, undefined, { revalidate: true });
      if (address) {
        mutate(`/api/markets/stake?index=${index}&addr=${addrKey(address)}`, undefined, { revalidate: true });
      }
    } catch (e: any) {
      // If transaction fails, don't update the state - keep it as "Claim"
      const msg = String(e?.message || e);
      if (e && (e.code === 4001 || /user (denied|rejected)/i.test(msg))) {
        // User rejected transaction - do nothing, state remains unchanged
      } else {
        alert(msg);
      }
    } finally {
      claimingRef.current.delete(index);
      setClaimingByIndex(m => { const { [index]: _, ...rest } = m; return rest; });
    }
  }

  function LaterCard({ index, startsAt }: { index: number; startsAt?: number }) {
    return (
      <div className="bg-[#313c3e] rounded-2xl p-4 bg-[rgba(72,83,85,1)] shadow-[0_8px_24px_rgba(0,0,0,0.25)] border-4 mb-10.5 border-[rgba(36,44,46,1)]">
        <div className="flex items-center justify-between mb-4">
          <span className="text-[#9db0ba] text-sm">#{index}</span>
          <span className="bg-[#00c896] px-3 py-1.5 text-xs font-bold text-white shadow-[0_2px_0_rgba(0,0,0,0.15)] rounded-md bg-[rgba(116,127,129,1)]">
            Later
          </span>
        </div>

        <div className="bg-[#2d3637] rounded-xl p-8 flex flex-col items-center justify-center min-h-[200px] bg-[rgba(55,66,68,1)] border-[4px] border-4 border-[rgba(36,44,46,1)] py-[85px] mb-3">
          <span className="text-[#9db0ba] mb-3 font-semibold text-base">Starting In</span>
          <div className="flex items-center gap-2 mb-0">
            <Clock className="w-6 h-6 text-white" />
            <span className="text-white text-[20px] font-bold">
              {startsAt && times ? hhmmss(startsAt - times.now) : "00:00"}
            </span>
          </div>
        </div>

        <div className="flex gap-2">
          <button className="flex-1 items-center justify-between bg-[#00c896] px-3 rounded-full py-2.5 bg-[rgba(110,121,123,1)]">
            <div className="flex items-center justify-between">
              <span className="font-bold text-white text-[12px]">1.00x</span>
              <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/20 border text-white">
                <ArrowUp className="h-3.5 w-3.5 text-white" />
              </span>
            </div>
          </button>

          <button className="flex-1 items-center justify-between border bg-[#374244] px-3 py-2.5 rounded-full border-0 bg-[rgba(110,121,123,1)]">
            <div className="flex items-center justify-between">
              <span className="font-bold text-[#9db0ba] text-[12px] text-white">1.00x</span>
              <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/10 border">
                <ArrowDown className="h-3.5 w-3.5 text-[#9db0ba] border-0 text-white" />
              </span>
            </div>
          </button>
        </div>
      </div>
    )
  }

  function ActiveCard({ id, supraPrice, times }: { id: number; supraPrice: number | null; times: { now: number; activeResultsAt: number } | null }) {
    const { data: snap } = useLockedSnapshot("supra_usdt", id);

    // Live vs locked comparison (recomputes every time supraPrice or snap changes)
    const locked = toNumberSafe(snap?.locked_price_usd);
    const current = toNumberSafe(supraPrice);

    // Robust comparisons
    const EPS = 1e-9; // tiny tolerance to treat near-equality as tie
    const have = locked != null && current != null;
    const diff = have ? current! - locked! : null;
    const isTieLive  = have && Math.abs(diff!) <= EPS;
    const isUpLive   = have && !isTieLive && diff! > 0;
    const isDownLive = have && !isTieLive && diff! < 0;

    const gradientClass =
    !have || isTieLive
      ? "from-[#374244] to-[#374244]"     // equal (or unknown) → neutral
      : isUpLive
        ? "from-[#258a11] to-[#2e5726]"   // current > locked → green (keep same)
        : "from-[#fa342d] to-[#b3110b]";  // current < locked → red

    // Colors: match EndedCard’s tie/neutral palette
    const borderClass = !have || isTieLive
      ? "border-[#2c3637]"
      : isUpLive
        ? "border-[#00c896]"
        : "border-[#ff5b55]";

    const badgeClass = !have || isTieLive
      ? "bg-[#485355]"       // tie/neutral pill bg like EndedCard
      : isUpLive
        ? "bg-[#00c896]"
        : "bg-[#ff5b55]";

    // Button backgrounds:
    // - tie => keep colored backgrounds (no shadow later)
    // - otherwise winning stays colored, losing greys to #6c7779
    const upBtnBg = !have || isTieLive
      ? "bg-[#17a482]"
      : isUpLive
        ? "bg-[#17a482]"
        : "bg-[#6c7779]";

    const downBtnBg = !have || isTieLive
      ? "bg-[#c64f53]"
      : isDownLive
        ? "bg-[#c64f53]"
        : "bg-[#6c7779]";

    // Delta label text
    const deltaLabel = !have || isTieLive
      ? "$0.000000"
      : `${diff! > 0 ? "+ $" : "- $"}${Math.abs(diff!).toLocaleString(undefined, {
          minimumFractionDigits: 6,
          maximumFractionDigits: 6,
        })}`;

    // Dynamic glow/shadow for the bordered price container
    const cardGlowClass = isUpLive
      ? "shadow-[0_12px_36px_rgba(0,200,150,0.35),inset_0_-10px_24px_rgba(0,200,150,0.12)]"
      : isDownLive
        ? "shadow-[0_12px_36px_rgba(255,91,85,0.35),inset_0_-10px_24px_rgba(255,91,85,0.12)]"
        : ""; // tie/neutral => no glow

    const showBottomGlow = isUpLive || isDownLive;
    const bottomGlowBg   = isUpLive
      ? "bg-[#00c896]/35"
      : isDownLive
        ? "bg-[#ff5b55]/35"
        : "bg-transparent";

    // Button shadows: only on the winning side
    const upShadowClass   = isUpLive   ? "shadow-[0_6px_18px_rgba(0,200,150,0.35)]"   : "";
    const downShadowClass = isDownLive ? "shadow-[0_6px_18px_rgba(255,91,85,0.35)]" : "";

    const formatUsd = (n: number | null, max = 7) =>
      n == null ? "$0" : "$" + Number(n).toLocaleString(undefined, {
        minimumFractionDigits: 0, maximumFractionDigits: max,
      });

    const hhmmss = (secs: number) => {
      const s = Math.max(0, secs|0);
      const m = Math.floor(s / 60);
      const r = s % 60;
      return `${String(m).padStart(2,"0")} m : ${String(r).padStart(2,"0")} s`;
    };

    // NOTE: using your existing fmtSUPRA util from the page scope
    // @ts-ignore - fmtSUPRA is in the outer scope
    const _fmtSUPRA = (raw: string | null | undefined) => fmtSUPRA(raw);

    return (
      <div className="relative overflow-hidden rounded-2xl border-2 bg-[#475355] p-4 shadow-[0_8px_24px_rgba(0,0,0,0.25)] bg-[rgba(72,83,85,1)] border-4 mb-10.5 border-[rgba(36,44,46,1)]">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-sm font-medium text-[#9db0ba]">#{id}</span>
          <span className="bg-[#00c896] px-3 py-1.5 text-xs font-bold text-white shadow-[0_2px_0_rgba(0,0,0,0.15)] rounded-md bg-[rgba(0,200,151,1)]">
            Active
          </span>
        </div>

        <div className="overflow-hidden rounded-2xl bg-[#2d3637] bg-[rgba(72,83,85,1)] border-4 border-[rgba(44,54,55,1)] mb-3">
          <div className={`relative px-3 py-2.5 bg-gradient-to-r ${gradientClass}`}>
            <div className="pointer-events-none absolute left-0 top-0 h-full w-28 rounded-br-[18px] bg-[rgba(255,255,255,0.16)]"></div>
            <div className="relative z-[1] flex items-center justify-between">
              <span className="text-sm font-semibold text-white">Results In </span>
              <div className="flex items-center gap-1.5 text-sm font-medium text-white">
                <Clock className="h-4 w-4" />
                <span>{times ? hhmmss(times.activeResultsAt - times.now) : "00:00"}</span>
              </div>
            </div>
          </div>

          <div className="rounded-b-2xl bg-[rgba(72,83,85,1)] mx-0 py-0 px-0">
            <div className={`relative max-w-[320px] rounded-[20px] border-[3px] ${borderClass} bg-[#2d3637] ${cardGlowClass} px-0 py-6 mx-auto bg-[rgba(55,66,68,1)]`}>
            {showBottomGlow && (
              <div className={`pointer-events-none absolute -bottom-2 left-1/2 h-4 w-3/4 -translate-x-1/2 rounded-full ${bottomGlowBg} blur-[12px]`} />
            )}
              <div className="mb-3 text-center text-3xl font-extrabold tracking-tight text-white">
                {formatUsd(supraPrice)}
              </div>
              <div className="flex justify-center">
                <span className={`rounded-full ${badgeClass} px-4 py-1.5 text-sm font-bold text-white shadow-[0_2px_0_rgba(0,0,0,0.15)]`}>
                  {deltaLabel}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between text-sm mx-2.5 mt-5">
            <span className="font-medium text-[#9db0ba] text-[rgba(225,229,228,1)]">Locked Price</span>
            <span className="font-semibold text-[rgba(225,229,228,1)]">
              {snap?.locked_price_usd ? `$${snap.locked_price_usd}` : "$0"}
            </span>
          </div>
          <div className="flex items-center justify-between text-sm mx-2.5 my-1">
            <span className="font-medium text-[#9db0ba] text-[rgba(255,255,255,1)]">Prize Pool</span>
            <span className="font-semibold text-white">
              {snap ? `${_fmtSUPRA(snap.prize_pool_raw)} SUPRA` : "0 SUPRA"}
            </span>
          </div>
        </div>

        <div className="flex gap-2">
          <button className={`flex-1 items-center justify-between px-3 rounded-full py-2.5 ${upBtnBg} ${upShadowClass}`}>
            <div className="flex items-center justify-between">
              <span className="font-bold text-white text-[12px]">{snap?.payout_up_x ? `${snap.payout_up_x}x` : "1.00x"}</span>
              <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/20 border text-white">
                <ArrowUp className="h-3 w-3 text-white" />
              </span>
            </div>
          </button>

          <button className={`flex-1 items-center justify-between px-3 py-2.5 rounded-full ${downBtnBg} ${downShadowClass}`}>
            <div className="flex items-center justify-between">
              <span className="font-bold text-[#9db0ba] text-[12px] text-white">{snap?.payout_down_x ? `${snap.payout_down_x}x` : "1.00x"}</span>
              <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/10 border">
                <ArrowDown className="h-3.5 w-3.5 text-[#9db0ba] border-0 text-white" />
              </span>
            </div>
          </button>
        </div>
      </div>
    );
  }

  function EndedCard({ id }: { id: string }) {
    const indexNum = Number(id);
    const claimable = claimableSet.has(indexNum);
    // Per-round stake check (authoritative)
    const { data: stake } = useSWR(connected && address ? API.stake(id, addrKey(address)) : null);
    const stakeParticipated =
      stake ? (BigInt(stake.upRaw || "0") > 0n || BigInt(stake.downRaw || "0") > 0n) : null;
    // Use live stake result when available; otherwise fall back to local cache
    const participated =
      stakeParticipated === null ? participatedEver.has(indexNum) : stakeParticipated;
    // 1) Tame SWR a bit (no focus/reconnect revalidations, dedupe quick repeats)
    const fetcher = (url: string) => fetch(url).then(r => r.json());
    const { data: finalData } = useSWR(API.final(indexNum), fetcher,
      { revalidateOnFocus: false, revalidateOnReconnect: false, dedupingInterval: 8000 }
    );

    // 2) Compute + stick the last known non-null final price
    const rawFinal = finalData
      ? (finalData as any).final_price_usd ?? (finalData as any).price_usd ?? (finalData as any).final_price
      : null;
    const finalPrice = toNumberSafe(rawFinal);

    // keep last non-null value so we never drop to $0 during revalidate
    const [finalStable, setFinalStable] = useState<number | null>(null);
    useEffect(() => {
      if (finalPrice != null && Number.isFinite(finalPrice)) setFinalStable(finalPrice);
    }, [finalPrice]);

    const finalForUI = finalStable ?? finalPrice; // <- use this everywhere below
    const isTie = finalData?.winning_side === "tie";
    const { data: snap } = useLockedSnapshot("supra_usdt", indexNum);

    const locked = toNumberSafe(snap?.locked_price_usd);

    const diff = finalForUI != null && locked != null ? finalForUI - locked : null;

    // 👉 Neutral when tie OR when we don't have both prices (API didn’t save due to no bets)
    const noData  = finalPrice == null || locked == null;
    const neutral = isTie || noData;

    // Only meaningfully “up/down” if not neutral
    const isUp = !neutral && (diff! >= 0);

    // base colors: up = green, down = red; losing side greys to #6c7779
    const upBtnBg = neutral
      ? "bg-[#17a482]"
      : (finalData?.winning_side === "down" ? "bg-[#6c7779]" : "bg-[#17a482]");

    const downBtnBg = neutral
      ? "bg-[#c64f53]"
      : (finalData?.winning_side === "up" ? "bg-[#6c7779]" : "bg-[#c64f53]");

    // colors (green/red when meaningful, otherwise neutral gray per your spec)
    const borderClass = neutral ? "border-[#2c3637]" : (isUp ? "border-[#00c896]" : "border-[#ff5b55]");
    const badgeClass  = neutral ? "bg-[#485355]"    : (isUp ? "bg-[#00c896]"    : "bg-[#ff5b55]");

    // "$0.000000" with no +/- for neutral; fixed 6-decimals for change
    const deltaLabel = neutral
    ? "$0.000000"
    : `${diff! > 0 ? "+ $" : diff! < 0 ? "- $" : ""}${Math.abs(diff!).toLocaleString(undefined, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}`;

    return (
      <div className="relative overflow-hidden rounded-2xl border-2 bg-[#475355] p-4 pb-3 shadow-[0_8px_24px_rgba(0,0,0,0.25)] bg-[rgba(72,83,85,1)] border-4 mb-10.5 border-[rgba(36,44,46,1)]">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-sm font-medium text-[#9db0ba]">#{id}</span>
          <span className="rounded-md bg-[#6e777a] py-1.5 text-xs font-bold text-white px-4">
            Ended
          </span>
        </div>

        <div className="overflow-hidden rounded-2xl bg-[#2d3637] bg-[rgba(72,83,85,1)] border-4 border-[rgba(44,54,55,1)] mb-3">
          <div className="relative px-3 py-2.5 bg-[#374244]">
            <div className="relative z-[1] flex items-center justify-between">
              <span className="text-sm font-semibold text-white">Finished</span>
              <div className="flex items-center gap-1.5 text-sm font-medium text-white">
                <Clock className="h-4 w-4" />
                <span>00 m : 00 s</span>
              </div>
            </div>
          </div>

          <div className="rounded-b-2xl bg-[rgba(72,83,85,1)] mx-0 py-0 px-0">
            <div className={`relative max-w-[320px] rounded-[20px] border-[3px] ${borderClass} bg-[#2d3637] px-0 py-6 mx-auto bg-[rgba(55,66,68,1)]`}>
              <div className="pointer-events-none absolute -bottom-2 left-1/2 h-4 w-3/4 -translate-x-1/2 rounded-full" />
              <div className="mb-3 text-center text-3xl font-extrabold tracking-tight text-white">
                {fmtUsdFixed7(finalForUI)}
              </div>
              <div className="flex justify-center">
                <span className={`rounded-full ${badgeClass} px-4 py-1.5 text-sm font-bold text-white shadow-[0_2px_0_rgba(0,0,0,0.15)]`}>
                  {deltaLabel}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between text-sm mx-2.5 mt-5">
            <span className="font-medium text-[#9db0ba] text-[rgba(225,229,228,1)]">Locked Price</span>
            <span className="font-semibold text-[rgba(225,229,228,1)]">
              {snap?.locked_price_usd ? `$${snap.locked_price_usd}` : "$0"}
            </span>
          </div>
          <div className="flex items-center justify-between text-sm mx-2.5 my-1">
            <span className="font-medium text-[#9db0ba] text-[rgba(255,255,255,1)]">Prize Pool</span>
            <span className="font-semibold text-white">{snap ? `${fmtSUPRA(snap.prize_pool_raw)} SUPRA` : "0 SUPRA"}</span>
          </div>
        </div>

        {/* CTA matrix (winner/loser/claimed/tie) */}
        {(() => {
          const winner = finalData?.winning_side as "up" | "down" | "tie" | undefined;

          // Authoritative per-round stake
          const stakeUp   = BigInt(stake?.upRaw   || "0");
          const stakeDown = BigInt(stake?.downRaw || "0");
          const betSide: "up" | "down" | null = stakeUp > 0n ? "up" : stakeDown > 0n ? "down" : null;

          const participated = betSide !== null || participatedEver.has(indexNum);
          const isWinner = winner && betSide && winner === betSide;
          const isTie = winner === "tie";

          // Check if already claimed - use both optimistic state AND stake data
          const isClaimed = claimedSet.has(indexNum) || (participated && isWinner && !claimable);

          if (isTie) {
            return (
              <button
                disabled
                className="mx-auto block w-full text-base font-semibold leading-4 py-2.5 rounded-lg border-2 h-10 mb-0 cursor-not-allowed border-[rgba(36,44,46,1)] bg-[#6e777a] text-white">
                (Tie) Rolled Over
              </button>
            );
          }

          if (!connected) {
            return (
              <button
                onClick={connect}
                className="mx-auto block w-full bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 text-base font-semibold text-white leading-4 py-2.5 rounded-lg border-2 border-[rgba(36,44,46,1)] h-10 mb-0">
                Connect Wallet
              </button>
            );
          }

          if (chainId !== 8 && chainId !== "8") {
            return (
              <button
                onClick={switchToSupraTestnet}
                className="mx-auto block w-full bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 text-base font-semibold text-white leading-4 py-2.5 rounded-lg border-2 border-[rgba(36,44,46,1)] h-10 mb-0">
                Switch Network
              </button>
            );
          }

          // If already claimed, show "Claimed" regardless of other conditions
          if (isClaimed) {
            return (
              <button
                disabled
                className="mx-auto block w-full text-base font-semibold leading-4 py-2.5 rounded-lg border-2 h-10 mb-0 cursor-not-allowed border-[rgba(36,44,46,1)] bg-[#6e777a] text-white">
                Claimed
              </button>
            );
          }

          // Winner branch → claimable
          if (participated && isWinner) {
            if (claimable) {
              return (
                <button
                  onClick={() => onClaim(indexNum)}
                  disabled={!!claimingByIndex[indexNum]}
                  className="mx-auto block w-full bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 text-base font-semibold text-white leading-4 py-2.5 rounded-lg border-2 border-[rgba(36,44,46,1)] h-10 mb-0">
                  {claimingByIndex[indexNum] ? "Claiming..." : "Claim"}
                </button>
              );
            }
          }

          // Loser branch (participated but not winner)
          if (participated && !isWinner) {
            return (
              <button
                disabled
                className="mx-auto block w-full text-base font-semibold leading-4 py-2.5 rounded-lg border-2 h-10 mb-0 cursor-not-allowed border-[rgba(36,44,46,1)] bg-[#6e777a] text-white">
                Lost
              </button>
            );
          }

          // Didn't participate → show payout pills
          return (
            <div className="flex gap-2">
              <button className={`flex-1 items-center justify-between px-3 rounded-full py-2.5 ${upBtnBg}`}>
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white text-[12px]">
                    {snap?.payout_up_x ? `${snap.payout_up_x}x` : "1.00x"}
                  </span>
                  <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/20 border text-white">
                    <ArrowUp className="h-3.5 w-3.5 text-white" />
                  </span>
                </div>
              </button>

              <button className={`flex-1 items-center justify-between px-3 py-2.5 rounded-full ${downBtnBg}`}>
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#9db0ba] text-[12px] text-white">
                    {snap?.payout_down_x ? `${snap.payout_down_x}x` : "1.00x"}
                  </span>
                  <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/10 border">
                    <ArrowDown className="h-3.5 w-3.5 text-[#9db0ba] border-0 text-white" />
                  </span>
                </div>
              </button>
            </div>
          );
        })()}
      </div>
    );
  }

  function HistoryRow({ index }: { index: number }) {
    const isOnSupra = chainId === 8 || chainId === "8";

    // Snapshot (locked, pool, payout_x)
    const { data: snap } = useLockedSnapshot("supra_usdt", index, { immutable: true });

    // Final for outcome + final price
    const { data: finalData } = useFinalSnapshot("supra_usdt", index);

    const rawFinal =
      finalData
        ? (finalData as any).final_price_usd ??
          (finalData as any).price_usd ??
          (finalData as any).final_price
        : null;

    const finalPrice = toNumberSafe(rawFinal);
    const [finalStable, setFinalStable] = useState<number | null>(null);
    useEffect(() => {
      if (finalPrice != null && Number.isFinite(finalPrice)) setFinalStable(finalPrice);
    }, [finalPrice]);

    const finalForUI = finalStable ?? finalPrice;
    const locked = toNumberSafe(snap?.locked_price_usd);

    const EPS = 1e-9;
    const winner = finalData?.winning_side as "up" | "down" | "tie" | undefined;

    // Treat explicit "tie" or effectively equal prices as tie
    const isTie =
      winner === "tie" ||
      (finalForUI != null && locked != null && Math.abs(finalForUI - locked) <= EPS);

    // Payout label only matters for non-tie
    const payoutLabel =
      winner === "up"
        ? (snap?.payout_up_x ? `${snap.payout_up_x}x` : "1.00x")
        : (snap?.payout_down_x ? `${snap.payout_down_x}x` : "1.00x");

    // Claim button behavior (non-tie)
    const isClaimable = claimableSet.has(index);
    const isClaiming = !!claimingByIndex[index];
    
    const { data: stake } = useSWR(connected && address ? API.stake(index, addrKey(address)) : null);
    const stakeUp = BigInt(stake?.upRaw || "0");
    const stakeDown = BigInt(stake?.downRaw || "0");
    const betSide: "up" | "down" | null = stakeUp > 0n ? "up" : (stakeDown > 0n ? "down" : null);

    // combine on-chain stake with your local cache
    const participated = betSide !== null || participatedEver.has(index);

    // winner comes from `finalData` computed above
    const isWinner = !!winner && !!betSide && winner === betSide;
    const isLoser  = !!winner && !!betSide && winner !== "tie" && winner !== betSide;

    // FIXED: Consistent claimed logic with EndedCard
    const isClaimed = claimedSet.has(index) || (participated && isWinner && !isClaimable);

    const handleClaimClick = async () => {
      if (!connected) { try { await connect(); } catch {} return; }
      if (!isOnSupra) { try { await switchToSupraTestnet(); } catch {} return; }
      if (!isClaimable || isClaiming) return;
      onClaim(index);
    };

    const mustDisable = (connected && isOnSupra && !isClaimable) || isClaiming;

    return (
      <div className="rounded-2xl bg-[#2d3637] border-4 border-[rgba(36,44,46,1)] p-4 bg-[rgba(55,66,68,1)]">
        <div
          className="
            flex flex-wrap items-center justify-between gap-3
            max-[950px]:grid max-[950px]:grid-cols-1 max-[950px]:justify-items-center
          "
        >
          {/* ID */}
          <span className="text-white font-semibold max-[950px]:order-1 max-[950px]:text-center">
            #{index}
          </span>

          {/* Stats */}
          <div
            className="
              flex items-center gap-8
              max-[950px]:order-2 max-[950px]:justify-center max-[950px]:gap-6 max-[950px]:flex-nowrap
              max-[600px]:flex-col max-[600px]:items-center max-[600px]:gap-2
            "
          >
            <div className="flex flex-col items-center shrink-0">
              <span className="text-[#9db0ba] text-xs">Prize Pool</span>
              <span className="text-white font-semibold leading-tight">
                {snap ? `${fmtSUPRA(snap.prize_pool_raw)} SUPRA` : "0 SUPRA"}
              </span>
            </div>

            <div className="flex flex-col items-center shrink-0">
              <span className="text-[#9db0ba] text-xs">Locked Price</span>
              <span className="text-white font-semibold leading-tight">
                {fmtUsd6(locked)}
              </span>
            </div>

            <div className="flex flex-col items-center shrink-0">
              <span className="text-[#9db0ba] text-xs">Final Price</span>
              <span className="text-white font-semibold leading-tight">
                {fmtUsd6(finalForUI)}
              </span>
            </div>
          </div>

          {/* Actions (payout + claim/tie) */}
          <div
            className="
              flex items-center gap-3
              max-[950px]:order-3 max-[950px]:justify-center max-[950px]:flex-row max-[950px]:flex-nowrap
              max-[420px]:flex-col max-[420px]:items-center max-[420px]:gap-2
            "
          >
            <div className="flex-1 sm:flex-none max-[950px]:flex-none min-[950px]:mr-15">
              {/* Payout pill */}
              {isTie ? (
                <button className="flex-1 items-center justify-between px-3 rounded-full py-2.5 bg-[#6e777a] w-[122px] shrink-0">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white text-[12px]">Rolled Over</span>
                      <RotateCcw className="h-3.5 w-3.5 text-white" />
                  </div>
                </button>
              ) : winner === "up" ? (
                <button className="flex-1 items-center justify-between bg-[#00c896] px-3 rounded-full py-2.5 bg-[rgba(21,165,130,1)] w-[122px] shrink-0">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white text-[12px]">{payoutLabel}</span>
                    <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/20 border text-white">
                      <ArrowUp className="h-3.5 w-3.5 text-white" />
                    </span>
                  </div>
                </button>
              ) : (
                <button className="flex-1 items-center justify-between border bg-[#374244] px-3 py-2.5 rounded-full border-0 bg-[rgba(198,79,81,1)] w-[122px] shrink-0">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[#9db0ba] text-[12px] text-white">{payoutLabel}</span>
                    <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-white/10 border">
                      <ArrowDown className="h-3.5 w-3.5 text-[#9db0ba] border-0 text-white" />
                    </span>
                  </div>
                </button>
              )}
            </div>

            {/* Right button: Tie / Lost / Claim */}
            {isTie ? (
              <Button
                disabled
                className="bg-[#6e777a] text-white px-4 py-2 w-18.5 rounded-lg border-2 border-[rgba(36,44,46,1)] shrink-0 cursor-not-allowed"
              >
                Tie
              </Button>
            ) : (participated && !isWinner) ? (
              <Button
                disabled
                className="bg-[#6e777a] text-white px-4 py-2 w-18.5 rounded-lg border-2 border-[rgba(36,44,46,1)] shrink-0 cursor-not-allowed"
              >
                Lost
              </Button>
            ) : isClaimed ? ( // FIXED: Use the consistent isClaimed variable
              <Button
                disabled
                className="bg-[#6e777a] text-white px-4 py-2 w-18.5 rounded-lg border-2 border-[rgba(36,44,46,1)] shrink-0 cursor-not-allowed"
              >
                Claimed
              </Button>
            ) : (
              <Button
                onClick={handleClaimClick}
                disabled={mustDisable}
                className="bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 text-white px-4 py-2 rounded-lg border-2 border-[rgba(36,44,46,1)] shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Claim
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <SWRConfig value={{ revalidateOnFocus: false, revalidateOnReconnect: false, dedupingInterval: 15000, fetcher: json }}>
    <div className="px-4 md:px-8 mt-12">
      {/* Title */}
      <div className="flex justify-center mb-8 leading-7">
        <div className="bg-[#374244] rounded-2xl border-4 border-[rgba(28,37,36,1)] py-2.5 px-4">
          <div className="flex justify-center">
            <div className="bg-[#374244] rounded-2xl mb-0 border-2 border-4 border-[rgba(28,36,38,1)] py-1 px-2.5 bg-[rgba(44,54,56,1)]">
              <h1 className="text-white text-2xl font-semibold">Crypto Prediction</h1>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-[960px] mx-auto bg-[#475355] rounded-3xl p-6 bg-[rgba(55,66,68,1)]">
        {/* Token Selector and Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6 max-[800px]:justify-center">
          {/* Token selector (left on desktop; stays in first row on mobile) */}
          <div className="bg-[#2d3637] px-4 flex items-center gap-3 min-w-[200px] py-1 rounded-4xl bg-[rgba(44,54,56,1)] border-2 border-[rgba(35,45,47,1)] shrink-0 max-[800px]:order-1">
            <img
              src="/tokens/supra.png"
              alt="SUPRA"
              className="w-6 h-6 rounded-full object-cover"
            />
            <div className="flex-1">
              <div className="text-white font-semibold">{formatUsd(supraPrice)}</div>
              <div className="text-[#9db0ba] text-xs">SUPRA/USDT</div>
            </div>
            <ChevronDown className="w-5 h-5 text-white" />
          </div>

          {/* Navigate slider (center on desktop; full row below on mobile) */}
          <div className="flex justify-center flex-1 mr-40 max-[800px]:basis-full max-[800px]:order-2 max-[800px]:mr-0">
            <div className="shrink-0 mx-auto flex items-center gap-2 rounded-2xl border-2 py-2 px-3 bg-[rgba(44,54,56,1)] border-[rgba(36,45,44,1)]">
              <button
                onClick={() => {
                  if (!canSlideLeft) return;
                  setSlideDir("left");
                  setCenterIndex((c) => Math.max(visibleCount === 1 ? -1 : 0, c - 1));
                }}
                className="bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 rounded-full flex items-center justify-center transition-colors w-6 h-6 border border-[rgba(37,46,45,1)] disabled:opacity-50"
                disabled={!canSlideLeft}
              >
                <ChevronLeft className="w-4 h-4 text-white" />
              </button>

              <span className="text-white font-medium px-1">Navigate</span>

              <button
                onClick={() => {
                  if (!canSlideRight) return;
                  setSlideDir("right");
                  setCenterIndex((c) => Math.min(allCards.length - 1, c + 1));
                }}
                className="bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 rounded-full flex items-center justify-center transition-colors w-6 h-6 border border-[rgba(37,46,45,1)] disabled:opacity-50"
                disabled={!canSlideRight}
              >
                <ChevronRight className="w-4 h-4 text-white" />
              </button>
            </div>
          </div>

          {/* Help button (right on desktop; stays in first row on mobile) */}
          <div
            ref={helpWrapRef}
            className="relative flex items-center gap-2 shrink-0 max-[800px]:order-1"
            onMouseLeave={() => setShowHelp(false)}
          >
            <button
              aria-label="Price source help"
              aria-expanded={showHelp}
              onMouseEnter={() => setShowHelp(true)}
              onFocus={() => setShowHelp(true)}
              onClick={() => setShowHelp(v => !v)} // tap/click toggles on mobile/desktop
              onKeyDown={(e) => { if (e.key === "Escape") setShowHelp(false); }}
              className="w-10 h-10 bg-[#2d3637] hover:bg-[#2d3637]/80 rounded-lg flex items-center justify-center transition-colors border-2 border-[rgba(35,45,47,1)]"
            >
              <HelpCircleIcon className="w-5 h-5 text-white" />
            </button>

            {showHelp && (
              <div
                role="tooltip"
                className="
                  absolute left-1/2 top-[calc(100%+10px)] -translate-x-1/2 z-50
                  w-[280px] rounded-xl border-2 border-[rgba(36,44,46,1)]
                  bg-[#2d3637] shadow-[0_8px_24px_rgba(0,0,0,0.35)]
                  p-3
                "
              >
                {/* arrow */}
                <div className="
                  absolute -top-2 left-1/2 -translate-x-1/2 h-3 w-3 rotate-45
                  bg-[#2d3637] border-l-2 border-t-2 border-[rgba(36,44,46,1)]
                " />
                <p className="text-[13px] leading-snug text-white">
                  Locked and final prices are recorded on-chain while the live price shown here is off-chain. Market data may differ slightly. Scroll down to read FAQs.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Prediction Cards */}
        <div className="mb-6 relative overflow-hidden">
          {/* Fixed-width, non-shrinking cards laid out in a centered row */}
          <div ref={rowRef} className="relative flex gap-4 justify-center">
            <AnimatePresence initial={false} custom={slideDir} mode="popLayout">
              {allCards.slice(firstIndex, firstIndex + visibleCount).map((card) => (
                <motion.div
                  key={`${card.kind}-${card.index ?? "root"}`}
                  layout
                  custom={slideDir}
                  variants={itemVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  style={{ position: "relative", width: CARD_PX }}
                  className="will-change-transform shrink-0 flex-none w-[275px]"
                >
                  {/* ⬇️ Wrap the card so we can blur it and place an overlay on top */}
                  <div className="relative">
                    {/* Blurred content while mask is on */}
                    <div className={switchMaskOn ? "filter blur-sm pointer-events-none transition" : ""}>
                      {renderCard(card)}
                    </div>

                    {/* Overlay with your loading2.gif */}
                    {switchMaskOn && (
                      <div className="absolute inset-0 z-50 flex justify-center items-center">
                        <img
                          src="/loading2.gif"
                          alt="Loading"
                          className="h-30 w-30"
                          // negative = move up, positive = move down (pixels)
                          style={card.kind === "next" ? { transform: "translateY(-22px)" } : undefined}
                        />
                      </div>
                    )}
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </div>


        {/* Chart Section */}
        <div className="bg-[#313c3e] rounded-2xl p-6 bg-[rgba(72,83,85,1)] border-4 border-[rgba(36,44,46,1)]">
          <div className="flex justify-center">
            <div className="flex items-center gap-2 mr-0 mb-6 py-1 px-1.5 rounded-xl border-[2px] bg-[rgba(55,66,68,1)] border-[rgba(36,44,46,1)]">
              <button
                onClick={() => setActiveTab("chart")}
                className={`font-medium transition-colors rounded-lg py-1 px-3.5 hover:text-[#fe7b2a] ${
                  activeTab === "chart" ? "bg-[#fe7b2a] text-white hover:text-white" : "text-white hover:bg-[#2d3637]"
                }`}
              >
                Chart
              </button>
              <button
                onClick={() => setActiveTab("claim")}
                className={`font-medium transition-colors rounded-lg py-1 px-3.5 hover:text-[#fe7b2a] ${
                  activeTab === "claim" ? "bg-[#fe7b2a] text-white hover:text-white" : "text-white hover:bg-[#2d3637]"
                }`}
              >
                History
              </button>
            </div>
          </div>

          {/* Chart Canvas (conditional) */}
          {activeTab === "chart" ? (
            <div className="bg-[#2d3637] rounded-lg p-4 relative">
              <TVSupraChart height={450} />
            </div>
          ) : (
            /* CLAIM LIST VIEW */
            <div className="space-y-3">
              {histLoading && !histReady && (
                <div className="text-center text-[#9db0ba] py-4">Loading your history…</div>
              )}
              {histError && (
                <div className="text-center text-red-300 py-4">{histError}</div>
              )}
              {!histLoading && pageIndices.length === 0 && (
                <div className="text-center text-[#9db0ba] py-4">No completed rounds to show yet.</div>
              )}

              {pageIndices.map((idx) => (
                <HistoryRow key={idx} index={idx} />
              ))}

              {/* Pagination controls (theme-aligned) */}
              {totalPages > 1 && (
                <div className="flex justify-center flex-1">
                  <div className="shrink-0 mx-auto flex items-center gap-2 rounded-2xl border-2 py-2 px-3 bg-[rgba(44,54,56,1)] border-[rgba(36,45,44,1)]">
                    <button
                      onClick={goPrev}
                      disabled={page <= 1}
                      className="bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 rounded-full flex items-center justify-center transition-colors w-6 h-6 border border-[rgba(37,46,45,1)] disabled:opacity-50"
                    >
                      <ChevronLeft className="w-4 h-4 text-white" />
                    </button>

                    <div className="text-white font-small px-1">
                      Page {page} of {totalPages}
                    </div>

                    <button
                      onClick={goNext}
                      disabled={page >= totalPages}
                      className="bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 rounded-full flex items-center justify-center transition-colors w-6 h-6 border border-[rgba(37,46,45,1)] disabled:opacity-50"
                    >
                      <ChevronRight className="w-4 h-4 text-white" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-2">
        {/* --- FAQs --- */}
        <div className="order-2 lg:order-1 bg-[#313c3e] rounded-2xl p-6 bg-[rgba(72,83,85,1)] border-4 border-[rgba(36,44,46,1)]">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-[#fe7b2a] text-lg font-semibold">FAQs</h3>
          </div>

          {/* Single-open accordion using radios (no extra hooks) */}
          <div className="space-y-2">
            {/* Q1 */}
            <label className="block rounded-xl border-2 border-[rgba(36,44,46,1)] bg-[#2d3637] cursor-pointer">
              <input type="radio" name="faq-group" defaultChecked className="peer sr-only" />
              <div className="flex items-center justify-between px-4 py-3 peer-checked:[&>svg]:rotate-180">
                <span className="font-semibold text-[#fe7b2a]">What is Crypto Prediction?</span>
                <ChevronDown className="w-5 h-5 text-white transition-transform duration-200" />
              </div>
              <div className="max-h-0 overflow-hidden px-4 transition-all duration-300 peer-checked:max-h-48">
                <p className="pb-4 text-sm leading-relaxed text-[#cfd5d7]">
                  It is a price-prediction game where users can guess whether the price of an asset, such as SUPRA, will be higher or lower after a set period. Correct predictions can earn rewards.
                </p>
              </div>
            </label>

            {/* Q2 */}
            <label className="block rounded-xl border-2 border-[rgba(36,44,46,1)] bg-[#2d3637] cursor-pointer">
              <input type="radio" name="faq-group" className="peer sr-only" />
              <div className="flex items-center justify-between px-4 py-3 peer-checked:[&>svg]:rotate-180">
                <span className="font-semibold text-[#fe7b2a]">How Do I Participate in Prediction?</span>
                <ChevronDown className="w-5 h-5 text-white transition-transform duration-200" />
              </div>
              <div className="max-h-0 overflow-hidden px-4 transition-all duration-300 peer-checked:max-h-48">
                <p className="pb-4 text-sm leading-relaxed text-[#cfd5d7]">
                  To participate, connect your wallet, and select 'Enter Up' or 'Enter Down' for the next round. Then, enter your wager amount and confirm the txn. Once placed, a prediction bet cannot be canceled or altered.
                </p>
              </div>
            </label>

            {/* Q3 */}
            <label className="block rounded-xl border-2 border-[rgba(36,44,46,1)] bg-[#2d3637] cursor-pointer">
              <input type="radio" name="faq-group" className="peer sr-only" />
              <div className="flex items-center justify-between px-4 py-3 peer-checked:[&>svg]:rotate-180">
                <span className="font-semibold text-[#fe7b2a]">What Are the Risks in Prediction?</span>
                <ChevronDown className="w-5 h-5 text-white transition-transform duration-200" />
              </div>
              <div className="max-h-0 overflow-hidden px-4 transition-all duration-300 peer-checked:max-h-48">
                <p className="pb-4 text-sm leading-relaxed text-[#cfd5d7]">
                  Prediction is a high-risk game, as it depends on price fluctuations that can be volatile. Only use funds you can afford to lose, and remember that there's no guaranteed outcome.
                </p>
              </div>
            </label>

            {/* Q4 */}
            <label className="block rounded-xl border-2 border-[rgba(36,44,46,1)] bg-[#2d3637] cursor-pointer">
              <input type="radio" name="faq-group" className="peer sr-only" />
              <div className="flex items-center justify-between px-4 py-3 peer-checked:[&>svg]:rotate-180">
                <span className="font-semibold text-[#fe7b2a]">What Happens On A Tie?</span>
                <ChevronDown className="w-5 h-5 text-white transition-transform duration-200" />
              </div>
              <div className="max-h-0 overflow-hidden px-4 transition-all duration-300 peer-checked:max-h-48">
                <p className="pb-4 text-sm leading-relaxed text-[#cfd5d7]">
                  If it’s a tie. Stakes are rolled to the next round.
                </p>
              </div>
            </label>

            {/* Q5 */}
            <label className="block rounded-xl border-2 border-[rgba(36,44,46,1)] bg-[#2d3637] cursor-pointer">
              <input type="radio" name="faq-group" className="peer sr-only" />
              <div className="flex items-center justify-between px-4 py-3 peer-checked:[&>svg]:rotate-180">
                <span className="font-semibold text-[#fe7b2a]">How Are Rewards Calculated in Prediction?</span>
                <ChevronDown className="w-5 h-5 text-white transition-transform duration-200" />
              </div>
              <div className="max-h-0 overflow-hidden px-4 transition-all duration-300 peer-checked:max-h-48">
                <p className="pb-4 text-sm leading-relaxed text-[#cfd5d7]">
                  Rewards are distributed from the pool of all user wagers in the round. Winners share the pool minus a small 3% fee. The reward amount depends on the total pool size and the number of winners.
                </p>
              </div>
            </label>
          </div>
        </div>

        {/* --- Volume --- */}
        <div className="order-1 lg:order-2 bg-[#313c3e] rounded-2xl p-6 bg-[rgba(72,83,85,1)] border-4 border-[rgba(36,44,46,1)]">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-[#fe7b2a] text-lg font-semibold">Total Volume</h3>
          </div>

          <div className="rounded-2xl border-2 border-[rgba(36,44,46,1)] bg-[#2d3637] p-5 bg-[rgba(55,66,68,1)]">
            <div className="text-white text-3xl font-extrabold tracking-tight mt-3">
              {fmtSUPRAfromQuants(totalVolumeQuants)}{" "} <span className="text-base font-bold">SUPRA</span>
            </div>
            <div className="text-[#9db0ba] text-md mt-1">~ {fmtUsd2(totalVolumeUSD)}</div>

            {/* All-time volume chart (UI only; wire real data later) */}
            <div className="mt-12 rounded-xl border-2 border-[rgba(36,44,46,1)] bg-[#2d3637] p-3">
            <div className="h-[200px] w-full relative">
              {(() => {
                const { xy, min, max } = scaleVolumePoints(volPts);
                const line = polylinePath(xy);
                const area = areaPath(xy);
                const haveData = xy.length >= 2;

                // Tooltip data
                let tip: { x: number; y: number; i: number } | null = volHover && xy[volHover.i] ? volHover : null;
                const cur = tip ? volPts[tip.i] : null;

                // --- keep tooltip size constant in screen px ---
                const volSvgRef = useRef<SVGSVGElement | null>(null);
                const [tipScale, setTipScale] = useState({ x: 1, y: 1 });

                useLayoutEffect(() => {
                  const el = volSvgRef.current;
                  if (!el) return;

                  const measure = () => {
                    const r = el.getBoundingClientRect();
                    if (r.width && r.height) {
                      // convert CSS px -> viewBox units (inverse of the svg scale)
                      setTipScale({ x: VOL_VB_W / r.width, y: VOL_VB_H / r.height });
                    }
                  };

                  measure();
                  const ro = new ResizeObserver(measure);
                  ro.observe(el);
                  window.addEventListener("resize", measure);
                  return () => {
                    ro.disconnect();
                    window.removeEventListener("resize", measure);
                  };
                }, []);
                // --- end constant tooltip helper ---

                return (
                  <svg
                    ref={volSvgRef}
                    viewBox={`${0} ${0} ${VOL_VB_W} ${VOL_VB_H}`}
                    preserveAspectRatio="none"
                    className="h-full w-full"
                    onMouseMove={(e) => {
                      if (!haveData) return;
                      const i = nearestIndexFromMouse(e, xy);
                      setVolHover({ x: xy[i].x, y: xy[i].y, i });
                    }}
                    onMouseLeave={() => setVolHover(null)}
                  >
                    {/* Area fill */}
                    {haveData && (
                      <path
                        d={area}
                        fill="#fe7b2a"
                        opacity="0.15"
                      />
                    )}

                    {/* Line */}
                    {haveData && (
                      <path
                        d={line}
                        fill="none"
                        stroke="#fe7b2a"
                        strokeWidth={1.8}
                        vectorEffect="non-scaling-stroke"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    )}

                    {/* Hover dot + guideline */}
                    {tip && (
                      <g>
                        {/* vertical guide */}
                        <line
                          x1={tip.x}
                          y1={0}
                          x2={tip.x}
                          y2={VOL_VB_H}
                          stroke="#ffffff"
                          opacity="0.15"
                          strokeWidth={0.6}
                          vectorEffect="non-scaling-stroke"
                        />
                        {/* dot */}
                        <circle cx={tip.x} cy={tip.y} r={1.3} fill="#fe7b2a" />

                        {/* tooltip box */}
                        {cur && (
                          <g transform={`translate(${Math.min(Math.max(tip.x, 14), VOL_VB_W - 14)}, ${Math.max(10, tip.y - 8)})`}>
                            {/* cancel svg scaling so the tooltip keeps a fixed on-screen size */}
                            <g transform={`scale(${tipScale.x} ${tipScale.y})`} style={{ pointerEvents: "none" }} textRendering="geometricPrecision">
                              <rect x={-14} y={-10} width={120} height={55} rx={2.5} ry={2.5} fill="rgba(0,0,0,0.5)" />
                              <text
                                x={-5}
                                y={15}
                                fontSize="20"
                                fontWeight={600}
                                fill="#ffffff"
                              >
                                {cur.supra.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                              </text>
                              <text
                                x={-5}
                                y={35}
                                fontSize="13"
                                fontWeight={1000}
                                fill="#cfd5d7"
                              >
                                {new Date(cur.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                              </text>
                            </g>
                          </g>
                        )}
                      </g>
                    )}

                    {/* When no data, draw a faint baseline so the box isn't empty */}
                    {!haveData && (
                      <line
                        x1={0}
                        y1={VOL_VB_H - 1}
                        x2={VOL_VB_W}
                        y2={VOL_VB_H - 1}
                        stroke="#ffffff"
                        opacity="0.08"
                        strokeWidth={0.8}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </svg>
                );
              })()}
            </div>
          </div>
          </div>
        </div>
      </div>
      </div>
    </div>
    </SWRConfig>
  )
}