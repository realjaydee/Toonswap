//app/lib/supra-rpc.ts
const RPC = process.env.NEXT_PUBLIC_RPC!;
const PKG = process.env.NEXT_PUBLIC_PKG!;
const SERIES = process.env.NEXT_PUBLIC_SERIES!;
const OPEN_SEC_ENV = process.env.NEXT_PUBLIC_OPEN_SEC!;
const PAIR_ID_ENV = process.env.NEXT_PUBLIC_PAIR_ID!;
const ORACLE_PKG = process.env.NEXT_PUBLIC_ORACLE_PKG || "";
const ORACLE_HOLDER = process.env.NEXT_PUBLIC_ORACLE_HOLDER || "";
const ORACLE_DECIMALS = Number(process.env.NEXT_PUBLIC_ORACLE_DECIMALS || "8");
const SUPRA_COIN = process.env.NEXT_PUBLIC_SUPRA_COIN || "0x1::supra_coin::SupraCoin";

export const ENV = {
  RPC,
  PKG,
  SERIES,
  OPEN_SEC: BigInt(OPEN_SEC_ENV || "300"),
  PAIR_ID: Number(PAIR_ID_ENV || "0"),
  ORACLE_PKG,
  ORACLE_HOLDER,
  ORACLE_DECIMALS,
  SUPRA_COIN,
} as const;

type ViewBody = {
  function: string;
  type_arguments?: string[];
  arguments?: any[];
};

const inflight = new Map<string, Promise<any>>();
const lastFinishedAt = new Map<string, number>();
const MIN_MS_BETWEEN_SAME_VIEW = 1100;

function unwrapMove(v: any): any {
  if (v == null || typeof v !== "object") return v;
  if ("Bool" in v) return !!v.Bool;
  if ("U8" in v) return Number(v.U8);
  if ("U16" in v) return Number(v.U16);
  if ("U32" in v) return Number(v.U32);
  if ("U64" in v) return String(v.U64);
  if ("U128" in v) return String(v.U128);
  if ("U256" in v) return String(v.U256);
  if ("Address" in v) return typeof v.Address === "object" ? (v.Address.inner ?? String(v.Address)) : String(v.Address);
  if ("Signer" in v) return v.Signer;
  if ("Vector" in v && Array.isArray(v.Vector)) return v.Vector.map(unwrapMove);
  if ("Struct" in v) {
    const s = v.Struct;
    if (s?.value && typeof s.value === "object" && !Array.isArray(s.value)) {
      const out: any = {};
      for (const [k, mv] of Object.entries(s.value)) out[k] = unwrapMove(mv);
      return out;
    }
    if (Array.isArray(s?.fields)) {
      const out: any = {};
      for (const f of s.fields) out[f.name] = unwrapMove(f.value);
      return out;
    }
    return s;
  }
  if ("inner" in v) return v.inner;
  return v;
}

function unwrapViewResponse(json: any): any[] {
  if (Array.isArray(json)) return json.map(unwrapMove);
  if (json && Array.isArray(json.result)) return json.result.map(unwrapMove);
  return [unwrapMove(json)];
}

function buildViewURL(base: string) {
  const b = (base || "").replace(/\/+$/, "");
  return /\/rpc\/v\d+$/.test(b) ? `${b}/view` : `${b}/rpc/v2/view`;
}

