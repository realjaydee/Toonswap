//app/components/layout/Navbar.tsx
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Sheet, SheetTrigger, SheetContent } from "@/components/ui/sheet";
import { useWallet } from "@/app/providers";

export default function NavBar() {
  const pathname = usePathname();
  const isCrosschain = pathname === "/" || pathname.startsWith("/crosschain");
  const isPrediction = pathname.startsWith("/prediction");

  const activeBtn =
    "bg-[#fe7b2a] hover:bg-[#fe7b2a] text-white px-6 py-2 font-bold border font-[family-name:var(--font-baloo-2)] border-[rgba(43,53,55,1)] rounded-xl";
  const inactiveBtn =
    "hover:bg-[#374244] hover:text-[#fe7b2a] text-white px-6 py-2 font-bold rounded-xl font-[family-name:var(--font-baloo-2)]";
  const baseMobile =
    "w-full flex justify-start h-10 px-4 rounded-xl font-[family-name:var(--font-baloo-2)]";
  const activeBtnMobile =
    "bg-[#fe7b2a] hover:bg-[#fe7b2a] text-white font-bold border border-[rgba(43,53,55,1)] " +
    baseMobile;
  const inactiveBtnMobile =
    "text-white hover:bg-[#485355] hover:text-[#fe7b2a] " + baseMobile;

  // 🔗 wallet state/actions
  const { connected, address, connect, disconnect, walletType } = useWallet();

  const shortAddr = address
    ? `${address.slice(0, 6)}...${address.slice(-4)}`
    : "";

  return (
    <header className="relative z-10 p-6">
      <div className="max-w-6xl mx-auto">
        <nav className="bg-[#374244] rounded-2xl px-6 flex items-center justify-between shadow-lg leading-7 py-5 border-2 border-4 border-[rgba(31,34,40,1)] font-[family-name:var(--font-baloo-2)]">
          {/* Left */}
          <div className="flex items-center space-x-6">
            <div className="flex items-center">
              <img src="/toonswap-logo.png" alt="ToonSwap Logo" className="h-10 w-auto max-[365px]:h-8 max-[330px]:h-6" />
            </div>

            <div className="bg-[#485355] p-1 flex items-center space-x-1 rounded-xl py-1 px-1 border-2 border-[rgba(43,53,55,1)] max-[915px]:hidden">
              <Button asChild variant={isCrosschain ? "default" : "ghost"} className={isCrosschain ? activeBtn : inactiveBtn}>
                <Link href="/crosschain" aria-current={isCrosschain ? "page" : undefined}>CrossChain</Link>
              </Button>

              <Button asChild variant={isPrediction ? "default" : "ghost"} className={isPrediction ? activeBtn : inactiveBtn}>
                <Link href="/prediction" aria-current={isPrediction ? "page" : undefined}>Prediction</Link>
              </Button>

              <Button
                variant="ghost"
                className="hover:bg-[#374244] hover:text-[#fe7b2a] text-white px-6 py-2 font-bold rounded-xl font-[family-name:var(--font-baloo-2)]"
                onClick={() => window.open("https://toonswaps-organization.gitbook.io/toonswap", "_blank")}
              >
                Docs
              </Button>
            </div>
          </div>

          {/* Right */}
          <div className="flex items-center space-x-3">
            <Button
              variant="ghost"
              size="icon"
              className="bg-[#485355] hover:bg-[#374244] text-white w-10 h-10 rounded-lg border border-[#2b3537] max-[915px]:hidden"
              onClick={() => window.open("https://t.me/toonswapsupra", "_blank")}
              aria-label="Telegram"
            >
              <svg width="20" height="17" viewBox="0 0 20 17" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M18.2183 13.2718C18.0713 14.0128 17.9186 14.7528 17.7792 15.4958C17.7197 15.8125 17.5909 16.0996 17.4478 16.3788C17.1624 16.9353 16.6263 17.1218 15.9297 16.9225C15.2764 16.735 14.7422 16.3147 14.1849 15.9486C13.3788 15.4198 12.5881 14.8633 11.8127 14.2881C11.0883 13.7503 10.3562 13.2244 9.59331 12.7469C9.41941 12.5969 9.23782 12.4568 9.07449 12.2969C8.56623 11.7987 8.53548 11.3695 8.97745 10.813C9.34159 10.3542 9.77394 9.96246 10.19 9.55595C11.6484 8.13217 13.1473 6.75279 14.5558 5.27672C14.7153 5.10997 14.8633 4.93237 15.0093 4.75378C15.1044 4.63834 15.1034 4.50119 15.0333 4.37391C14.9536 4.22985 14.8142 4.24366 14.6826 4.26142C14.5356 4.28214 14.4194 4.37588 14.2993 4.45481C11.8569 6.05521 9.46745 7.73651 7.06067 9.39315C6.89157 9.50957 6.72055 9.62304 6.54953 9.73651C5.74054 10.2713 4.87583 10.4114 3.9381 10.1637C2.87162 9.88254 1.81859 9.55792 0.78094 9.18298C0.702156 9.15437 0.626253 9.11688 0.550351 9.08037C-0.148144 8.73898 -0.185615 8.2407 0.460036 7.79176C0.64739 7.66152 0.849156 7.54608 1.05669 7.45531C6.11045 5.22146 11.1315 2.91066 16.2506 0.835671C16.9847 0.538681 17.7149 0.222943 18.4912 0.0591544C19.6019 -0.174689 20.1092 0.285104 19.9804 1.43261C19.8296 2.77548 19.6643 4.11737 19.4606 5.45235C19.0629 8.06113 18.6344 10.666 18.2183 13.2718Z" fill="currentColor"/>
              </svg>
            </Button>

            <Button
              variant="ghost"
              size="icon"
              className="bg-[#485355] hover:bg-[#374244] text-white w-10 h-10 rounded-lg border border-[#2b3537] max-[915px]:hidden"
              onClick={() => window.open("https://x.com/toonswapsupra", "_blank")}
              aria-label="X"
            >
              <svg width="19" height="16" viewBox="0 0 19 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M14.9636 0H17.8771L11.512 6.77744L19 16H13.137L8.54485 10.4066L3.29041 16H0.375191L7.18324 8.75077L0 0H6.01187L10.1628 5.11262L14.9636 0ZM13.9411 14.3754H15.5555L5.13466 1.53928H3.40226L13.9411 14.3754Z" fill="currentColor"/>
              </svg>
            </Button>

            {/* DESKTOP connect button (replaces your old one) */}
            {connected ? (
              <Button
                variant="default"
                className="bg-[#2b3537] hover:bg-[#2b3537]/90 text-white hover:text-[#fe7b2a] px-6 py-2 h-10 rounded-lg font-bold font-[family-name:var(--font-baloo-2)] max-[530px]:hidden"
                onClick={disconnect}
                title={`Disconnect ${walletType ?? ""}`}
              >
                {shortAddr}
              </Button>
            ) : (
              <Button
                variant="default"
                className="bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 text-white px-6 py-2 h-10 rounded-lg font-bold font-[family-name:var(--font-baloo-2)] max-[530px]:hidden"
                onClick={connect}
              >
                Connect Wallet
              </Button>
            )}

            {/* Mobile menu (unchanged trigger) */}
            <Sheet>
              <SheetTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="min-[915px]:hidden bg-[#485355] hover:bg-[#374244] text-white w-10 h-10 rounded-lg border border-[#2b3537]"
                  aria-label="Open menu"
                >
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                  </svg>
                </Button>
              </SheetTrigger>

              <SheetContent side="right" className="w-64 p-0 bg-[#374244] text-white border-l-2 border-[rgba(31,34,40,1)]">
                <div className="p-4 border-b border-[rgba(31,34,40,1)]">
                  <img src="/toonswap-logo.png" alt="ToonSwap" className="h-8 w-auto" />
                </div>

                <nav className="p-2 space-y-3">
                {/* CrossChain (mobile) */}
                    <Button asChild variant={isCrosschain ? "default" : "ghost"} className={isCrosschain ? activeBtnMobile : inactiveBtnMobile}>
                    <Link href="/crosschain">CrossChain</Link>
                    </Button>

                    {/* Prediction (mobile) */}
                    <Button asChild variant={isPrediction ? "default" : "ghost"} className={isPrediction ? activeBtnMobile : inactiveBtnMobile}>
                    <Link href="/prediction">Prediction</Link>
                    </Button>

                    {/* Docs (mobile) — add h-10 px-4 so it aligns */}
                    <Button
                    variant="ghost"
                    className="w-full flex justify-start h-10 px-4 rounded-xl hover:bg-[#485355] hover:text-[#fe7b2a] text-white"
                    onClick={() => window.open("https://toonswaps-organization.gitbook.io/toonswap", "_blank")}
                    >
                    Docs
                    </Button>
                  <div className="flex justify-center">
                    {/* MOBILE connect button (replaces your old one) */}
                    {connected ? (
                      <Button
                        variant="default"
                        className="bg-[#2b3537] hover:bg-[#2b3537]/90 text-white hover:text-[#fe7b2a] transition-colors px-6 py-2 h-10 rounded-lg font-bold font-[family-name:var(--font-baloo-2)] min-[530px]:hidden"
                        onClick={disconnect}
                        title={`Disconnect ${walletType ?? ""}`}
                      >
                        {shortAddr}
                      </Button>
                    ) : (
                      <Button
                        variant="default"
                        className="bg-[#fe7b2a] hover:bg-[#fe7b2a]/90 text-white px-6 py-2 h-10 rounded-lg font-bold font-[family-name:var(--font-baloo-2)] min-[530px]:hidden"
                        onClick={connect}
                      >
                        Connect Wallet
                      </Button>
                    )}
                  </div>

                  {/* socials unchanged ... */}
                  <div className="flex justify-center gap-2">
                    {/* Telegram */}
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Telegram"
                      className="bg-[#485355] hover:bg-[#374244] text-white w-10 h-10 rounded-lg border border-[#2b3537]"
                      onClick={() => window.open("https://t.me/toonswapsupra", "_blank")}
                    >
                      <svg width="20" height="17" viewBox="0 0 20 17" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                        <path d="M18.2183 13.2718C18.0713 14.0128 17.9186 14.7528 17.7792 15.4958C17.7197 15.8125 17.5909 16.0996 17.4478 16.3788C17.1624 16.9353 16.6263 17.1218 15.9297 16.9225C15.2764 16.735 14.7422 16.3147 14.1849 15.9486C13.3788 15.4198 12.5881 14.8633 11.8127 14.2881C11.0883 13.7503 10.3562 13.2244 9.59331 12.7469C9.41941 12.5969 9.23782 12.4568 9.07449 12.2969C8.56623 11.7987 8.53548 11.3695 8.97745 10.813C9.34159 10.3542 9.77394 9.96246 10.19 9.55595C11.6484 8.13217 13.1473 6.75279 14.5558 5.27672C14.7153 5.10997 14.8633 4.93237 15.0093 4.75378C15.1044 4.63834 15.1034 4.50119 15.0333 4.37391C14.9536 4.22985 14.8142 4.24366 14.6826 4.26142C14.5356 4.28214 14.4194 4.37588 14.2993 4.45481C11.8569 6.05521 9.46745 7.73651 7.06067 9.39315C6.89157 9.50957 6.72055 9.62304 6.54953 9.73651C5.74054 10.2713 4.87583 10.4114 3.9381 10.1637C2.87162 9.88254 1.81859 9.55792 0.78094 9.18298C0.702156 9.15437 0.626253 9.11688 0.550351 9.08037C-0.148144 8.73898 -0.185615 8.2407 0.460036 7.79176C0.64739 7.66152 0.849156 7.54608 1.05669 7.45531C6.11045 5.22146 11.1315 2.91066 16.2506 0.835671C16.9847 0.538681 17.7149 0.222943 18.4912 0.0591544C19.6019 -0.174689 20.1092 0.285104 19.9804 1.43261C19.8296 2.77548 19.6643 4.11737 19.4606 5.45235C19.0629 8.06113 18.6344 10.666 18.2183 13.2718Z" fill="currentColor"/>
                      </svg>
                    </Button>

                    {/* X */}
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="X"
                      className="bg-[#485355] hover:bg-[#374244] text-white w-10 h-10 rounded-lg border border-[#2b3537]"
                      onClick={() => window.open("https://x.com/toonswapsupra", "_blank")}
                    >
                      <svg width="19" height="16" viewBox="0 0 19 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                        <path d="M14.9636 0H17.8771L11.512 6.77744L19 16H13.137L8.54485 10.4066L3.29041 16H0.375191L7.18324 8.75077L0 0H6.01187L10.1628 5.11262L14.9636 0ZM13.9411 14.3754H15.5555L5.13466 1.53928H3.40226L13.9411 14.3754Z" fill="currentColor"/>
                      </svg>
                    </Button>
                  </div>
                </nav>
              </SheetContent>
            </Sheet>
          </div>
        </nav>
      </div>
    </header>
  );
}