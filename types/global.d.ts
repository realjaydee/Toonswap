// app/types/global.d.ts
export {};

declare global {
  interface StarKeyProvider {
    // connection
    connect: () => Promise<string[]>;
    disconnect: () => Promise<void>;
    account?: () => Promise<string[]>;                  // ✅ docs call this account()
    getChainId?: () => Promise<string | number | { chainId: string | number }>;
    changeNetwork?: (opts: { chainId: string }) => Promise<void>;

    // tx helpers per docs
    createRawTransactionData?: (payload: any[]) => Promise<Uint8Array>;
    sendTransaction?: (args: { data: Uint8Array }) => Promise<string>;

    // generic request remains optional
    request?: (args: { method: string; params?: any }) => Promise<any>;

    // events (spellings vary across wallets; keep both)
    on?: (
      event: "accountChanged" | "accountsChanged" | "networkChanged" | "chainChanged" | "disconnect",
      cb: (...args: any[]) => void
    ) => void;
    removeListener?: (event: string, cb: (...args: any[]) => void) => void;
  }

  interface Window {
    starkey?: { supra?: StarKeyProvider };
  }
}