export async function view<T = any>(body: ViewBody): Promise<T> {
  const url = typeof window === "undefined" ? buildViewURL(RPC) : "/api/supra/view";
  const payload = { function: body.function, type_arguments: body.type_arguments ?? [], arguments: body.arguments ?? [] };
  const key = `${url}:${JSON.stringify(payload)}`;

  // throttle same-view bursts on client
  if (typeof window !== "undefined") {
    const last = lastFinishedAt.get(key) ?? 0;
    const delta = Date.now() - last;
    if (delta < MIN_MS_BETWEEN_SAME_VIEW) {
      if (inflight.has(key)) return inflight.get(key)! as Promise<T>;
      await new Promise((r) => setTimeout(r, MIN_MS_BETWEEN_SAME_VIEW - delta));
    }
  }

  const p = (async () => {
    const label = `view ${payload.function}`;
    const started = Date.now();
    try {
      if (typeof window !== "undefined" && (localStorage.getItem("debug") === "1" || (new URLSearchParams(window.location.search)).get("debug") === "1")) {
        console.groupCollapsed(`[rpc] ${payload.function}`, { args: payload.arguments, type_args: payload.type_arguments });
      }
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        cache: "no-store",
      });

      const raw = await res.text();
      const ms = Date.now() - started;
      if (!res.ok) {
        const msg = `view failed: ${res.status} ${raw || "<empty>"} (fn=${payload.function}) in ${ms}ms`;
        if (typeof window !== "undefined") console.error("[rpc]", msg);
        throw new Error(msg);
      }

      // parse + unwrap
      let json: any = null;
      try { json = raw ? JSON.parse(raw) : null; } catch {}
      const unwrapped = unwrapViewResponse(json);

      if (typeof window !== "undefined" && (localStorage.getItem("debug") === "1" || (new URLSearchParams(window.location.search)).get("debug") === "1")) {
        const preview = Array.isArray(unwrapped)
          ? { _len: unwrapped.length, sample: unwrapped.slice(0, 3) }
          : unwrapped;
        console.log(`[rpc] OK ${payload.function} (${ms}ms)`, preview);
        console.groupEnd?.();
      }

      // @ts-ignore
      return unwrapped as T;
    } finally {
      inflight.delete(key);
      lastFinishedAt.set(key, Date.now());
    }
  })();

  inflight.set(key, p);
  return p;
}

// ---------- Module-specific helpers ----------

export async function getSeriesConfig(series: string = ENV.SERIES) {
  // Supports both: (min_bet, fee_bps, open_sec, pair_id, first_ts)  ← your module
  // and older 6-tuple shapes where FA was first.
  const out = await view<any>({
    function: `${PKG}::crypto_market::series_config`,
    arguments: [series],
  });

  let minBet: any, feeBps: any, openSec: any, pairId: any, firstTs: any;

  if (Array.isArray(out)) {
    if (out.length === 5) {
      [minBet, feeBps, openSec, pairId, firstTs] = out;
    } else if (out.length === 6) {
      // old shape with FA first – ignore FA
      [, minBet, feeBps, openSec, pairId, firstTs] = out;
    } else {
      throw new Error(`Unexpected series_config shape: ${JSON.stringify(out)}`);
    }
  } else {
    throw new Error(`series_config returned non-array: ${JSON.stringify(out)}`);
  }

  return {
    minBet: BigInt(minBet),
    feeBps: Number(feeBps),
    openSec: BigInt(openSec),
    pairId: Number(pairId),
    firstTs: BigInt(firstTs),
  };
}

export async function getCurrentIndex(series: string = ENV.SERIES) {
  const [idx] = await view<any>({
    function: `${PKG}::crypto_market::current_market_index`,
    arguments: [series],
  });
  return BigInt(idx);
}

export async function getStartEnd(series: string, idx: bigint) {
  const [start, end] = await view<any>({
    function: `${PKG}::crypto_market::start_end`,
    arguments: [series, idx.toString()],
  });
  return { start: BigInt(start), end: BigInt(end) };
}

export async function getMarketTotals(series: string, idx: bigint) {
  const [up, down, total] = await view<any>({
    function: `${PKG}::crypto_market::market_totals`,
    arguments: [series, idx.toString()],
  });
  return { up: BigInt(up), down: BigInt(down), total: BigInt(total) };
}

export async function getPrizePool(series: string, idx: bigint) {
  const [p] = await view<any>({
    function: `${PKG}::crypto_market::prize_pool`,
    arguments: [series, idx.toString()],
  });
  return BigInt(p);
}

let UNCLAIMED_ORDER: 'user_series' | 'series_user' | null = null;

