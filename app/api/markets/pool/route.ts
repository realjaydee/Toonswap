// app/api/markets/pool/route.ts
import { NextRequest, NextResponse } from "next/server";
import { safeJson } from "@/lib/safeJson";

const RPC_URL = "https://rpc-mainnet.supra.com/rpc/v2/view";
const PKG    = process.env.NEXT_PUBLIC_PKG!;
const SERIES = process.env.NEXT_PUBLIC_SERIES!;

async function rpcView(fn: string, args: (string|number)[]) {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ function: fn, type_arguments: [], arguments: args.map(String) }),
    cache: "no-store",
  });
  const json = await safeJson(res, `rpc prize_pool (${fn})`);
  if (!json?.result) throw new Error("rpc: bad payload");
  return json.result as string[];
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const index = Number(url.searchParams.get("index") || "");
  if (!Number.isFinite(index)) return NextResponse.json({ error: "index required" }, { status: 400 });

  const prize = await rpcView(`${PKG}::crypto_market::prize_pool`, [SERIES, index]);
  // prize[0] is u64 string
  return NextResponse.json({ index, prizePoolRaw: String(prize[0] ?? "0") }, { headers: { "Cache-Control": "no-store" } });
}