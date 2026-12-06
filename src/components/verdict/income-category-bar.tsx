"use client";

import { CategoryBar } from "@/components/tremor/category-bar";
import { formatValue } from "@/lib/format";

/**
 * The hero's horizon-income split (SPEC-FE §2): a Tremor CategoryBar dividing
 * the selected arm's projected horizon income into fees and rewards with
 * text legends — more than one slice with labels rules out a donut. The bar
 * widths are the only numbers derived here, computed in exact BigInt string
 * space from the receipt's decimal strings (never float-parsed); every
 * displayed value is the receipt field through `formatValue`. When the
 * receipt excluded the reward (DR-3/ADR-6), the rewards legend renders the
 * typed reason — a disclosed exclusion, never a zero presented as a measured
 * absence.
 */

/**
 * The §6.2 exclusion wording, pinned here so the legend and the provenance
 * line cannot drift apart: the reason is receipt copy, rendered verbatim.
 */
export function rewardExclusionNote(excluded: string): string {
  return `rewards excluded: ${excluded}`;
}

/**
 * Exact decimal-string → scaled BigInt (digits only, no float parsing). Both
 * slices must be scaled on ONE shared grid: `scale` is the larger fraction
 * length, each fraction padded to it — per-value scaling would compare
 * unlike units whenever the two strings carry different fraction lengths
 * (trailing zeros are stripped in receipt decimal strings).
 */
function scaledUnits(value: string, scale: number): bigint {
  const [int = "0", frac = ""] = value.trim().split(".");
  return BigInt(`${int || "0"}${frac.padEnd(scale, "0")}`);
}

/** Slice percentage at 6-decimal precision from two exact BigInts. */
function slicePercent(value: bigint, total: bigint): number {
  if (total === BigInt(0)) return 0;
  return Number((value * BigInt("100000000")) / total) / 1_000_000;
}

function Legend({
  swatch,
  word,
  value,
}: {
  swatch: string;
  word: string;
  value: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <span aria-hidden className={`inline-block size-2 rounded-sm ${swatch}`} />
      <span className="text-subtle">{word}</span>
      <span className="font-mono tabular-nums text-foreground">{value}</span>
    </span>
  );
}

export function IncomeCategoryBar({
  feeIncomeB,
  rewardIncomeB,
  rewardExcluded,
}: {
  feeIncomeB: string;
  rewardIncomeB: string;
  rewardExcluded?: string;
}) {
  const feeFrac = feeIncomeB.trim().split(".")[1] ?? "";
  const rewardFrac = rewardIncomeB.trim().split(".")[1] ?? "";
  const scale = Math.max(feeFrac.length, rewardFrac.length);
  const feeUnits = scaledUnits(feeIncomeB, scale);
  const rewardUnits = rewardExcluded === undefined ? scaledUnits(rewardIncomeB, scale) : BigInt(0);
  const total = feeUnits + rewardUnits;
  return (
    <section aria-label="Income split" data-slot="income-split" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Legend swatch="bg-chart-1" word="fees" value={formatValue(feeIncomeB, "B")} />
        {rewardExcluded !== undefined ? (
          <span className="inline-flex items-center gap-1.5 text-sm">
            <span aria-hidden className="inline-block size-2 rounded-sm bg-chart-2 opacity-30" />
            <span className="text-subtle">rewards</span>
            <span className="text-subtle">{rewardExclusionNote(rewardExcluded)}</span>
          </span>
        ) : (
          <Legend swatch="bg-chart-2" word="rewards" value={formatValue(rewardIncomeB, "B")} />
        )}
      </div>
      {total === BigInt(0) ? (
        // Both slices at zero: an honest empty track, never a fabricated bar.
        <div aria-hidden className="h-2 w-full rounded-md bg-border-subtle" />
      ) : (
        <CategoryBar
          values={[slicePercent(feeUnits, total), slicePercent(rewardUnits, total)]}
          colors={["chart-1", "chart-2"]}
          showLabels={false}
        />
      )}
    </section>
  );
}
