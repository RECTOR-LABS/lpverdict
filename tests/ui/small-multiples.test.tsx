import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { ArmSmallMultiples } from "@/components/charts/arm-small-multiples";
import { armPlainSentence } from "@/components/verdict/copy";
import { ComparisonSection } from "@/components/verdict/comparison-table";
import { ARM_CHART_CONFIG, ARM_CHART_KEYS, BASELINE_CHART_KEY } from "@/lib/chart-config";
import { formatValue } from "@/lib/format";
import { parseVerdictReceipt, type Action } from "@/schema/receipt";

/**
 * The per-arm small multiples (SPEC-UIUX §1b, §4 screen 7): one AreaChart
 * per arm across the paired core cells, all four sharing the single
 * ChartConfig whose series colors are the fixed `--chart-1…5` tokens, with
 * start-end-only axes and a legend that toggles arms. Nothing here
 * re-derives the verdict: every plotted point is a receipt cell field.
 */

const ROOT = path.join(import.meta.dirname, "../..");

const robustRebalance = parseVerdictReceipt(
  JSON.parse(
    readFileSync(path.join(process.env.LPVERDICT_FIXTURE_DIR!, "receipts", "robust-rebalance-receipt.json"), "utf8"),
  ),
);

const corePrices = robustRebalance.cells
  .filter((cell) => cell.core)
  .map((cell) => cell.price)
  .sort((a, b) => Number.parseFloat(a) - Number.parseFloat(b));

afterEach(cleanup);

describe("chart-config arm→slot mapping", () => {
  it("locks WAIT/REBALANCE/REDUCE/EXIT to chart-1…4 and baselines to chart-5, identically on every import", async () => {
    expect(ARM_CHART_KEYS).toEqual({
      WAIT: "chart-1",
      REBALANCE: "chart-2",
      REDUCE: "chart-3",
      EXIT: "chart-4",
    });
    expect(BASELINE_CHART_KEY).toBe("chart-5");
    expect(Object.isFrozen(ARM_CHART_KEYS)).toBe(true);

    const [first, second] = await Promise.all([
      import("@/lib/chart-config"),
      import("@/lib/chart-config"),
    ]);
    expect(first.ARM_CHART_KEYS).toBe(second.ARM_CHART_KEYS);
    expect(first.ARM_CHART_KEYS).toBe(ARM_CHART_KEYS);
    expect(first.ARM_CHART_CONFIG).toBe(ARM_CHART_CONFIG);
    expect(Object.isFrozen(ARM_CHART_CONFIG)).toBe(true);
  });

  it("drives every series color from the fixed chart tokens, never a literal", () => {
    expect(ARM_CHART_CONFIG.WAIT).toMatchObject({ label: "WAIT", color: "var(--chart-1)" });
    expect(ARM_CHART_CONFIG.REBALANCE).toMatchObject({ label: "REBALANCE", color: "var(--chart-2)" });
    expect(ARM_CHART_CONFIG.REDUCE).toMatchObject({ label: "REDUCE", color: "var(--chart-3)" });
    expect(ARM_CHART_CONFIG.EXIT).toMatchObject({ label: "EXIT", color: "var(--chart-4)" });
    expect(ARM_CHART_CONFIG.baselines).toMatchObject({ color: `var(--${BASELINE_CHART_KEY})` });
  });
});

