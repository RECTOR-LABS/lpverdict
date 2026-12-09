"use client";

import {
  ArrowLeftRight,
  CircleHelp,
  CircleSlash,
  Clock,
  LogOut,
  ShieldCheck,
  TrendingDown,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

import { Badge } from "@/components/tremor/badge";
import { IncomeCategoryBar } from "@/components/verdict/income-category-bar";
import { ProvenanceLine } from "@/components/verdict/provenance-line";
import { formatDelta, formatValue } from "@/lib/format";
import { verdictPlainSentence } from "@/components/verdict/copy";
import type { ConfidenceCategory, VerdictReceipt, VerdictOutcome } from "@/schema/receipt";

/**
 * The verdict hero (SPEC-FE §6.1, SPEC-UIUX §1a signature moment): the
 * outcome and confidence as text + icon (never color-only), UNCERTAIN
 * occupying the verdict slot at full prominence with its plain-language
 * legend inline, the large tabular net number with its delta badge, the
 * arithmetic provenance line, and the fees/rewards income split. Every
 * number on screen is a receipt field — the headline is the selected arm's
 * net value at the core cell priced at the current price, and the delta is
 * that cell's own Δ vs WAIT. Render-only: no verdict, scenario or hash math.
 *
 * Register (SPEC-UIUX §1a): pure-black hero, mono-forward tabular numerals,
 * the blur-in reveal honoring reduced-motion, terse verdict copy.
 */

type Receipt = VerdictReceipt;
type Cell = Receipt["cells"][number];

const UNCERTAIN_LEGEND = "We can't prove the numbers: no recommendation.";
const CONDITIONAL_LEGEND = "Right in normal cases, fails under stress: failing cells shown.";

const OUTCOME_ICONS: Record<VerdictOutcome, LucideIcon> = {
  WAIT: Clock,
  REBALANCE: ArrowLeftRight,
  REDUCE: TrendingDown,
  EXIT: LogOut,
  UNCERTAIN: CircleHelp,
};

const CONFIDENCE_ICONS: Record<ConfidenceCategory, LucideIcon> = {
  robust: ShieldCheck,
  conditional: TriangleAlert,
  "not supportable": CircleSlash,
};

/** The §6.1 outcome label set; REBALANCE carries its confidence word. */
function outcomeLabel(receipt: Receipt): string {
  if (receipt.outcome === "UNCERTAIN") return "UNCERTAIN";
  if (receipt.selectedAction === "REBALANCE") {
    return `REBALANCE ${receipt.confidence}`;
  }
  return receipt.selectedAction;
}

/**
 * The core cell priced at the current price — the hero's anchor. Receipt
 * order is deterministic, so the first match is the stable choice.
 */
function currentPriceCell(receipt: Receipt): Cell | null {
  return receipt.cells.find((cell) => cell.core && cell.price === receipt.current.priceP0) ?? null;
}

function OutcomeIcon({ icon, className }: { icon: LucideIcon; className?: string }) {
  const Icon = icon;
  return <Icon aria-hidden className={className} />;
}

function VerdictSlot({ receipt }: { receipt: Receipt }) {
  const label = outcomeLabel(receipt);
  const outcomeIcon = OUTCOME_ICONS[receipt.outcome];
  const confidenceIcon = CONFIDENCE_ICONS[receipt.confidence];
  const uncertain = receipt.outcome === "UNCERTAIN";
  const legend =
    receipt.outcome === "UNCERTAIN"
      ? UNCERTAIN_LEGEND
      : receipt.confidence === "conditional"
        ? CONDITIONAL_LEGEND
        : null;
  return (
    <div aria-label="Verdict outcome" data-slot="verdict-outcome" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="inline-flex items-center gap-2 text-emphasis">
          {uncertain ? (
            // §5: UNCERTAIN occupies the slot at full prominence as an
            // outlined badge in neutral ink — never a warning below a
            // recommendation, never error-red.
            <span
              data-slot="uncertain-badge"
              className="inline-flex items-center gap-2 rounded-md border border-border-emphasis px-3 py-1.5 font-mono text-3xl"
            >
              <OutcomeIcon icon={outcomeIcon} className="size-7" />
              {label}
            </span>
          ) : (
            <span className="inline-flex items-center gap-2 font-mono text-3xl">
              <OutcomeIcon icon={outcomeIcon} className="size-7" />
              {label}
            </span>
          )}
          {/* The confidence word as text + icon (F-17); for REBALANCE the
              word already rides in the label, so the chip shows the icon. */}
          <span className="inline-flex items-center gap-1.5 font-mono text-sm text-subtle">
            <OutcomeIcon icon={confidenceIcon} className="size-4" />
            {receipt.selectedAction === "REBALANCE" && !uncertain ? null : receipt.confidence}
          </span>
        </h2>
      </div>
      {legend !== null ? <p className="text-sm text-foreground">{legend}</p> : null}
    </div>
  );
}

function ReceiptHashes({ receipt }: { receipt: Receipt }) {
  return (
    <div
      aria-label="Receipt hashes"
      data-slot="verdict-hashes"
      className="flex flex-col gap-1 font-mono text-xs"
    >
      <div className="flex gap-2">
        <span className="shrink-0 text-subtle">verdictHash</span>
        <span className="break-all tabular-nums text-foreground">{receipt.verdictHash}</span>
      </div>
      <div className="flex gap-2">
        <span className="shrink-0 text-subtle">evaluationHash</span>
        <span className="break-all tabular-nums text-foreground">{receipt.evaluationHash}</span>
      </div>
    </div>
  );
}

/** The headline net number, its delta badge, provenance line and income split. */
function Headline({ receipt, cell }: { receipt: Receipt; cell: Cell }) {
  const action = receipt.selectedAction;
  const net = cell.netValue[action];
  // Δ vs WAIT at the same paired cell; WAIT itself is the anchor and has none.
  const delta = action === "WAIT" ? undefined : cell.delta[action];
  const deltaBadge = delta === undefined ? null : formatDelta(delta);
  // A UNCERTAIN never reads as a recommendation: the arm name stays off the
  // headline whenever the outcome is UNCERTAIN.
  const headline = `${receipt.outcome === "UNCERTAIN" ? "" : `${action} `}projected net value, ${receipt.horizonDays}-day horizon`;
  return (
    <>
      <div
        aria-label="Projected net value"
        data-slot="net-value"
        className="flex items-baseline gap-3"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs text-subtle">{headline}</span>
          <span className="font-mono text-4xl tabular-nums text-emphasis">
            {formatValue(net, "B")}
          </span>
        </div>
        {deltaBadge !== null ? (
          <Badge
            variant={deltaBadge.direction}
            data-slot="net-delta"
            data-direction={deltaBadge.direction}
            className="font-mono tabular-nums"
          >
            {deltaBadge.text}
          </Badge>
        ) : null}
      </div>
      <ProvenanceLine receipt={receipt} cell={cell} />
      <IncomeCategoryBar
        feeIncomeB={cell.feeIncome[action]}
        rewardIncomeB={cell.rewardIncome[action]}
        {...(cell.rewardExcluded === undefined ? {} : { rewardExcluded: cell.rewardExcluded })}
      />
    </>
  );
}

export function VerdictHero({ receipt }: { receipt: Receipt }) {
  const cell = currentPriceCell(receipt);
  return (
    <section
      aria-label="Verdict hero"
      data-slot="verdict-hero"
      className="animate-fade-in-blur motion-reduce:animate-none flex flex-col gap-4 rounded-md border border-border-subtle p-4"
    >
      <p data-slot="verdict-plain-sentence" className="text-sm">
        {verdictPlainSentence(receipt.outcome)}
      </p>
      <VerdictSlot receipt={receipt} />
      <details data-slot="verdict-hashes-disclosure">
        <summary className="text-xs text-subtle">Technical detail</summary>
        <ReceiptHashes receipt={receipt} />
      </details>
      {cell === null ? (
        <p data-slot="net-empty" className="text-sm text-subtle">
          No paired core cell at the current price in this receipt; the comparison table carries the
          scenario rows.
        </p>
      ) : (
        <Headline receipt={receipt} cell={cell} />
      )}
    </section>
  );
}
