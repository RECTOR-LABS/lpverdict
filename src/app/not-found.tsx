import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Not found — LPVerdict" };

// Same rationale as the landing and legend pages: `/_not-found` prerendered
// by default carries no per-request nonce, so under the §10 strict-dynamic
// script policy a static 404 never hydrates. Rendering per request keeps it
// on the nonce-stamped path (Task 56 review ruling).
export const dynamic = "force-dynamic";

/**
 * The root not-found surface: the app has a handful of pages, so a wrong
 * address gets one terse line and the way back — the receipt-fallback
 * register, no invented navigation.
 */

const LINK_CLASS =
  "text-foreground underline decoration-border-subtle underline-offset-2 transition-colors duration-150 ease-out-expo hover:text-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export default function NotFound() {
  return (
    <main
      aria-label="Page not found"
      className="flex flex-col gap-2 rounded-md border border-border-subtle p-4"
    >
      <h1 className="font-mono text-sm font-semibold tracking-tight">NOT_FOUND</h1>
      <p className="text-sm text-subtle">
        No page lives at this address. Start from the landing input, or read the plain-language
        legend.
      </p>
      <p className="flex gap-3 text-sm">
        <Link href="/" className={LINK_CLASS}>
          Landing
        </Link>
        <Link href="/legend" className={LINK_CLASS}>
          Legend
        </Link>
      </p>
    </main>
  );
}
