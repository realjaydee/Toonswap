// app/api/markets/stake/route.ts
import { NextResponse } from "next/server";
import { getStakeByAddress, ENV } from "@/lib/supra-rpc";

const CACHE_HEADERS = { "Cache-Control": "s-maxage=10, stale-while-revalidate=50" };

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const index = searchParams.get("index");
  const addr  = searchParams.get("addr");
  if (!addr) return NextResponse.json({ error: "addr required" }, { status: 400 });

  try {
    const i = index ? BigInt(index) : 0n;
    const { up, down } = await getStakeByAddress(ENV.SERIES, i, addr);
    return NextResponse.json({ upRaw: up.toString(), downRaw: down.toString() }, { headers: CACHE_HEADERS });
  } catch (e: any) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}