describe("arm small multiples", () => {
  it("renders one chart per arm over the receipt's paired core cells", () => {
    render(<ArmSmallMultiples receipt={robustRebalance} />);

    const multiples = screen.getByLabelText("Per-arm small multiples");
    const cards = within(multiples).getAllByTestId("arm-small-multiple");
    expect(cards).toHaveLength(4);
    expect(cards.map((card) => card.getAttribute("data-arm"))).toEqual([
      "WAIT",
      "REBALANCE",
      "REDUCE",
      "EXIT",
    ]);
    for (const card of cards) {
      // Every card plots: one svg holding the arm's area series.
      expect(card.querySelector("svg")).not.toBeNull();
    }
  });

  it("leads each arm card with its plain sentence before the chart", () => {
    render(<ArmSmallMultiples receipt={robustRebalance} />);
    const cards = screen.getAllByTestId("arm-small-multiple");
    for (const card of cards) {
      const arm = card.getAttribute("data-arm")!;
      expect(within(card).getByText(armPlainSentence(arm as Action))).toBeInTheDocument();
      // The sentence precedes the chart inside the same figure.
      expect(card.querySelector("p")?.nextElementSibling?.tagName).toBe("DIV"); // ChartContainer
    }
  });

  it("scopes the same series vars per instance and never draws a literal color", () => {
    render(<ArmSmallMultiples receipt={robustRebalance} />);

    // No hex literals anywhere in the token-only sources.
    const sources = [
      path.join(ROOT, "src/components/charts/arm-small-multiples.tsx"),
      path.join(ROOT, "src/lib/chart-config.ts"),
    ];
    for (const file of sources) {
      expect(readFileSync(file, "utf8")).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }

    const multiples = screen.getByLabelText("Per-arm small multiples");
    for (const arm of Object.keys(ARM_CHART_KEYS)) {
      const card = multiples.querySelector(`[data-arm="${arm}"]`);
      expect(card).not.toBeNull();
      // Per-instance scoped series vars: each card's chart style declares
      // --color-<arm> from the fixed token slot.
      const style = card!.querySelector("style");
      expect(style?.textContent).toContain(`--color-${arm}: var(--${ARM_CHART_KEYS[arm as keyof typeof ARM_CHART_KEYS]})`);
      // The series itself consumes only the scoped var, never a literal.
      const curve = card!.querySelector("path.recharts-area-curve");
      expect(curve?.getAttribute("stroke")).toBe(`var(--color-${arm})`);
      const areaFill = card!.querySelector("path.recharts-area-area");
      expect(areaFill?.getAttribute("fill")).toBe(`var(--color-${arm})`);
    }
  });

  it("keeps the axes at the first and last core cell only", () => {
    render(<ArmSmallMultiples receipt={robustRebalance} />);

    const multiples = screen.getByLabelText("Per-arm small multiples");
    const card = multiples.querySelector('[data-arm="WAIT"]')!;
    const tickTexts = Array.from(
      card.querySelectorAll(".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value"),
    ).map((tick) => tick.textContent);
    expect(tickTexts).toHaveLength(2);
    expect(tickTexts).toEqual([
      formatValue(Number.parseFloat(corePrices[0]!).toFixed(2)),
      formatValue(Number.parseFloat(corePrices[corePrices.length - 1]!).toFixed(2)),
    ]);
  });

  it("toggles arms from the legend", () => {
    render(<ArmSmallMultiples receipt={robustRebalance} />);

    const multiples = screen.getByLabelText("Per-arm small multiples");
    const reduceToggle = within(multiples).getByRole("button", { name: "REDUCE" });
    expect(reduceToggle).toHaveAttribute("aria-pressed", "true");
    expect(multiples.querySelector('[data-arm="REDUCE"]')).not.toBeNull();

    fireEvent.click(reduceToggle);
    expect(reduceToggle).toHaveAttribute("aria-pressed", "false");
    expect(multiples.querySelector('[data-arm="REDUCE"]')).toBeNull();
    // The other arms stay plotted.
    expect(multiples.querySelector('[data-arm="WAIT"]')).not.toBeNull();

    fireEvent.click(reduceToggle);
    expect(reduceToggle).toHaveAttribute("aria-pressed", "true");
    expect(multiples.querySelector('[data-arm="REDUCE"]')).not.toBeNull();
  });

  it("renders the designed empty state when the receipt carries no core cells", () => {
    render(<ArmSmallMultiples receipt={{ ...robustRebalance, cells: [] }} />);

    const multiples = screen.getByLabelText("Per-arm small multiples");
    expect(within(multiples).getByTestId("small-multiples-empty")).toBeInTheDocument();
    expect(multiples.querySelector('[data-arm]')).toBeNull();
  });

  it("mounts inside the comparison section", () => {
    render(<ComparisonSection receipt={robustRebalance} />);
    const comparison = screen.getByLabelText("Comparison");
    expect(within(comparison).getByLabelText("Per-arm small multiples")).toBeInTheDocument();
  });
});