export async function getUnclaimed(series: string, user: string) {
  const fn = `${PKG}::crypto_market::unclaimed_markets`;

  const callUserSeries = () => view<any>({ function: fn, arguments: [user, series] });
  const callSeriesUser = () => view<any>({ function: fn, arguments: [series, user] });

  try {
    const [vec] = await (UNCLAIMED_ORDER === 'series_user' ? callSeriesUser() : callUserSeries());
    UNCLAIMED_ORDER = 'user_series';
    return (vec ?? []).map((n: any) => BigInt(n));
  } catch {
    try {
      const [vec2] = await callSeriesUser();
      UNCLAIMED_ORDER = 'series_user';
      return (vec2 ?? []).map((n: any) => BigInt(n));
    } catch {
      // treat as “nothing to claim” instead of bubbling errors into the UI
      return [];
    }
  }
}

export async function getUserClaimable(series: string, idx: bigint, user: string) {
  const [amt] = await view<any>({
    function: `${PKG}::crypto_market::user_claimable`,
    arguments: [series, idx.toString(), user],
  });
  return BigInt(amt ?? 0);
}

export async function getStakeByAddress(series: string, idx: bigint, user: string) {
  // crypto_market::stake_by_address(series, idx, user) -> (up, down)
  const [up, down] = await view<any>({
    function: `${PKG}::crypto_market::stake_by_address`,
    arguments: [series, idx.toString(), user],
  });
  return { up: BigInt(up ?? 0), down: BigInt(down ?? 0) };
}

export async function getSupraBalance(owner: string) {
  const [bal] = await view<any>({
    function: "0x1::coin::balance",
    type_arguments: [SUPRA_COIN], // e.g. "0x1::supra_coin::SupraCoin"
    arguments: [owner],
  });
  return BigInt(bal ?? 0);
}

type OracleAPIResult = { price: number; ts?: number; tsActual?: number };

async function oracleGET(url: string): Promise<number> {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`oracle api failed: ${r.status}`);
  const data: OracleAPIResult = await r.json();
  const p = Number(data.price);
  return Number.isFinite(p) ? p : 0;
}

// simple mapping — extend when you add more pairs
function pairFromId(id: number): string {
  // today your env uses one pair; default to SUPRA/USDT
  return "supra_usdt";
}

export const ORACLE = {
  async getLatest(pairId: number): Promise<number> {
    const pair = pairFromId(pairId);
    return oracleGET(`/api/supra/latest?pair=${encodeURIComponent(pair)}`);
  },
  async getPriceAtOrBefore(pairId: number, ts: number): Promise<number> {
    const pair = pairFromId(pairId);
    return oracleGET(`/api/supra/at-or-before?pair=${encodeURIComponent(pair)}&ts=${ts}`);
  },
} as const;

// keep your existing imports working:
(Object.assign(ENV, { oracle: ORACLE }));

export async function getOutcomeView(series: string, idx: bigint) {
  // returns (exists, locked, final, resolved)
  const [exists, locked, final, resolved] = await view<any>({
    function: `${ENV.PKG}::crypto_market::market_outcome_view`,
    arguments: [series, idx.toString()],
  });

  // BigInt for raw, and a decoded “decimal” number for UI/DB convenience.
  const dec = ENV.ORACLE_DECIMALS; // e.g. 8
  const toDec = (u: bigint) => Number(u) / 10 ** dec;

  const existsB = !!exists;
  const lockedRaw = BigInt(locked ?? 0);
  const finalRaw  = BigInt(final  ?? 0);
  const resolvedB = !!resolved;

  return {
    exists: existsB,
    resolved: resolvedB,
    lockedRaw,
    finalRaw,
    lockedUsd: toDec(lockedRaw),
    finalUsd: toDec(finalRaw),
  };
}

export async function getResolutionView(series: string, idx: bigint) {
  // market_resolution(series, index)
  // -> (exists, resolved, tie, up_won, down_won, locked_price, final_price)
  const [
    exists,
    resolved,
    tie,
    up_won,
    down_won,
    locked,
    final_,
  ] = await view<any>({
    function: `${PKG}::crypto_market::market_resolution`,
    arguments: [series, idx.toString()],
  });

  const out = {
    exists: !!exists,
    resolved: !!resolved,
    tie: !!tie,
    upWon: !!up_won, downWon: !!down_won,  // camelCase
    lockedRaw: BigInt(locked ?? 0), finalRaw: BigInt(final_ ?? 0),
  };
  // Back-compat snake_case keys if any caller expects them:
  return { ...out, up_won: out.upWon, down_won: out.downWon };
}

