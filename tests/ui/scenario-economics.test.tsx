import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { ScenarioEconomics } from "@/components/economics/scenario-economics";
import { addDecimals, fractionToPercent } from "@/lib/format";
import { parseVerdictReceipt, type VerdictReceipt } from "@/schema/receipt";

/**
 * The scenario-economics screen (SPEC-UIUX §4 screen 6): every test renders a
 * recorded receipt fixture parsed through the shared zod schema. The client
 * is render-only: nothing here may compute verdicts, scenario math or
 * hashes; the only display arithmetic is the mandated fee + reward sum.
 */

const fixtureDir = process.env.LPVERDICT_FIXTURE_DIR!;

const incomeSplit = parseVerdictReceipt(
  JSON.parse(readFileSync(path.join(fixtureDir, "receipts", "income-split-receipt.json"), "utf8")),
);
const excludedReward = parseVerdictReceipt(
  JSON.parse(readFileSync(path.join(fixtureDir, "receipts", "excluded-reward-receipt.json"), "utf8")),
);
const suppressedLvr = parseVerdictReceipt(
  JSON.parse(readFileSync(path.join(fixtureDir, "receipts", "active-share-warnings-receipt.json"), "utf8")),
);

function renderScreen(receipt: VerdictReceipt = incomeSplit) {
  return render(<ScenarioEconomics receipt={receipt} />);
}

/** The table row for one core cell's arm (price cells are rowSpan-merged). */
function armRow(price: string, arm: string): HTMLElement {
  const priceText = screen
    .getAllByText(`${price} B/A`)
    .find((el) => el.closest("tbody") !== null);
  expect(priceText, `no scenario row for ${price}`).toBeDefined();
  const cellRow = priceText!.closest("tr");
  expect(cellRow).not.toBeNull();
  const group = priceText!.closest("tbody")!;
  const rows = Array.from(group.querySelectorAll("tr"));
  const start = rows.indexOf(cellRow!);
  const groupRows = rows.slice(start, start + 4);
  const row = groupRows.find((r) => within(r).queryByText(arm));
  expect(row, `no ${arm} row for ${price}`).toBeDefined();
  return row!;
}

afterEach(cleanup);

