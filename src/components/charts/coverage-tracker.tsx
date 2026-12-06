"use client";

import { Tracker, type TrackerBlockProps } from "@/components/tremor/tracker";
import { formatValue, fractionToPercent } from "@/lib/format";
import type { VerdictReceipt } from "@/schema/receipt";

/**
 * The coverage tracker (SPEC-UIUX §4 screen 6): one Tremor Tracker block per
 * receipt day window, tooltip = the window with its returned/swap coverage
 * and OHLCV lag; the per-day text alternative below the strip carries the
 * same fields, so the strip never reads by shade alone. Block shade follows
 * the §6.15 returned-coverage gates (90% INSUFFICIENT_HISTORY floor).
 */

type CoverageDay = VerdictReceipt["coverageDays"][number];

/** Display shade by the §6.15 returned-coverage thresholds (static classes). */
function blockColor(day: CoverageDay): string {
  const returned = Number.parseFloat(day.returnedCoverage);
  if (returned >= 0.9) return "bg-tint-success";
  if (returned >= 0.5) return "bg-tint-warning";
  return "bg-tint-error";
}

function dayLine(day: CoverageDay): string {
  return `${day.dayUtc} returned ${formatValue(fractionToPercent(day.returnedCoverage), "%")} swap ${formatValue(fractionToPercent(day.swapCoverage), "%")} lag ${formatValue(String(day.lagSeconds), "s")}`;
}

export function CoverageTracker({ days }: { days: VerdictReceipt["coverageDays"] }) {
  const blocks: TrackerBlockProps[] = days.map((day) => ({
    key: day.dayUtc,
    color: blockColor(day),
    tooltip: dayLine(day),
  }));

  return (
    <div data-slot="coverage-tracker" className="flex flex-col gap-2">
      <Tracker data={blocks} hoverEffect className="h-8" data-slot="coverage-strip" />
      <p className="text-xs text-subtle">
        One block per UTC day window; shade: returned coverage at 90% or above, 50% to 90%, below 50%.
      </p>
      <details className="text-xs text-subtle">
        <summary className="cursor-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          Per-day coverage
        </summary>
        <ul className="mt-2 flex flex-col gap-1 font-mono tabular-nums">
          {days.map((day) => (
            <li key={day.dayUtc}>{dayLine(day)}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
