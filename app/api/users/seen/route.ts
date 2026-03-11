//app/api/users/seen/route.ts
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export async function POST(req: Request) {
  const { searchParams } = new URL(req.url);
  const addr = (searchParams.get("addr") ?? "").toLowerCase();
  if (!addr) return NextResponse.json({ error: "addr required" }, { status: 400 });

  const db = supabaseAdmin();
  const { error } = await db.from("users").upsert({ wallet: addr }, { onConflict: "wallet" });
  if (error) return NextResponse.json({ error: String(error.message) }, { status: 500 });
  return NextResponse.json({ ok: true });
}