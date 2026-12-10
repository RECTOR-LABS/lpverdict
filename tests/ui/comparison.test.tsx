import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { rewardExclusionNote } from "@/components/verdict/copy";
import { ComparisonSection, ComparisonTable } from "@/components/verdict/comparison-table";
import { HeatStrip } from "@/components/verdict/heat-strip";
import { formatValue } from "@/lib/format";
import {
  parseVerdictReceipt,
  type PerArmReason,
  type ScenarioCell,
  type VerdictReceipt,
} from "@/schema/receipt";

import { makeReceipt } from "./helpers/receipt";

/**
 * The comparison section (SPEC-FE §6.2, SPEC-UIUX §4 screen 7): every test
 * renders a recorded receipt fixture parsed through the shared zod schema.
 * The client is render-only: Δ cells, income lines, per-arm states and
 * baselines are all receipt fields; the only arithmetic is the mandated
 * fee + reward sum in exact string space.
 */

const fixtureDir = process.env.LPVERDICT_FIXTURE_DIR!;

function load(name: string): VerdictReceipt {
  return parseVerdictReceipt(
    JSON.parse(readFileSync(path.join(fixtureDir, "receipts", name), "utf8")),
  );
}

const perArmInfeasible = load("per-arm-infeasible-receipt.json");
const activeShare = load("active-share-warnings-receipt.json");
const excludedReward = load("excluded-reward-receipt.json");

/** A receipt whose REBALANCE arm carries exactly one typed infeasibility. */
function withRebalanceReason(receipt: VerdictReceipt, reason: PerArmReason): VerdictReceipt {
  return {
    ...receipt,
    perArmReasons: { REBALANCE: [reason] },
    arms: { ...receipt.arms, REBALANCE: { ...receipt.arms.REBALANCE, reasons: [reason] } },
  };
}

/** The table row whose first cell names the given row label (labels may carry a sub-label). */
function rowOf(section: HTMLElement, label: string): HTMLElement {
  const row = Array.from(section.querySelectorAll("tr")).find((tr) =>
    tr.querySelector("td,th")?.textContent?.trim().startsWith(label),
  );
  expect(row, `no table row labeled ${label}`).toBeDefined();
  return row!;
}

afterEach(cleanup);