// ---------- History views (using your PKG::crypto_market::*) ----------

type HistoryEntry = {
  series: any;
  market_index: string | number;
  side_up: boolean;
  amount: string | number;
  status: number;            // 1=BET, 2=ROLLED_FROM, 3=ROLLED_TO, 4=CLAIMED
  rolled_to: any;            // Option<u64>-ish (varies by RPC)
  claimed_amount: string | number;
  ts: string | number;
};

function fn(name: string) {
  return `${PKG}::crypto_market::${name}`;
}

// handle various Option encodings
function getOptNumber(opt: any): number | null {
  if (opt == null) return null;
  if (typeof opt === "number") return opt;
  if (typeof opt === "string") return Number(opt);
  if (Array.isArray(opt)) return opt.length ? Number(opt[0]) : null;
  if (typeof opt === "object" && "vec" in opt) {
    const v = (opt as any).vec;
    return Array.isArray(v) && v.length ? Number(v[0]) : null;
  }
  return null;
}

// Deeply coerce Move/JSON-ish values into a JS number when possible.
function toNumDeep(v: any): number {
  const go = (x: any): number => {
    if (x == null) return NaN;

    const t = typeof x;

    if (t === "number") return Number.isFinite(x) ? x : NaN;

    if (t === "string") {
      const s = x.trim();
      // Optional: handle BigInt-like strings ending with 'n'
      if (/^\d+n$/.test(s)) {
        try {
          const bn = BigInt(s.slice(0, -1));
          const n = Number(bn);
          return Number.isSafeInteger(n) ? n : NaN;
        } catch { /* fall through */ }
      }
      const n = Number(s);
      return Number.isFinite(n) ? n : NaN;
    }

    if (t === "bigint") {
      // Avoid unsafe conversions
      if (x > BigInt(Number.MAX_SAFE_INTEGER) || x < BigInt(Number.MIN_SAFE_INTEGER)) return NaN;
      return Number(x);
    }

    if (t === "boolean") return x ? 1 : 0;

    if (Array.isArray(x)) {
      // take first element that yields a finite number
      for (const item of x) {
        const n = go(item);
        if (Number.isFinite(n)) return n;
      }
      return NaN;
    }

    if (t === "object") {
      // common Move JSON encodings
      if ("U64" in x) return go((x as any).U64);
      if ("u64" in x) return go((x as any).u64);
      if ("value" in x) return go((x as any).value);
      if ("inner" in x) return go((x as any).inner);
      if ("vec" in x && Array.isArray((x as any).vec)) return go((x as any).vec);
      if ("Vector" in x && Array.isArray((x as any).Vector)) return go((x as any).Vector);

      if ("Struct" in x && (x as any).Struct?.fields) {
        for (const f of (x as any).Struct.fields as any[]) {
          if (typeof f?.name === "string" && /index|idx|id|market/i.test(f.name)) {
            const n = go(f.value);
            if (Number.isFinite(n)) return n;
          }
        }
      }
    }

    return NaN;
  };

  return go(v);
}

function addrFromSeries(seriesField: any): string {
  if (typeof seriesField === "string") return seriesField;
  if (seriesField && typeof seriesField === "object") {
    return seriesField.inner || seriesField.handle || seriesField.id || seriesField.address || "";
  }
  return "";
}

export type HistoryDTO = {
  series_address: string;
  market_index: number;
  side: "up" | "down";
  amount_raw: bigint;
  claimed_amount_raw: bigint;
  status_tag: 1 | 2 | 3 | 4;
  rolled_to: number | null;
  ts: number;
};

