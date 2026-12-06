"use client";

import { CgAttribution } from "@/components/attribution";
import { ChartContainer, type ChartConfig } from "@/components/ui/chart";
import { formatValue } from "@/lib/format";
import type { VerdictReceipt } from "@/schema/receipt";

/**
 * The price/TIR chart (SPEC-FE §6.3): the per-minute close series from the
 * receipt's `priceSeries`, drawn as interval-censored segments with a
 * distinct rendering per status. Missing minutes are visible gaps: the line
 * breaks there and a gap marker renders, never an interpolated segment.
 * The text alternative below the plot carries the range band and the
 * per-minute classification counts, so nothing reads by color or shape
 * alone.
 */

type PricePoint = VerdictReceipt["priceSeries"][number];
type SeriesCounts = VerdictReceipt["seriesCounts"];

// Chart series tokens (SPEC-UIUX §1b): the close line is the electric-blue
// series; status is carried by dash pattern and gaps, never color alone.
const chartConfig = {
  close: { label: "Minute close", color: "var(--chart-1)" },
  rangeBand: { label: "Position range", color: "var(--tint-neutral)" },
} satisfies ChartConfig;

const WIDTH = 1000;
const HEIGHT = 240;
const PAD = 8;

type LineStatus = Exclude<PricePoint["status"], "missing">;
type Segment = { status: LineStatus; d: string };
type Gap = { x: number; width: number };

/** Maps a price to a y coordinate. Geometry only; shown numbers stay strings. */
function makeYScale(domainMin: number, domainMax: number) {
  const yMax = HEIGHT - PAD;
  return (value: number) =>
    yMax - ((value - domainMin) / (domainMax - domainMin)) * (yMax - PAD);
}

/**
 * Groups the series into maximal same-status runs. A missing minute always
 * ends the current line segment and opens a gap marker, so nothing bridges
 * it; the gap closes when the next plotted minute (or the series end)
 * arrives.
 */
function buildSegments(series: PricePoint[], y: (value: number) => number): {
  segments: Segment[];
  gaps: Gap[];
} {
  const n = series.length;
  const step = n > 1 ? WIDTH / (n - 1) : 0;
  const segments: Segment[] = [];
  const gaps: Gap[] = [];
  let open: Segment | null = null;
  let gapStart = -1;

  const pushGap = (xRight: number) => {
    const xLeft = Math.max(0, gapStart * step - step / 2);
    gaps.push({ x: xLeft, width: Math.max(Math.min(WIDTH, xRight) - xLeft, 1) });
    gapStart = -1;
  };

  series.forEach((point, index) => {
    const x = index * step;
    if (point.status === "missing" || point.close === null) {
      if (open !== null) {
        segments.push(open);
        open = null;
      }
      if (gapStart < 0) gapStart = index;
      return;
    }
    if (gapStart >= 0) pushGap(x - step / 2);
    const yValue = y(Number.parseFloat(point.close));
    if (open === null) {
      open = { status: point.status, d: `M${x.toFixed(2)} ${yValue.toFixed(2)}` };
    } else if (open.status !== point.status) {
      segments.push(open);
      open = { status: point.status, d: `M${x.toFixed(2)} ${yValue.toFixed(2)}` };
    } else {
      open = { status: open.status, d: `${open.d}L${x.toFixed(2)} ${yValue.toFixed(2)}` };
    }
  });
  if (open !== null) segments.push(open);
  if (gapStart >= 0) pushGap((n - 1) * step + step / 2);

  return { segments, gaps };
}

const COUNT_ORDER = ["inside", "outside", "straddling", "missing"] as const;

export function PriceTirChart({
  series,
  lowerBound,
  upperBound,
  counts,
}: {
  series: PricePoint[];
  lowerBound: string;
  upperBound: string;
  counts: SeriesCounts;
}) {
  const lower = Number.parseFloat(lowerBound);
  const upper = Number.parseFloat(upperBound);
  const plotted = series.flatMap((point) =>
    point.close === null ? [] : [Number.parseFloat(point.close)],
  );
  const domain = plotted.length > 0 ? plotted : [lower, upper];
  const y = makeYScale(Math.min(...domain, lower, upper), Math.max(...domain, lower, upper));
  const { segments, gaps } = buildSegments(series, y);

  const firstTs = series[0]?.tsUtc;
  const lastTs = series[series.length - 1]?.tsUtc;
  const windowLabel =
    firstTs !== undefined && lastTs !== undefined
      ? `UTC ${new Date(firstTs * 1000).toISOString().slice(0, 16)} to ${new Date(lastTs * 1000).toISOString().slice(0, 16)}`
      : null;

  const bandTop = y(upper);
  const bandBottom = y(lower);

  return (
    <figure data-slot="price-tir-chart" aria-label="Price and TIR chart" className="flex flex-col gap-2">
      <ChartContainer config={chartConfig} className="relative aspect-[25/6]">
        {/*
          Recharts' ResponsiveContainer wraps children in a deliberately
          0x0 overflow-visible div (its auto-sizer trick), so percentage
          sizing of the svg itself would resolve against zero. The svg is
          taken out of that chain: the container box carries the viewBox's
          exact 1000:240 aspect ratio and the svg fills it absolutely.
        */}
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="absolute inset-0"
          aria-hidden="true"
        >
          <rect
            data-slot="range-band"
            className="fill-tint-neutral"
            x={0}
            y={bandTop}
            width={WIDTH}
            height={Math.max(bandBottom - bandTop, 1)}
          />
          {gaps.map((gap, index) => (
            <rect
              key={`gap-${index}`}
              data-status="missing"
              className="series-gap fill-tint-warning"
              x={gap.x}
              y={0}
              width={gap.width}
              height={HEIGHT}
            />
          ))}
          {segments.map((segment, index) => (
            <path
              key={`segment-${index}`}
              data-status={segment.status}
              className="stroke-chart-1"
              fill="none"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeDasharray={
                segment.status === "outside" ? "4 3" : segment.status === "straddling" ? "1 3" : undefined
              }
              d={segment.d}
            />
          ))}
        </svg>
      </ChartContainer>
      <figcaption className="flex flex-col gap-1 text-xs text-subtle">
        <p>Price and TIR chart text alternative:</p>
        <ul className="flex flex-wrap gap-x-3">
          <li>
            range lower <span className="font-mono tabular-nums">{formatValue(lowerBound, "B/A")}</span>
          </li>
          <li>
            range upper <span className="font-mono tabular-nums">{formatValue(upperBound, "B/A")}</span>
          </li>
          {COUNT_ORDER.map((status) => (
            <li key={status}>
              {status} {formatValue(String(counts[status]))}
            </li>
          ))}
        </ul>
        <p>
          Line style: solid inside, dashed outside, dotted straddling, marked gap missing. Cell values: the core
          scenario table and the evidence drawer of each cell.
        </p>
        {windowLabel !== null ? <p className="font-mono tabular-nums">{windowLabel}</p> : null}
        <CgAttribution />
      </figcaption>
    </figure>
  );
}
