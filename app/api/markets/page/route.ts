// app/api/markets/page/route.ts
import { NextResponse } from "next/server";
import { ENV, getMarketsPage, type PageDirection } from "@/lib/supra-rpc";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);

  const series = searchParams.get("series") ?? ENV.SERIES;
  const cursor = searchParams.get("cursor");
  const size = searchParams.get("size");
  const dir = (searchParams.get("dir") ?? "back") as PageDirection;
  const includeResolution = (searchParams.get("includeResolution") ?? "false") === "true";
  const parallel = Number(searchParams.get("parallel") ?? "6");

  const n = Number(size);
  const pageSize = Number.isFinite(n) && n > 0 ? n : 10;

  try {
    const page = await getMarketsPage(series, {
      cursor,
      size: pageSize,
      dir,
      includeResolution,
      parallel,
    });
    return NextResponse.json(page, { status: 200 });
  } catch (e: any) {
    console.error("markets/page error:", e);
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}