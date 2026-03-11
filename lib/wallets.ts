// app/lib/wallets.ts
export type WalletType = "starkey" | null;

export function detectStarKey(): StarKeyProvider | null {
  if (typeof window === "undefined") return null;
  return window.starkey?.supra ?? null;
}

/**
 * Wait until StarKey is injected. Resolves ASAP if already present.
 * Uses the wallet’s init event (if any) + a short 3s poll safety net.
 */
export function waitForStarKey(timeoutMs = 3000): Promise<StarKeyProvider | null> {
  if (typeof window === "undefined") return Promise.resolve(null);

  const immediate = detectStarKey();
  if (immediate) return Promise.resolve(immediate);

  return new Promise((resolve) => {
    let done = false;

    const finish = (val: StarKeyProvider | null) => {
      if (done) return;
      done = true;
      window.removeEventListener("starkey#initialized", onInit as any);
      window.removeEventListener("supra#initialized", onInit as any);
      if (pollId) clearInterval(pollId);
      if (toId) clearTimeout(toId);
      resolve(val);
    };

    const onInit = () => {
      const p = detectStarKey();
      if (p) finish(p);
    };

    window.addEventListener("starkey#initialized", onInit as any, { once: true });
    window.addEventListener("supra#initialized", onInit as any, { once: true });

    // short, tight poll in case the wallet doesn’t dispatch an event
    let tries = 0;
    const pollId = window.setInterval(() => {
      const p = detectStarKey();
      if (p || ++tries > timeoutMs / 100) finish(p ?? null);
    }, 100);

    const toId = window.setTimeout(() => finish(null), timeoutMs);
  });
}

export function normalizeChainId(id: unknown): string | number | null {
  if (id == null) return null;
  const v: any = id as any;
  const raw = typeof v === "object" && "chainId" in v ? v.chainId : v;
  if (typeof raw === "number") return raw;
  if (typeof raw === "string") {
    const s = raw.trim();
    if (s.startsWith("0x") || s.startsWith("0X")) {
      const n = Number.parseInt(s, 16);
      return Number.isNaN(n) ? s : n;
    }
    const n = Number(s);
    return Number.isNaN(n) ? s : n;
  }
  return null;
}

export async function getStarKeyChainId(sk: StarKeyProvider): Promise<string | number | null> {
  try {
    if (!sk.getChainId) return null;
    const res = await sk.getChainId();
    const raw = (res as any)?.chainId ?? res;
    return normalizeChainId(raw);
  } catch {
    return null;
  }
}