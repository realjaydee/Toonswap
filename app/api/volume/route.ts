import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;

// ✅ Use service role on the server (bypasses RLS safely; NEVER expose it to client)
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const DEFAULT_PKG = String(process.env.NEXT_PUBLIC_PKG).toLowerCase();

const DEFAULT_SCOPE = 'ALL';

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);

    // Normalize to match DB rows exactly
    const pkg = String(searchParams.get('pkg') || DEFAULT_PKG).toLowerCase();
    const scope = String(searchParams.get('scope') || DEFAULT_SCOPE).toUpperCase();
    const hours = Math.max(1, Math.min(720, Number(searchParams.get('hours') || '168')));

    const key = SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY;
    const sb = createClient(SUPABASE_URL, key, { auth: { persistSession: false } });

    // ✅ Use cumulative snapshot (seed-free total) if available
    const snap = await sb
      .from('volume_events_state')
      .select('total_quants')
      .eq('pkg_addr', pkg)
      .eq('scope_key', scope)
      .maybeSingle();

    if (snap.error && snap.error.code !== 'PGRST116') throw snap.error; // ignore "0 rows" code

    // Hourly history for charts
    const since = new Date(Date.now() - hours * 3600_000).toISOString();
    const hist = await sb
      .from('volume_hourly')
      .select('hour,total_quants')
      .eq('pkg_addr', pkg)
      .eq('scope_key', scope)
      .gte('hour', since)
      .order('hour', { ascending: true });

    if (hist.error) throw hist.error;

    // Fallback to latest hourly row if snapshot missing
    let latest: { hour: string | null; total_quants: string | number | null } | null = null;

    if (snap.data && snap.data.total_quants != null) {
      latest = { hour: null, total_quants: snap.data.total_quants };
    } else {
      const latestHour = await sb
        .from('volume_hourly')
        .select('hour,total_quants')
        .eq('pkg_addr', pkg)
        .eq('scope_key', scope)
        .order('hour', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestHour.error && latestHour.error.code !== 'PGRST116') throw latestHour.error;
      latest = latestHour.data || null;
    }

    return NextResponse.json(
      {
        pkg_addr: pkg,
        scope_key: scope,
        latest,          // ⬅️ your page reads latest.total_quants — preserved
        hourly: hist.data || [],
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (e: any) {
    return NextResponse.json({ error: e.message || String(e) }, { status: 500 });
  }
}