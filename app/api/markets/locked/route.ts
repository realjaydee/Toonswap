// app/api/markets/locked/route.ts
import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json({ error: "Deprecated: Use DB for locked prices" }, { status: 404 });
}