describe("scenario-economics screen (SPEC-UIUX §4 screen 6)", () => {
  it("renders the horizon line, disclosed fallback included", () => {
    renderScreen();
    expect(screen.getByText("Seven-day horizon")).toBeInTheDocument();

    cleanup();
    renderScreen({
      ...incomeSplit,
      horizonDays: 5,
      horizonDisclosure:
        "minute retention supports only a 5-day complete horizon; the mandatory seven-day horizon is unavailable (§6.7)",
    });
    expect(screen.getByText("5-day horizon")).toBeInTheDocument();
    expect(
      screen.getByText(
        "minute retention supports only a 5-day complete horizon; the mandatory seven-day horizon is unavailable (§6.7)",
      ),
    ).toBeInTheDocument();
  });

  it("splits per-arm income into fees and rewards lines with the sum", () => {
    renderScreen();

    // The 980.98 core cell, WAIT arm: fees and rewards are separate lines,
    // and the income column is their exact decimal sum.
    const row = armRow("980.984087674130433", "WAIT");
    expect(within(row).getByText("6,451,522.56 B")).toBeInTheDocument();
    expect(within(row).getByText("0.4 B")).toBeInTheDocument();
    expect(within(row).getByText("6,451,522.96 B")).toBeInTheDocument();

    // REBALANCE arm of the same cell: its own split, not the WAIT numbers.
    const rebalanceRow = armRow("980.984087674130433", "REBALANCE");
    expect(within(rebalanceRow).getByText("5,387,021.3376 B")).toBeInTheDocument();
    expect(within(rebalanceRow).getByText("0.334 B")).toBeInTheDocument();
    expect(within(rebalanceRow).getByText("5,387,021.6716 B")).toBeInTheDocument();
  });

  it("renders the excluded-reward typed reason on the rewards line, never a zero", () => {
    renderScreen(excludedReward);

    const reason = "reward mint has no trusted USD price at usdAsOf";
    const excludedLines = screen.getAllByText(`rewards excluded: ${reason}`);
    expect(excludedLines.length).toBeGreaterThan(0);
    // No rewards cell fabricates a zero for an excluded reward; the income
    // sum is withheld rather than presented fee-only.
    const rewardsCells = document.querySelectorAll('[data-slot="scenario-rewards"]');
    expect(rewardsCells.length).toBeGreaterThan(0);
    for (const cell of rewardsCells) {
      expect(cell.textContent).toBe(`rewards excluded: ${reason}`);
    }
    const incomeCells = document.querySelectorAll('[data-slot="scenario-income"]');
    for (const cell of incomeCells) {
      expect(cell.textContent).toBe("not summed");
    }
  });

  it("renders LVR not included when the diagnostic is suppressed", () => {
    renderScreen(suppressedLvr);
    expect(screen.getByText("LVR not included")).toBeInTheDocument();
    expect(
      screen.getByText("swap coverage 74% is below the 80% diagnostic floor"),
    ).toBeInTheDocument();
  });

  it("marks volume scenarios as observations, not probabilities", () => {
    renderScreen();

    const block = screen.getByLabelText("Volume scenarios");
    expect(within(block).getByText("q25")).toBeInTheDocument();
    expect(within(block).getByText("q50")).toBeInTheDocument();
    expect(within(block).getByText("q75")).toBeInTheDocument();
    expect(within(block).getByText(/observations, not probabilities/)).toBeInTheDocument();
    // Volume quantiles are CoinGecko-derived: attribution sits beside them.
    expect(within(block).getByText(/CoinGecko API/)).toBeInTheDocument();
  });

  it("renders CoinGecko attribution beside the OHLCV chart and the anomaly provenance", () => {
    renderScreen();

    const chart = screen.getByLabelText("Price and TIR chart");
    expect(within(chart).getByText(/CoinGecko API/)).toBeInTheDocument();

    const anomaly = screen.getByLabelText("Anomaly sample provenance");
    expect(within(anomaly).getByText(/CoinGecko API/)).toBeInTheDocument();
    expect(within(anomaly).getByText("97 trades validated")).toBeInTheDocument();
  });

  it("renders the coverage tracker with one block per day and a per-day text alternative", () => {
    renderScreen();

    const tracker = screen.getByLabelText("Coverage by day");
    expect(within(tracker).getAllByText(/2026-11-08/).length).toBe(1);
    expect(within(tracker).getAllByText(/returned 100 %/).length).toBe(
      incomeSplit.coverageDays.length,
    );
    expect(within(tracker).getAllByText(/swap 100 %/).length).toBe(
      incomeSplit.coverageDays.length,
    );
    expect(within(tracker).getAllByText(/lag 0 s/).length).toBe(
      incomeSplit.coverageDays.filter((day) => day.lagSeconds === 0).length,
    );
    // The strip itself: one Tracker block per receipt day window.
    const strip = tracker.querySelector('[data-slot="coverage-strip"]');
    expect(strip).not.toBeNull();
    expect(strip!.children.length).toBe(incomeSplit.coverageDays.length);
  });

  it("opens the evidence drawer with the cell fields and the governing formula links", () => {
    renderScreen();

    const row = armRow("980.984087674130433", "WAIT");
    fireEvent.click(within(row).getByRole("button", { name: /evidence/i }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Cell evidence")).toBeInTheDocument();
    expect(within(dialog).getByText("980.984087674130433 B/A")).toBeInTheDocument();
    expect(within(dialog).getByText("0.50")).toBeInTheDocument();
    expect(within(dialog).getByText("100 %")).toBeInTheDocument();
    expect(within(dialog).getAllByText(/eligible/).length).toBeGreaterThanOrEqual(4);

    // SPEC-FE §7: formulas link to SPEC-BE §6 anchors.
    const links = Array.from(dialog.querySelectorAll("a")).map((a) =>
      a.getAttribute("href"),
    );
    expect(links.some((h) => h!.includes("SPEC-BE.md#67-"))).toBe(true);
    expect(links.some((h) => h!.includes("SPEC-BE.md#611-"))).toBe(true);
    expect(links.some((h) => h!.includes("SPEC-BE.md#613-"))).toBe(true);
  });

  it("lists failing cells by name when the receipt carries them", () => {
    renderScreen({
      ...incomeSplit,
      failingCells: ["700|0.50|mid|1|base|observed"],
    });
    expect(screen.getByText("700|0.50|mid|1|base|observed")).toBeInTheDocument();
  });

  it("adds decimal strings exactly for the mandated income sum", () => {
    expect(addDecimals("6451522.56", "0.4")).toBe("6451522.96");
    expect(addDecimals("5387021.3376", "0.334")).toBe("5387021.6716");
    expect(addDecimals("0", "0")).toBe("0");
    expect(addDecimals("0.001", "0.002")).toBe("0.003");
    expect(addDecimals("9.99", "0.01")).toBe("10");
  });

  it("converts coverage fractions to percents by exact string x100", () => {
    expect(fractionToPercent("1")).toBe("100");
    expect(fractionToPercent("0.99")).toBe("99");
    expect(fractionToPercent("0.995")).toBe("99.5");
    expect(fractionToPercent("0.5")).toBe("50");
    expect(fractionToPercent("0.001")).toBe("0.1");
  });
});
