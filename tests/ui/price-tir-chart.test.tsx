import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { PriceTirChart } from "@/components/charts/price-tir-chart";
import { parseVerdictReceipt, type VerdictReceipt } from "@/schema/receipt";

/**
 * The price/TIR chart (SPEC-FE §6.3): the plotted series is the receipt's
 * `priceSeries`; missing minutes are visible gaps, never interpolated
 * segments; the text alternative carries the range band and the per-minute
 * classification counts.
 */

type PricePoint = VerdictReceipt["priceSeries"][number];

const incomeSplit = parseVerdictReceipt(
  JSON.parse(
    readFileSync(path.join(process.env.LPVERDICT_FIXTURE_DIR!, "receipts", "income-split-receipt.json"), "utf8"),
  ),
);

function counts(overrides: Partial<VerdictReceipt["seriesCounts"]> = {}): VerdictReceipt["seriesCounts"] {
  return { inside: 0, outside: 0, straddling: 0, missing: 0, ...overrides };
}

afterEach(cleanup);

describe("price/TIR chart (SPEC-FE §6.3)", () => {
  it("renders the receipt counts in the text alternative, matching the cell grid", () => {
    render(
      <PriceTirChart
        series={incomeSplit.priceSeries}
        lowerBound={incomeSplit.current.lowerBound}
        upperBound={incomeSplit.current.upperBound}
        counts={incomeSplit.seriesCounts}
      />,
    );

    const chart = screen.getByLabelText("Price and TIR chart");
    // cells[0].seriesCounts equals the receipt-level counts in this fixture.
    expect(incomeSplit.cells[0]!.seriesCounts).toEqual(incomeSplit.seriesCounts);
    expect(within(chart).getByText("inside 16,128")).toBeInTheDocument();
    expect(within(chart).getByText("outside 24,192")).toBeInTheDocument();
    expect(within(chart).getByText("straddling 0")).toBeInTheDocument();
    expect(within(chart).getByText("missing 0")).toBeInTheDocument();

    // The range band bounds render verbatim in the text alternative.
    expect(within(chart).getByText("980.984087674130433 B/A")).toBeInTheDocument();
    expect(within(chart).getByText("1,032.515853388558318 B/A")).toBeInTheDocument();
  });

  it("renders distinct status segments and never interpolates across a missing minute", () => {
    const series: PricePoint[] = [
      { tsUtc: 0, close: "1", status: "inside" },
      { tsUtc: 60, close: "2", status: "inside" },
      { tsUtc: 120, close: null, status: "missing" },
      { tsUtc: 180, close: "2", status: "outside" },
    ];
    render(
      <PriceTirChart
        series={series}
        lowerBound="0.5"
        upperBound="1.5"
        counts={counts({ inside: 2, missing: 1, outside: 1 })}
      />,
    );

    // One inside run of two minutes before the gap, one outside minute
    // after it; the gap minute is a marker, and no drawn point sits at the
    // missing minute's x.
    const chart = screen.getByLabelText("Price and TIR chart");
    const svg = chart.querySelector("svg");
    expect(svg).not.toBeNull();

    const insidePaths = svg!.querySelectorAll('path[data-status="inside"]');
    expect(insidePaths.length).toBe(1);
    expect((insidePaths[0]!.getAttribute("d") ?? "").match(/L/g)?.length).toBe(1);
    const outsidePaths = svg!.querySelectorAll('path[data-status="outside"]');
    expect(outsidePaths.length).toBe(1);

    const gap = svg!.querySelector('[data-status="missing"]');
    expect(gap).not.toBeNull();
    expect(gap!.getAttribute("class")).toContain("series-gap");

    // The gap minute is at index 2 of 4: x = 2 * (1000 / 3) = 666.67. Every
    // drawn coordinate must avoid it: no interpolated bridge exists.
    const drawn = Array.from(svg!.querySelectorAll("path[data-status]")).map((p) =>
      p.getAttribute("d") ?? "",
    );
    expect(drawn.length).toBe(2);
    for (const d of drawn) {
      for (const match of d.matchAll(/-?\d+(?:\.\d+)?/g)) {
        const value = Number.parseFloat(match[0]);
        expect(Math.abs(value - 666.67)).toBeGreaterThan(1);
      }
    }
  });

  it("renders straddling minutes with their own segment, not inside or outside styling", () => {
    const series: PricePoint[] = [
      { tsUtc: 0, close: "1.5", status: "straddling" },
      { tsUtc: 60, close: "1.4", status: "straddling" },
    ];
    render(
      <PriceTirChart
        series={series}
        lowerBound="1"
        upperBound="1.5"
        counts={counts({ straddling: 2 })}
      />,
    );

    const svg = screen.getByLabelText("Price and TIR chart").querySelector("svg");
    expect(svg!.querySelectorAll('path[data-status="straddling"]').length).toBe(1);
  });

  it("draws the position range band overlay", () => {
    render(
      <PriceTirChart
        series={incomeSplit.priceSeries}
        lowerBound={incomeSplit.current.lowerBound}
        upperBound={incomeSplit.current.upperBound}
        counts={incomeSplit.seriesCounts}
      />,
    );

    const svg = screen.getByLabelText("Price and TIR chart").querySelector("svg");
    expect(svg!.querySelector('rect[data-slot="range-band"]')).not.toBeNull();
  });
});