function normalizeHistory(e: HistoryEntry): HistoryDTO {
  // accept both "status" and "status_tag" (and friends)
  const statusAny =
    (e as any).status ??
    (e as any).status_tag ??
    (e as any).statusTag ??
    (e as any).event?.status ??
    0;

  // reuse your robust number coercer
  const idxRaw =
    (e as any).market_index ??
    (e as any).marketIndex ??
    (e as any).market?.index ??
    (e as any).data?.market_index ??
    (e as any).index ??
    (e as any).id;

  const idxNum = toNumDeep(idxRaw);
  const rolled = getOptNumber((e as any).rolled_to);

  return {
    series_address: addrFromSeries((e as any).series),
    market_index: Number.isFinite(idxNum) ? idxNum : NaN,
    side: (e as any).side_up ? "up" : "down",
    amount_raw: BigInt((e as any).amount ?? 0),
    claimed_amount_raw: BigInt((e as any).claimed_amount ?? 0),
    status_tag: Number(statusAny) as 1 | 2 | 3 | 4,
    rolled_to: rolled,
    ts: toNumDeep((e as any).ts) || 0,
  };
}

// Coerce view() output into an array of rows when the Move fn returns vector<T>
function coerceVec<T = any>(out: any): T[] {
  // Case 1: already a flat array of structs
  if (Array.isArray(out) && out.length > 0 && typeof out[0] === "object" && out[0] !== null) {
    // heuristic: looks like a row (has typical keys)
    const looksLikeRow = (x: any) =>
      x && typeof x === "object" &&
      ("status" in x || "status_tag" in x || "market_index" in x || "series" in x);
    if (looksLikeRow(out[0])) return out as T[];
  }
  // Case 2: wrapped as [ [ rows... ] ]
  if (Array.isArray(out) && out.length === 1 && Array.isArray(out[0])) {
    return out[0] as T[];
  }
  // Case 3: extremely defensive (rare if unwrapMove worked)
  if (Array.isArray(out) && out.length === 1 && out[0] && Array.isArray(out[0].Vector)) {
    return (out[0].Vector as any[]).map(unwrapMove) as T[];
  }
  return Array.isArray(out) ? out as T[] : [];
}

export async function getHistoryLen(user: string): Promise<number> {
  const out = await view<any>({ function: fn("user_history_len"), arguments: [user] });
  return Number((out?.[0] ?? 0));
}

export async function getHistoryLatest(user: string, limit = 50): Promise<HistoryDTO[]> {
  const out = await view<any>({ function: fn("user_history_latest"), arguments: [user, String(limit)] });
  const rows = coerceVec<HistoryEntry>(out);
  return rows.map(normalizeHistory);
}

export async function getHistoryPage(user: string, start = 0, limit = 50): Promise<HistoryDTO[]> {
  const out = await view<any>({ function: fn("user_history_page"), arguments: [user, String(start), String(limit)] });
  const rows = coerceVec<HistoryEntry>(out);
  return rows.map(normalizeHistory);
}

export async function getHistoryForSeries(user: string, seriesObj: string, max = 50): Promise<HistoryDTO[]> {
  const out = await view<any>({ function: fn("user_history_for_series"), arguments: [user, seriesObj, String(max)] });
  const rows = coerceVec<HistoryEntry>(out);
  return rows.map(normalizeHistory);
}

export async function getHistoryByStatus(user: string, statusTag: number, max = 50): Promise<HistoryDTO[]> {
  const out = await view<any>({ function: fn("user_history_by_status"), arguments: [user, String(statusTag), String(max)] });
  const rows = coerceVec<HistoryEntry>(out);
  return rows.map(normalizeHistory);
}

export async function getHistorySince(user: string, tsFloor: number, max = 50): Promise<HistoryDTO[]> {
  const out = await view<any>({ function: fn("user_history_since"), arguments: [user, String(tsFloor), String(max)] });
  const rows = coerceVec<HistoryEntry>(out);
  return rows.map(normalizeHistory);
}

// ---------- Market list pagination (index-cursor, stable) ----------

