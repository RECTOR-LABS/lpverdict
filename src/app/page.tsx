import { MintInput } from "@/components/landing/mint-input";
import { RejectionLegendLink } from "@/components/landing/rejection-legend-link";

// Build-time prerendered HTML cannot embed a per-request nonce, so under the
// §10 `script-src 'nonce-…' 'strict-dynamic'` policy a static landing never
// hydrates and the mint entry — the product's primary input path — is dead.
// Rendering per request keeps this page on the nonce-stamped path (Task 56
// review ruling; the vitest hygiene suite pins this export).
export const dynamic = "force-dynamic";

/**
 * The landing screen (SPEC-UIUX §4 screen 1): one-line product statement, the
 * not-a-planner line, the mint input, the deterministic demo candidate, and
 * the plain-language legend link — single column, mobile first. Every number
 * that later appears on a verdict screen is a receipt field; this screen
 * computes nothing and previews nothing but the discovery walk's mint.
 */
export default function LandingPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-8 px-4 py-16">
      <header className="flex flex-col gap-3">
        <h1 className="font-mono text-xl font-semibold tracking-tight">LPVerdict</h1>
        <p className="text-sm">
          Action verdicts with reproducible receipts for Orca Whirlpools liquidity positions.
        </p>
        <p className="text-sm text-subtle">
          Not a planner, not a screener: one position in, one verdict out.
        </p>
        <p className="text-sm text-subtle">
          Nothing is evaluated until you load a position — the verdict is computed for the position
          you choose, with its evidence.
        </p>
      </header>
      <MintInput />
      <RejectionLegendLink />
    </main>
  );
}
