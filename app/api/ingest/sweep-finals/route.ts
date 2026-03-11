//app/api/ingest/sweep-finals/route.ts
import { NextResponse } from "next/server";
import { ENV, getCurrentIndex, getStartEnd } from "@/lib/supra-rpc";

export async function GET() {
  try {
    const cur = Number(await getCurrentIndex(ENV.SERIES));
    const candidates = [cur - 1, cur - 2, cur - 3].filter(n => n >= 0);
    const now = Math.floor(Date.now()/1000);

    await Promise.all(candidates.map(async (idx) => {
      const { end } = await getStartEnd(ENV.SERIES, BigInt(idx));
      const closeTs = Number(end) + Number(ENV.OPEN_SEC);
      if (now >= closeTs + 10) {
        await fetch(`${process.env.NEXT_PUBLIC_BASE_URL}/api/ingest/finalize?index=${idx}`, { method: "POST" }).catch(()=>{});
      }
    }));
    return NextResponse.json({ ok: true, checked: candidates });
  } catch (e:any) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}