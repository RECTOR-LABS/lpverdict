import { MintInput } from "@/components/landing/mint-input";
import { RejectionLegendLink } from "@/components/landing/rejection-legend-link";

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
      </header>
      <MintInput />
      <RejectionLegendLink />
    </main>
  );
}
