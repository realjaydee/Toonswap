// app/api/ingest/sweep-locks/route.ts
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { ENV, getCurrentIndex, getStartEnd } from "@/lib/supra-rpc";

export async function GET() {
  try {
    const cur = Number(await getCurrentIndex(ENV.SERIES));
    const candidates = [cur - 1, cur - 2, cur - 3].filter(n => n >= 0);

    const h = headers();
    const proto = h.get("x-forwarded-proto") ?? "http";
    const host  = h.get("x-forwarded-host") ?? h.get("host");
    const origin = `${proto}://${host}`;

    await Promise.all(candidates.map(async (idx) => {
      const { end } = await getStartEnd(ENV.SERIES, BigInt(idx));
      const now = Math.floor(Date.now()/1000);
      if (now >= Number(end) + 10) {
        const url = new URL(`/api/ingest/lock?index=${idx}`, origin);
        await fetch(url, { method: "POST" }).catch(()=>{});
      }
    }));

    return NextResponse.json({ ok: true, checked: candidates });
  } catch (e:any) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}