export type MarketRow = {
  idx: bigint;
  exists: boolean;
  resolved: boolean;
  lockedRaw: bigint;
  finalRaw: bigint;
  lockedUsd: number;
  finalUsd: number;
  tie?: boolean;
  upWon?: boolean;
  downWon?: boolean;
};

export type PageDirection = "back" | "forward";
export type PageResult = {
  items: MarketRow[];
  nextCursor: string | null; // continue same direction
  prevCursor: string | null; // go opposite direction
  size: number;
  dir: PageDirection;
  startIdx: bigint;
  endIdx: bigint;
};

async function mapLimit<T, R>(arr: T[], limit: number, worker: (v: T, i: number) => Promise<R>): Promise<R[]> {
  const ret: R[] = new Array(arr.length);
  let i = 0, active = 0;
  return new Promise((resolve) => {
    const launch = () => {
      while (active < limit && i < arr.length) {
        const cur = i++;
        active++;
        worker(arr[cur], cur).then((r) => (ret[cur] = r)).finally(() => {
          active--;
          if (i >= arr.length && active === 0) resolve(ret);
          else launch();
        });
      }
    };
    launch();
  });
}

/**
 * Cursor semantics:
 * - cursor is a concrete market index (stringified bigint)
 * - dir="back": start at cursor (or latest if null) and go to older indices (decreasing)
 * - dir="forward": start at cursor (or latest-(size-1) if null) and go to newer (increasing)
 */
export async function getMarketsPage(
  series: string = ENV.SERIES,
  opts?: { cursor?: string | null; size?: number; dir?: PageDirection; includeResolution?: boolean; parallel?: number }
): Promise<PageResult> {
  const size = Math.max(1, Math.min(50, opts?.size ?? 10));
  const dir: PageDirection = opts?.dir ?? "back";
  const parallel = Math.max(1, Math.min(12, opts?.parallel ?? 6));
  const includeResolution = !!opts?.includeResolution;

  const latest = await getCurrentIndex(series);
  const zero = 0n;

  let start: bigint;
  if (opts?.cursor != null) {
    start = BigInt(opts.cursor);
  } else if (dir === "back") {
    start = latest;
  } else {
    start = latest - BigInt(size - 1);
    if (start < zero) start = zero;
  }

  let indices: bigint[] = [];
  if (dir === "back") {
    const end = start - BigInt(size - 1);
    const clamped = end < zero ? zero : end;
    for (let n = start; n >= clamped; n--) indices.push(n);
  } else {
    const end = start + BigInt(size - 1);
    const clamped = end > latest ? latest : end;
    for (let n = start; n <= clamped; n++) indices.push(n);
  }

  const rows = await mapLimit(indices, parallel, async (idx) => {
    const ov = await getOutcomeView(series, idx);
    let tie: boolean | undefined, upWon: boolean | undefined, downWon: boolean | undefined;
    if (includeResolution && ov.resolved) {
      const rv = await getResolutionView(series, idx);
      tie = rv.tie;
      // camel or snake (you return both)
      // @ts-ignore
      upWon = rv.upWon ?? rv.up_won;
      // @ts-ignore
      downWon = rv.downWon ?? rv.down_won;
    }
    return {
      idx,
      exists: ov.exists,
      resolved: ov.resolved,
      lockedRaw: ov.lockedRaw,
      finalRaw: ov.finalRaw,
      lockedUsd: ov.lockedUsd,
      finalUsd: ov.finalUsd,
      ...(includeResolution ? { tie, upWon, downWon } : {}),
    } as MarketRow;
  });

  const first = indices[0];
  const last = indices[indices.length - 1];

  let nextCursor: string | null = null;
  let prevCursor: string | null = null;
  if (dir === "back") {
    if (last > zero) nextCursor = (last - 1n).toString();     // older
    if (first < latest) prevCursor = (first + 1n).toString();  // newer
  } else {
    if (last < latest) nextCursor = (last + 1n).toString();    // newer
    if (first > zero) prevCursor = (first - 1n).toString();    // older
  }

  return { items: rows, nextCursor, prevCursor, size, dir, startIdx: first, endIdx: last };
}