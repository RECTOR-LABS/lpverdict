import type { Metadata } from "next";

export const metadata: Metadata = { title: "Plain-language legend — LPVerdict" };

// Same rationale as the landing page: prerendered HTML carries no per-request
// nonce, so under the §10 strict-dynamic script policy a static legend never
// hydrates. Rendering per request keeps it on the nonce-stamped path.
export const dynamic = "force-dynamic";

/**
 * The plain-language legend (SPEC-UIUX §5): all ten rows, verbatim, one click
 * from the landing input and from every verdict surface.
 */
const LEGEND_ROWS: readonly { term: string; plain: string }[] = [
  { term: "UNCERTAIN", plain: "We can't prove the numbers — no recommendation." },
  {
    term: "robust",
    plain: "Better than waiting in every core scenario, and fails under no stress cell.",
  },
  { term: "conditional", plain: "Right in normal cases, fails under stress — failing cells shown." },
  { term: "not supportable", plain: "The evidence does not back any action." },
  {
    term: "REBALANCE_INFEASIBLE_FUNDS",
    plain: "The fee payer lacks SOL for the move — the rebalance arm is removed, not faked.",
  },
  {
    term: "REBALANCE_INFEASIBLE_RESIDUAL",
    plain: "No same-width range fits this inventory without stranding too much value — best attempt shown.",
  },
  {
    term: "ACTIVE_SHARE_WARNING / ACTIVE_SHARE_UNSUPPORTED",
    plain:
      "This position is a large share of the pool's active liquidity, so fee-share projections are less reliable.",
  },
  {
    term: "SINGLE_TOKEN_RANGE_EXPOSURE",
    plain:
      "Nearly all value is in one token. Reducing liquidity does not change that; only exiting the range position does — and it leaves the tokens themselves.",
  },
  {
    term: "Rewards line (per arm)",
    plain:
      "Projected income splits into fees and rewards. Rewards excluded — <typed reason> — means income shown is fees only, because an active reward's onchain state is unknown or unsupported.",
  },
  {
    term: "REWARD_VALUATION_UNSUPPORTED",
    plain:
      "A pool reward token has no usable price right now — no income is invented for it, so no verdict is issued.",
  },
];

export default function LegendPage() {
  return (
    <main className="mx-auto w-full max-w-md px-4 py-16">
      <h1 className="font-mono text-xl font-semibold tracking-tight">Plain-language legend</h1>
      <p className="mt-2 text-sm text-subtle">
        Every verdict term and typed state, in plain language. Jargon on any screen links here.
      </p>
      <dl className="mt-8 flex flex-col gap-5">
        {LEGEND_ROWS.map((row) => (
          <div key={row.term} className="border-l-2 border-border-subtle pl-4">
            <dt className="font-mono text-sm">{row.term}</dt>
            <dd className="mt-1 text-sm text-subtle">{row.plain}</dd>
          </div>
        ))}
      </dl>
    </main>
  );
}