describe("comparison table (SPEC-FE §6.2)", () => {
  it("renders WAIT always as a row, anchored, with one Δ column per paired core cell", () => {
    const { container } = render(<ComparisonTable receipt={perArmInfeasible} />);

    const section = screen.getByLabelText("Action comparison");
    const waitRow = rowOf(section, "WAIT");
    // WAIT is the Δ anchor: its own Δ cells never carry a fabricated delta.
    expect(within(waitRow).getAllByText("anchor")).toHaveLength(
      perArmInfeasible.cells.filter((cell) => cell.core).length,
    );
    // One Δ column per core cell, headed by the cell's price.
    const headers = Array.from(section.querySelectorAll("thead th"));
    const priceHeaders = headers.filter((th) => th.textContent?.includes("B/A"));
    expect(priceHeaders).toHaveLength(
      perArmInfeasible.cells.filter((cell) => cell.core).length,
    );
    expect(container).toBeDefined();
  });

  it("splits each arm's horizon income into fees and rewards lines with the exact sum", () => {
    render(<ComparisonTable receipt={perArmInfeasible} />);

    const section = screen.getByLabelText("Action comparison");
    const rebalance = rowOf(section, "REBALANCE");
    expect(within(rebalance).getByText(formatValue("6451522.56", "B"))).toBeInTheDocument();
    expect(within(rebalance).getByText(formatValue("0.4", "B"))).toBeInTheDocument();
    expect(within(rebalance).getByText(formatValue("6451522.96", "B"))).toBeInTheDocument();

    const reduce = rowOf(section, "REDUCE");
    expect(within(reduce).getByText(formatValue("4841867.68128", "B"))).toBeInTheDocument();
    expect(within(reduce).getByText(formatValue("0.3002", "B"))).toBeInTheDocument();
    expect(within(reduce).getByText(formatValue("4841867.98148", "B"))).toBeInTheDocument();

    const exit = rowOf(section, "EXIT");
    // Fees, rewards and the sum are all exactly zero for the exit arm.
    expect(within(exit).getAllByText(formatValue("0", "B"))).toHaveLength(3);
  });

  it("renders the arm's net value and Δ badges keyed by direction, never a red row", () => {
    const { container } = render(<ComparisonTable receipt={perArmInfeasible} />);

    const section = screen.getByLabelText("Action comparison");
    const rebalance = rowOf(section, "REBALANCE");
    expect(
      within(rebalance).getByText(formatValue("6502373.928915681656409498", "B")),
    ).toBeInTheDocument();

    const reduce = rowOf(section, "REDUCE");
    const badge = within(reduce).getByText(
      "-1,609,654.991270670414101875",
    ) as HTMLElement;
    expect(badge.getAttribute("data-direction")).toBe("error");
    // The tint rides on the badge, never on the whole row.
    expect(rebalance.className).not.toContain("text-tint-error");
    expect(container.querySelector('[data-slot="delta-badge"]')).not.toBeNull();
  });

  it("renders the infeasible arm as a plain removed label with the code one click down", () => {
    render(<ComparisonTable receipt={withRebalanceReason(perArmInfeasible, "REBALANCE_INFEASIBLE_FUNDS")} />);

    const section = screen.getByLabelText("Action comparison");
    const rebalance = rowOf(section, "REBALANCE");
    expect(within(rebalance).getByText("Removed — fee payer lacks SOL")).toBeInTheDocument();
    const badge = within(rebalance).getByText("Removed — fee payer lacks SOL");
    expect(badge.closest('[data-slot="arm-state"]')?.getAttribute("data-kind")).toBe("reason");

    const disclosure = rebalance.querySelector("details");
    expect(disclosure).not.toHaveAttribute("open");
    expect(disclosure?.textContent).toContain("REBALANCE_INFEASIBLE_FUNDS");
    expect(disclosure?.textContent).toContain(
      "The fee payer lacks SOL for the move — the rebalance arm is removed, not faked.",
    );
    // The recommendation is still derived and displayed from the remaining arms.
    const outcome = section.querySelector('[data-slot="outcome-row"]')!;
    expect(within(outcome as HTMLElement).getByText(perArmInfeasible.outcome)).toBeInTheDocument();
  });

  it("renders the residual infeasibility with its best-attempt disclosure", () => {
    render(<ComparisonTable receipt={withRebalanceReason(perArmInfeasible, "REBALANCE_INFEASIBLE_RESIDUAL")} />);

    const rebalance = rowOf(screen.getByLabelText("Action comparison"), "REBALANCE");
    expect(within(rebalance).getByText("Removed — no range fits")).toBeInTheDocument();
    const disclosure = rebalance.querySelector("details");
    expect(disclosure?.textContent).toContain("REBALANCE_INFEASIBLE_RESIDUAL");
    expect(disclosure?.textContent).toContain(
      "No same-width range fits this inventory without stranding too much value — best attempt shown.",
    );
  });

  it("renders each policy warning as its own plain label with its own disclosure line", () => {
    render(<ComparisonTable receipt={activeShare} />);

    // The active-share fixture carries its warnings on the WAIT arm.
    const waitRow = rowOf(screen.getByLabelText("Action comparison"), "WAIT");
    for (const [code, label] of [
      ["ACTIVE_SHARE_WARNING", "Large share of pool — projections less reliable"],
      ["ACTIVE_SHARE_UNSUPPORTED", "Share too large to project"],
      ["SINGLE_TOKEN_RANGE_EXPOSURE", "Nearly all value in one token"],
    ] as const) {
      const badge = within(waitRow).getByText(label);
      expect(badge.closest('[data-slot="arm-state"]')?.getAttribute("data-kind")).toBe("warning");
      expect(within(waitRow).getByText(code).closest("details")).not.toBeNull();
    }
  });

  it("renders the excluded-reward typed reason on the rewards line, never a zero", () => {
    render(<ComparisonTable receipt={excludedReward} />);

    const section = screen.getByLabelText("Action comparison");
    const waitRow = rowOf(section, "WAIT");
    const exclusion = "reward mint has no trusted USD price at usdAsOf";
    expect(within(waitRow).getByText(rewardExclusionNote(exclusion))).toBeInTheDocument();
    // The sum is withheld rather than presented fee-only.
    expect(within(waitRow).getByText("not summed")).toBeInTheDocument();
  });

  it("renders HODL and passive-LP baselines beside the arms, passive with its mandated label", () => {
    render(<ComparisonTable receipt={perArmInfeasible} />);

    const section = screen.getByLabelText("Action comparison");
    const hodl = rowOf(section, "HODL (baseline)");
    expect(within(hodl).getByText(formatValue(perArmInfeasible.baselines.hodlValue, "B"))).toBeInTheDocument();

    const passive = rowOf(section, "Passive LP (baseline)");
    expect(
      within(passive).getByText(formatValue(perArmInfeasible.baselines.passiveValue, "B")),
    ).toBeInTheDocument();
    expect(within(passive).getByText("before fees, rewards and costs")).toBeInTheDocument();
  });

  it("renders the designed empty state for a receipt without scenario cells", () => {
    render(<ComparisonTable receipt={makeReceipt()} />);
    expect(screen.getByText(/No paired core cells in this receipt/)).toBeInTheDocument();
  });
});

