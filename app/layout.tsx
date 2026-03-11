// app/layout.tsx
import type React from "react";
import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { Baloo_2 } from "next/font/google";
import "./globals.css";
import ProvidersWrapper from "./providers-wrapper";
import Background from "@/components/layout/Background";
import NavBar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";

const baloo2 = Baloo_2({
  subsets: ["latin"],
  variable: "--font-baloo-2",
  display: "swap",
});

export const metadata: Metadata = {
  title: "ToonSwap DEX | Supra EVM",
  description:
    "ToonSwap is a next-generation decentralized exchange (DEX) that transforms the way users interact, trade, and build communities—powered by Supra EVM.",
  icons: {
    icon: [
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/android-chrome-192x192.png", sizes: "192x192", type: "image/png" },
      { url: "/android-chrome-512x512.png", sizes: "512x512", type: "image/png" },
      { url: "/favicon.ico" },
    ],
    shortcut: "/favicon.ico",
    apple: "/apple-touch-icon.png",
  },
  manifest: "/site.webmanifest",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      suppressHydrationWarning
    >
      <body className={`font-sans ${baloo2.variable}`}>
        <ProvidersWrapper>
          <div className="relative min-h-screen">
            {/* global background layer */}
            <div className="fixed inset-0 z-0 pointer-events-none">
              <Background />
            </div>

            {/* page stack */}
            <div className="relative z-10 flex min-h-screen flex-col">
              <NavBar />
              <main className="flex-1">{children}</main>
              <Footer />
            </div>
          </div>
        </ProvidersWrapper>
      </body>
    </html>
  );
}