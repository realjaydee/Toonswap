// app/lib/tx.ts
import { ENV } from "@/lib/supra-rpc";

type Starkey = {
  connect: () => Promise<string[]>;
  account?: () => Promise<string[]>;
  createRawTransactionData?: (payload: any[]) => Promise<Uint8Array>;
  sendTransaction?: (args: { data: Uint8Array }) => Promise<string>;
};

function getStarKey(): Starkey | null {
  if (typeof window === "undefined") return null;
  return (window as any).starkey?.supra ?? null;
}

function splitFqFunction(fq: string) {
  const m = fq.match(/^([^:]+)::([^:]+)::([^:]+)$/);
  if (!m) throw new Error(`Bad function string: ${fq}`);
  return { addr: m[1], module: m[2], func: m[3] };
}

// ---------- BCS helpers (no external deps) ----------
function normalizeHex(addr: string) {
  let s = addr.trim().toLowerCase();
  if (s.startsWith("0x")) s = s.slice(2);
  if (s.length > 64) throw new Error(`address too long: ${addr}`);
  return s.padStart(64, "0");
}

function bcsVecU8(bytes: Uint8Array): Uint8Array {
  // ULEB128 length prefix
  let n = bytes.length >>> 0;
  const prefix: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    prefix.push(b);
  } while (n !== 0);
  const out = new Uint8Array(prefix.length + bytes.length);
  out.set(prefix, 0);
  out.set(bytes, prefix.length);
  return out;
}

function bcsAddress(addr: string): Uint8Array {
  const s = normalizeHex(addr);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bcsBool(b: boolean): Uint8Array {
  return new Uint8Array([b ? 1 : 0]);
}

// BCS encodes u64 as 8-byte little-endian
function bcsU64(v: bigint): Uint8Array {
  if (v < 0n || v > 0xffff_ffff_ffff_ffffn) {
    throw new Error(`u64 out of range: ${v.toString()}`);
  }
  const out = new Uint8Array(8);
  let x = v;
  for (let i = 0; i < 8; i++) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

// UI decimal -> quants (u64), 8 decimals for SUPRA
export function toQuantsBigint(amountStr: string, decimals = 8): bigint {
  const [i, f = ""] = amountStr.split(".");
  const frac = (f + "0".repeat(decimals)).slice(0, decimals);
  const full = (i || "0") + frac;
  return BigInt(full.replace(/^0+/, "") || "0");
}

async function ensureSender(sk: Starkey): Promise<string> {
  const acc = (await sk.account?.()) ?? (await sk.connect());
  if (!acc?.[0]) throw new Error("No StarKey account");
  return acc[0];
}

/**
 * public entry fun place_bet(
 *   account: &signer,
 *   crypto_series_obj: Object<CryptoMarketSeries>,
 *   bet_up: bool,
 *   value: u64
 * )
 */
export async function placeBetTx(seriesObjectAddress: string, betUp: boolean, amountQuants: bigint) {
  const sk = getStarKey();
  if (!sk?.createRawTransactionData || !sk?.sendTransaction) {
    throw new Error("StarKey is missing createRawTransactionData/sendTransaction");
  }

  const sender = await ensureSender(sk);
  const { addr, module, func } = splitFqFunction(`${ENV.PKG}::crypto_market::place_bet`);

  // >>> BCS-encoded args (not plain strings)
  const argsBcs = [
    bcsAddress(seriesObjectAddress), // Object<CryptoMarketSeries> → address bytes
    bcsBool(!!betUp),                // bool
    bcsU64(amountQuants),            // u64
  ];

  const rawTxPayload: any[] = [
    sender,
    0,                 // sequence placeholder
    addr, module, func,
    [],                // type args
    argsBcs,           // BCS args
    { txExpiryTime: Math.floor(Date.now() / 1000) + 60 },
  ];

  const data = await sk.createRawTransactionData(rawTxPayload);
  return await sk.sendTransaction({ data });
}

export async function claimAfterSettlementTx(
  seriesObjectAddress: string,
  roundIdx: bigint
) {
  const sk = (typeof window !== "undefined" ? (window as any).starkey?.supra : null);
  if (!sk?.createRawTransactionData || !sk?.sendTransaction) {
    throw new Error("StarKey is missing createRawTransactionData/sendTransaction");
  }
  const accounts = (await sk.account?.()) ?? (await sk.connect());
  const sender = accounts?.[0];
  if (!sender) throw new Error("No StarKey account");
  const fq = `${ENV.PKG}::crypto_market::claim_after_settlement`;
  const m = fq.match(/^([^:]+)::([^:]+)::([^:]+)$/)!;
  const [_, addr, module, func] = m;
  const argsBcs = [
    bcsAddress(seriesObjectAddress),
    bcsU64(roundIdx),
  ];
  const payload: any[] = [
    sender,
    0,
    addr, module, func,
    [],
    argsBcs,
    { txExpiryTime: Math.floor(Date.now() / 1000) + 90 },
  ];
  const data = await sk.createRawTransactionData(payload);
  return await sk.sendTransaction({ data });
}

export function claimRoundTx(index: number) {
  return claimAfterSettlementTx(ENV.SERIES, BigInt(index));
}