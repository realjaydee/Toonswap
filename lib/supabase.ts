//app/lib/supabase.ts
import { createClient } from "@supabase/supabase-js";

const url  = process.env.SUPABASE_URL!;
const anon = process.env.SUPABASE_ANON_KEY!;
const svc  = process.env.SUPABASE_SERVICE_ROLE_KEY!;

export function supabaseAnon() {
  return createClient(url, anon, { auth: { persistSession: false } });
}

export function supabaseAdmin() {
  return createClient(url, svc, { auth: { persistSession: false } });
}