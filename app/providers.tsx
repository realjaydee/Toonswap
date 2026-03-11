// app/providers.tsx
"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { detectStarKey, waitForStarKey, WalletType, getStarKeyChainId, normalizeChainId } from "@/lib/wallets";
import { SWRConfig } from "swr";

type WalletContextType = {
  walletType: WalletType;
  address: string | null;
  accounts: string[];
  chainId: string | number | null;
  connected: boolean;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  switchToSupraTestnet: () => Promise<void>;
};

const WalletContext = createContext<WalletContextType | undefined>(undefined);

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [walletType, setWalletType] = useState<WalletType>(null);
  const [accounts, setAccounts] = useState<string[]>([]);
  const [chainId, setChainId] = useState<string | number | null>(null);

  const connected = accounts.length > 0;
  const address = connected ? accounts[0] : null;

  const starkeyRef = useRef<StarKeyProvider | null>(null);

  // ---- Initial detection (event + polling) AND late injection recovery
  useEffect(() => {
    let cancelled = false;

    const prime = async () => {
      // 1) wait briefly for injection on Vercel
      const sk = (await waitForStarKey(3000)) ?? detectStarKey();
      if (cancelled) return;
      if (!sk) return; // wallet not installed / no injection

      starkeyRef.current = sk;

      // Try silent restore
      try {
        const accs = (await sk.account?.()) ?? (await sk.getAccounts?.());
        if (accs?.length) {
          setAccounts(accs);
          setWalletType("starkey");
        }
      } catch {}

      try {
        const id = await getStarKeyChainId(sk);
        if (id != null) setChainId(id);
      } catch {}
    };

    prime();

    // 2) Also listen for “initialized” events if they come later
    const onInit = () => {
      const sk = detectStarKey();
      if (!sk) return;
      starkeyRef.current = sk;
      (async () => {
        try {
          const accs = (await sk.account?.()) ?? (await sk.getAccounts?.());
          if (accs?.length) {
            setAccounts(accs);
            setWalletType("starkey");
          }
        } catch {}
        try {
          const id = await getStarKeyChainId(sk);
          if (id != null) setChainId(id);
        } catch {}
      })();
    };

    window.addEventListener("starkey#initialized", onInit as any);
    window.addEventListener("supra#initialized", onInit as any);

    return () => {
      cancelled = true;
      window.removeEventListener("starkey#initialized", onInit as any);
      window.removeEventListener("supra#initialized", onInit as any);
    };
  }, []);

  // ---- Subscribe to wallet events once we have a provider
  useEffect(() => {
    const sk = starkeyRef.current;
    if (!sk?.on) return;

    const onSkAccounts = (accs: string[]) => setAccounts(accs ?? []);
    const onSkNetwork = (info: any) => setChainId(normalizeChainId(info?.chainId ?? info));
    const onSkDisconnect = () => { setAccounts([]); setWalletType(null); setChainId(null); };

    sk.on("accountChanged", onSkAccounts);
    sk.on("accountsChanged", onSkAccounts);
    sk.on("networkChanged", onSkNetwork);
    sk.on("chainChanged", onSkNetwork);
    sk.on("disconnect", onSkDisconnect);

    return () => {
      sk.removeListener?.("accountChanged", onSkAccounts);
      sk.removeListener?.("accountsChanged", onSkAccounts);
      sk.removeListener?.("networkChanged", onSkNetwork);
      sk.removeListener?.("chainChanged", onSkNetwork);
      sk.removeListener?.("disconnect", onSkDisconnect);
    };
  }, [starkeyRef.current]); // re-run if provider appears later

  const connect = useCallback(async () => {
    const sk = starkeyRef.current ?? detectStarKey();
    if (!sk) {
      window.open("https://starkey.app", "_blank", "noopener,noreferrer"); // docs suggestion
      return;
    }

    // Prefer native connect(); fall back to EIP-1193
    let accs: string[] = [];
    try { accs = (await sk.connect?.()) ?? []; } catch {}
    if (!accs.length && sk.request) {
      try { accs = await sk.request({ method: "eth_requestAccounts" }); } catch {}
    }

    setAccounts(accs ?? []);
    if (accs?.length) setWalletType("starkey");

    // Switch to Supra testnet (id "6"); provide EIP-1193 fallback
    try {
      await sk.changeNetwork?.({ chainId: "8" });
    } catch {
      try { await sk.request?.({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x8" }] }); } catch {}
    }

    try {
      const id = await getStarKeyChainId(sk);
      if (id != null) setChainId(id);
    } catch {}
  }, []);

  const disconnect = useCallback(async () => {
    try { await starkeyRef.current?.disconnect?.(); } catch {}
    setAccounts([]); setWalletType(null); setChainId(null);
  }, []);

  const switchToSupraTestnet = useCallback(async () => {
    const sk = starkeyRef.current ?? detectStarKey();
    if (!sk) return;

    try {
      await sk.changeNetwork?.({ chainId: "8" });
    } catch {
      try { await sk.request?.({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x8" }] }); } catch {}
    }

    try {
      const id = await getStarKeyChainId(sk);
      if (id != null) setChainId(id);
    } catch {}
  }, []);

  const value = useMemo(
    () => ({ walletType, address, accounts, chainId, connected, connect, disconnect, switchToSupraTestnet }),
    [walletType, address, accounts, chainId, connected, connect, disconnect, switchToSupraTestnet]
  );

  return (
  <SWRConfig
    value={{
      // Single JSON fetcher (throws on !ok)
      fetcher: async (url: string) => {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
        // some endpoints may not return JSON; if all yours do, keep this:
        return r.json();
      },
      // Stop surprise background revalidations
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      // Aggressive dedupe window: identical keys within this interval share one request
      dedupingInterval: 8000,
      // Throttle focus events (if you later enable revalidateOnFocus)
      focusThrottleInterval: 60_000,
      // Keep retries gentle / optional
      errorRetryInterval: 8000,
      shouldRetryOnError: false,
      // Stable in-memory cache provider (helps SSR/CSR parity in Next)
      provider: () => new Map(),
    }}
  >
    <WalletContext.Provider value={value}>{children}</WalletContext.Provider>
  </SWRConfig>
);
}

export function useWallet() {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used within <WalletProvider>");
  return ctx;
}