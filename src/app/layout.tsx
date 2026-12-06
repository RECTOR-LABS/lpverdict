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

export const metadata: Metadata = {
  title: "LPVerdict",
  description:
    "Action verdicts with reproducible receipts for Orca Whirlpools liquidity positions.",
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
