"use client";

import { useState } from "react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";

import { ChartContainer } from "@/components/ui/chart";
import { ARM_ACTIONS, ARM_CHART_CONFIG, ARM_CHART_KEYS } from "@/lib/chart-config";
import { formatValue } from "@/lib/format";
import type { Action, ScenarioCell, VerdictReceipt } from "@/schema/receipt";

/**
 * The per-arm small multiples (SPEC-UIUX §1b, §4 screen 7): one AreaChart
 * per arm over the receipt's paired core cells, all four sharing the single
 * chromatically locked ChartConfig — the same hue means the same arm on
 * every surface. The exact values sit in the comparison table above; these
 * panels show shape only, so the axes keep their first and last cell and
 * nothing re-derives the verdict. The legend toggles arms; Task 55's
 * shortcut registry drives the same toggles through ARM_CHART_KEYS.
 */

type ArmPoint = { price: number; value: number };

function armSeries(cells: ScenarioCell[], arm: Action): ArmPoint[] {
  return cells
    .filter((cell) => cell.core)
    .map((cell) => ({
      price: Number.parseFloat(cell.price),
      value: Number.parseFloat(cell.netValue[arm]),
    }))
    .sort((a, b) => a.price - b.price);
}

function ArmChart({ arm, cells }: { arm: Action; cells: ScenarioCell[] }) {
  const points = armSeries(cells, arm);
  const startEndTicks = [points[0]!.price, points[points.length - 1]!.price];
  const seriesVar = `var(--color-${arm})`;
  return (
    <figure data-testid="arm-small-multiple" data-arm={arm} className="flex flex-col gap-1">
      <figcaption className="font-mono text-xs font-semibold tracking-tight">{arm}</figcaption>
      <ChartContainer
        config={ARM_CHART_CONFIG}
        className="h-36 w-full [&_.recharts-cartesian-axis-tick_text]:font-mono [&_.recharts-cartesian-axis-tick_text]:tabular-nums"
      >
        <AreaChart data={points} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="price"
            type="number"
            domain={["dataMin", "dataMax"]}
            ticks={startEndTicks}
            tickLine={false}
            axisLine={false}
            tickMargin={6}
            tickFormatter={(value: number) => formatValue(value.toFixed(2))}
          />
          <YAxis
            width={56}
            tickLine={false}
            axisLine={false}
            tickMargin={2}
            tickFormatter={(value: number) => formatValue(Math.round(value).toString())}
          />
          <Area
            dataKey="value"
            type="monotone"
            stroke={seriesVar}
            fill={seriesVar}
            fillOpacity={0.15}
            strokeWidth={1.5}
            dot={false}
            activeDot={false}
            isAnimationActive={false}
          />
        </AreaChart>
      </ChartContainer>
    </figure>
  );
}

export function ArmSmallMultiples({ receipt }: { receipt: VerdictReceipt }) {
  const coreCells = receipt.cells.filter((cell) => cell.core);
  const [hidden, setHidden] = useState<ReadonlySet<Action>>(new Set());

  const toggle = (arm: Action) => {
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(arm)) {
        next.delete(arm);
      } else {
        next.add(arm);
      }
      return next;
    });
  };

  if (coreCells.length === 0) {
    return (
      <section aria-label="Per-arm small multiples" className="flex flex-col gap-2">
        <h3 className="font-mono text-sm font-semibold tracking-tight">Per-arm small multiples</h3>
        <p data-testid="small-multiples-empty" className="text-sm text-subtle">
          No paired core cells in this receipt; the per-arm series needs the complete seven-day
          windows, and nothing is fabricated in their place.
        </p>
      </section>
    );
  }

  return (
    <section
      aria-label="Per-arm small multiples"
      data-testid="arm-small-multiples"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h3 className="font-mono text-sm font-semibold tracking-tight">Per-arm small multiples</h3>
        <p className="text-xs text-subtle">
          Each arm&apos;s net value across the paired core cells; the exact values sit in the table
          above. The hue of a series is the arm&apos;s fixed slot — the same arm is the same color
          on every surface.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
        {ARM_ACTIONS.filter((arm) => !hidden.has(arm)).map((arm) => (
          <ArmChart key={arm} arm={arm} cells={coreCells} />
        ))}
      </div>
      <div role="group" aria-label="Toggle arms" className="flex flex-wrap gap-2">
        {ARM_ACTIONS.map((arm) => (
          <button
            key={arm}
            type="button"
            aria-pressed={!hidden.has(arm)}
            onClick={() => toggle(arm)}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-subtle hover:text-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-pressed:text-emphasis"
          >
            <span
              aria-hidden
              className="h-2 w-2 rounded-[2px]"
              style={{ backgroundColor: `var(--${ARM_CHART_KEYS[arm]})` }}
            />
            <span className="font-mono">{ARM_CHART_CONFIG[arm].label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
