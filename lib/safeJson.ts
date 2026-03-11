//app/lib/safeJson.ts
export async function safeJson(res: Response, label: string, opts?: { allow404?: boolean }) {
  const raw = await res.text().catch(() => "");
  if (opts?.allow404 && res.status === 404) return null;

  if (!res.ok) {
    throw new Error(`[${label}] ${res.status} ${res.statusText}: ${raw.slice(0, 200)}`);
  }
  if (!raw.trim()) {
    throw new Error(`[${label}] 200 OK but empty body`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`[${label}] invalid JSON: ${raw.slice(0, 200)}`);
  }
}