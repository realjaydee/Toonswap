// app/api/supra/view/route.ts
import { NextResponse } from "next/server";

function buildViewURL(base: string) {
  const b = (base || "").replace(/\/+$/, "");
  return /\/rpc\/v\d+$/.test(b) ? `${b}/view` : `${b}/rpc/v2/view`;
}

export async function POST(req: Request) {
  const rpc = process.env.NEXT_PUBLIC_RPC;
  if (!rpc) {
    return NextResponse.json({ error: "Missing NEXT_PUBLIC_RPC" }, { status: 500 });
  }

  const body = await req.text();
  const upstream = await fetch(buildViewURL(rpc), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    cache: "no-store",
  });

  const text = await upstream.text();
  return new NextResponse(text, {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") || "application/json",
    },
  });
}