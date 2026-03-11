//app/api/markets/outcome/route.ts
import { NextResponse } from "next/server";
import { ENV, getOutcomeView } from "@/lib/supra-rpc";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const index = searchParams.get("index");
  if (!index) return NextResponse.json({ error: "index required" }, { status: 400 });

  try {
    const outcome = await getOutcomeView(ENV.SERIES, BigInt(index));
    return NextResponse.json(outcome);
  } catch (e: any) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}