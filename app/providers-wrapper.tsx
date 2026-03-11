//app/providers-wrapper.tsx
"use client";

import { WalletProvider } from "./providers";

export default function ProvidersWrapper({ children }: { children: React.ReactNode }) {
  return <WalletProvider>{children}</WalletProvider>;
}