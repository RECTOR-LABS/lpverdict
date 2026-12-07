import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { CommandPalette } from "@/components/layout/command-palette";
import { DisclaimerFooter } from "@/components/layout/disclaimer-footer";
import { Toaster } from "@/components/ui/sonner";

import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-inter",
});

// SPEC-UIUX §1b: the production domain is canonical everywhere, og tags
// included; it is pinned rather than env-wired (no declared env name exists
// for it).
const BASE_URL = new URL("https://lpverdict.rectorspace.com");

export const metadata: Metadata = {
  metadataBase: BASE_URL,
  title: "LPVerdict",
  description:
    "Action verdicts with reproducible receipts for Orca Whirlpools liquidity positions.",
  icons: {
    icon: [
      { url: "/brand/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "16x16 32x32", type: "image/x-icon" },
      { url: "/pwa-192.png", sizes: "192x192", type: "image/png" },
      { url: "/pwa-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    title: "LPVerdict",
    description:
      "Action verdicts with reproducible receipts for Orca Whirlpools liquidity positions.",
    siteName: "LPVerdict",
    images: [
      {
        url: "/brand/og-image.png",
        width: 1200,
        height: 630,
        alt: "LPVerdict verdict hero: REBALANCE projected net value over its arithmetic provenance trace",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className={`${inter.variable} flex min-h-screen flex-col font-sans antialiased`}>
        <div className="flex flex-1 flex-col">{children}</div>
        <DisclaimerFooter />
        {/* Every async mutation frames as sonner loading/success/error,
            bottom-center (SPEC-FE §1); the palette renders on `/` regardless
            of route, opened through the shortcut registry. */}
        <Toaster position="bottom-center" />
        <CommandPalette />
      </body>
    </html>
  );
}