describe("stress heat strip (SPEC-FE §6.2, §7)", () => {
  /** Stress cells with one positive, one negative, and zero deltas per arm. */
  function mkCell(opts: {
    price: string;
    core: boolean;
    rebalance: string;
    reduce: string;
    exit: string;
  }): ScenarioCell {
    return {
      price: opts.price,
      horizonDays: 7,
      volumeQ: "0.50",
      tirLevel: "mid",
      coverage: "1",
      costLevel: "base",
      anomalyLevel: "observed",
      endpointEligible: { WAIT: true, REBALANCE: true, REDUCE: true, EXIT: true },
      feeIncome: { WAIT: "0", REBALANCE: "0", REDUCE: "0", EXIT: "0" },
      rewardIncome: { WAIT: "0", REBALANCE: "0", REDUCE: "0", EXIT: "0" },
      netValue: { WAIT: "1000", REBALANCE: "1000", REDUCE: "1000", EXIT: "1000" },
      delta: { REBALANCE: opts.rebalance, REDUCE: opts.reduce, EXIT: opts.exit },
      core: opts.core,
      seriesCounts: { inside: 1, outside: 0, straddling: 0, missing: 0 },
    };
  }

  const stressCells = [
    mkCell({ price: "700", core: false, rebalance: "667.868166449698296175", reduce: "1400.7729851577480029", exit: "5603.4893280309920109" }),
    mkCell({ price: "950", core: false, rebalance: "-129.527338334906506325", reduce: "195.05508342837228965", exit: "780.61772161348915765" }),
    mkCell({ price: "1000", core: false, rebalance: "0", reduce: "0", exit: "0" }),
    mkCell({ price: "1150", core: false, rebalance: "-155.1559419549762", reduce: "-2", exit: "-3" }),
  ];
  const small = makeReceipt({ cells: [...stressCells, mkCell({ price: "850", core: true, rebalance: "0", reduce: "0", exit: "0" })] });

  /** The exact filter HeatStrip applies: only non-core cells carry marks. */
  function stressCellsOf(receipt: VerdictReceipt): ScenarioCell[] {
    return receipt.cells.filter((cell) => !cell.core);
  }

  it("gives every strip cell a sign glyph, one mark per stress cell and delta arm", () => {
    render(<HeatStrip cells={small.cells} />);

    const section = screen.getByLabelText("Stress heat strip");
    const marks = Array.from(section.querySelectorAll('[data-slot="heat-cell"]'));
    expect(marks).toHaveLength(stressCells.length * 3);
    for (const mark of marks) {
      expect(["+", "-", "0"]).toContain(mark.textContent);
      expect(["success", "error", "neutral"]).toContain(mark.getAttribute("data-direction"));
    }
  });

  it("carries the sign glyphs in the full text table too", () => {
    render(<HeatStrip cells={small.cells} />);

    const section = screen.getByLabelText("Stress heat strip");
    const deltas = Array.from(section.querySelectorAll('[data-slot="heat-delta"]'));
    expect(deltas).toHaveLength(stressCells.length * 3);
    for (const delta of deltas) {
      expect(/^\+|^-(\d)|^0$/.test(delta.textContent ?? "")).toBe(true);
    }
    // One text row per stress cell, named by the engine's cell tuple.
    const body = section.querySelector('[data-slot="table-body"]')!;
    expect(body.querySelectorAll("tr")).toHaveLength(stressCells.length);
    expect(within(section).getByText("700|0.50|mid|1|base|observed")).toBeInTheDocument();
  });

  it("summarizes the sign counts per arm as text", () => {
    render(<HeatStrip cells={small.cells} />);

    const counts = screen.getByLabelText("Stress heat strip").querySelector('[data-slot="heat-counts"]')!;
    expect(counts.textContent).toContain("REBALANCE 1 above, 2 below, 1 at parity");
    expect(counts.textContent).toContain("EXIT 2 above, 1 below, 1 at parity");
  });

  it("lists the failing stress cells of a conditional REBALANCE by name", () => {
    render(
      <HeatStrip
        cells={small.cells}
        failingCells={["950|0.50|mid|1|base|observed", "1150|0.50|mid|1|base|observed"]}
      />,
    );

    const failing = screen.getByLabelText("Failing stress cells");
    expect(within(failing).getByText("950|0.50|mid|1|base|observed")).toBeInTheDocument();
    expect(within(failing).getByText("1150|0.50|mid|1|base|observed")).toBeInTheDocument();
  });

  it("renders the honest empty state when every cell is a core window", () => {
    render(<HeatStrip cells={[]} />);
    expect(screen.getByText(/No stress cells in this receipt/)).toBeInTheDocument();
  });

  it("covers every stress cell of a recorded receipt with strip marks and text rows", () => {
    render(<HeatStrip cells={perArmInfeasible.cells} />);

    const section = screen.getByLabelText("Stress heat strip");
    const stress = perArmInfeasible.cells.filter((cell) => !cell.core);
    expect(section.querySelectorAll('[data-slot="heat-cell"]')).toHaveLength(stress.length * 3);
    expect(
      section.querySelector('[data-slot="table-body"]')!.querySelectorAll("tr"),
    ).toHaveLength(stress.length);
  });

  it("leads the strip with a plain caption", () => {
    render(<HeatStrip cells={stressCellsOf(perArmInfeasible)} failingCells={[]} />);
    expect(screen.getByText(/Each mark is one stress scenario compared with waiting/)).toBeInTheDocument();
  });
});

describe("comparison section mount", () => {
  it("composes the table and the heat strip in one bordered section", () => {
    render(<ComparisonSection receipt={perArmInfeasible} />);

    const section = screen.getByLabelText("Comparison");
    expect(within(section).getByLabelText("Action comparison")).toBeInTheDocument();
    expect(within(section).getByLabelText("Stress heat strip")).toBeInTheDocument();
  });
});

describe("verdict copy", () => {
  it("wordings the reward exclusion once for every surface", () => {
    expect(rewardExclusionNote("no trusted USD price")).toBe("rewards excluded: no trusted USD price");
  });
});
