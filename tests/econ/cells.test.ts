import { describe, expect, it } from "vitest";
import {
  buildPairedCells,
  corePriceSet,
  stressPriceSet,
  type PairedCellsInput,
} from "@/econ/scenarios";
import { addDec, mulDec, subDec, type Dec } from "@/econ/units";
import type { Action, ArmEconomics, ScenarioCell } from "@/schema/receipt";
import type { RewardValuation } from "@/econ/rewards";

/**
 * §10.1 "Scenario pairing" (SPEC-BE §6.7): core and stress cells compare
 * every action at the same price/volume-quantile/TIR-level/coverage/cost
 * level; TIR levels are never mixed across arms; proposed bounds and
 * just-outside points stay out of the core set; the anomaly adjustment
 * enters only as the adjusted stress volume scenario; EXIT projects no
 * future income of either kind.
 */

const SERIES_COUNTS = { inside: 700, outside: 100, straddling: 40, missing: 20 };

function zeroCosts(): ArmEconomics["costsByLevel"] {
  const level = { total: "0", allowanceRange: null, downtime: "0" };
  return { low: { ...level }, base: { ...level }, high: { ...level } };
}

function makeArm(action: Action, overrides: Partial<ArmEconomics> = {}): ArmEconomics {
  return {
    action,
    bounds: { lower: "25", upper: "400" },
    liquidity: "1000",
    activeShareAfter: "0.02",
    tir: { min: "0.5", mid: "0.75", max: "1" },
    costsByLevel: zeroCosts(),
    reasons: [],
    warnings: [],
    ...overrides,
  };
}

const REWARD: RewardValuation = {
  mint: "MINT111111111111111111111111111111111111111",
  emissionsPerSecond: "1",
  vaultBalance: "604800",
  vReward: "0.5",
  state: "modeled",
};

function buildInput(overrides: Partial<PairedCellsInput> = {}): PairedCellsInput {
  const core = corePriceSet("100", "95", "200", "87.5", "115");
  const stress = stressPriceSet(core, ["63", "158"], ["25", "400"]);
  return {
    arms: {
      WAIT: makeArm("WAIT"),
      REBALANCE: makeArm("REBALANCE", {
        bounds: { lower: "50", upper: "200" },
        liquidity: "980",
        activeShareAfter: "0.03",
        tir: { min: "0.4", mid: "0.7", max: "0.9" },
        // The arms builder always attaches the search's principal-only
        // residual quote to a REBALANCE arm; its value is irrelevant to
        // pairing, just part of the net-value principal.
        residual: { a: "0.5", b: "5" },
        costsByLevel: {
          low: { total: "5", allowanceRange: null, downtime: "0" },
          base: { total: "10", allowanceRange: null, downtime: "0" },
          high: { total: "20", allowanceRange: null, downtime: "0" },
        },
      }),
      // REDUCE/EXIT arms carry their principal-only withdrawn quotes.
      REDUCE: makeArm("REDUCE", {
        liquidity: "750",
        activeShareAfter: "0.015",
        withdrawn: { a: "12.5", b: "1250" },
      }),
      EXIT: makeArm("EXIT", {
        liquidity: "0",
        activeShareAfter: "0",
        tir: { min: "0", mid: "0", max: "0" },
        withdrawn: { a: "50", b: "5000" },
      }),
    },
    corePrices: core,
    stressPrices: stress,
    feesOwed: { a: "2", b: "50" },
    topUp: { A: "1", B: "10" },
    horizonDays: 7,
    seriesCounts: { ...SERIES_COUNTS },
    income: {
      volumeQuantiles: { q25: "1000", q50: "2000", q75: "3000" },
      lpFeeFraction: "0.000261",
      rewards: [REWARD],
      anomalyFraction: "0.03",
    },
    ...overrides,
  };
}

/** Group cells by their pairing tuple (price, q, TIR level, coverage,
 * cost level, anomaly level). */
function tupleKey(cell: ScenarioCell): string {
  return [
    cell.price,
    cell.volumeQ,
    cell.tirLevel,
    cell.coverage,
    cell.costLevel,
    cell.anomalyLevel,
  ].join("|");
}

function cellAt(
  cells: ScenarioCell[],
  core: boolean,
  price: Dec,
  volumeQ: ScenarioCell["volumeQ"],
  anomalyLevel: ScenarioCell["anomalyLevel"],
): ScenarioCell {
  const hits = cells.filter(
    (c) =>
      c.core === core &&
      c.price === price &&
      c.volumeQ === volumeQ &&
      c.tirLevel === "mid" &&
      c.coverage === "1" &&
      c.costLevel === "base" &&
      c.anomalyLevel === anomalyLevel,
  );
  expect(hits).toHaveLength(1);
  return hits[0];
}

describe("paired scenario cells (SPEC-BE §6.7/§10.1)", () => {
  it("pairs every action at identical levels with per-arm incomes", () => {
    const input = buildInput();
    const cells = buildPairedCells(input);

    const groups = new Map<string, ScenarioCell[]>();
    for (const cell of cells) {
      const group = groups.get(tupleKey(cell)) ?? [];
      group.push(cell);
      groups.set(tupleKey(cell), group);
    }
    expect(groups.size).toBeGreaterThan(0);
    const actions: Action[] = ["WAIT", "REBALANCE", "REDUCE", "EXIT"];
    for (const [key, group] of groups) {
      // One cell per pairing tuple; its records carry one entry per arm
      // (the cell is the pairing unit — identical ctx across arms).
      expect(group, key).toHaveLength(1);
      const cell = group[0];
      for (const record of [
        cell.endpointEligible,
        cell.feeIncome,
        cell.rewardIncome,
        cell.netValue,
      ]) {
        expect(Object.keys(record).sort(), key).toEqual([...actions].sort());
      }
      expect(Object.keys(cell.delta).sort(), key).toEqual([
        "EXIT",
        "REBALANCE",
        "REDUCE",
      ]);
    }
    // Core and stress revisit the same prices with different flags.
    const coreCells = cells.filter((c) => c.core);
    expect(coreCells).toHaveLength(input.corePrices.length);
    const stressPrices = new Set(cells.filter((c) => !c.core).map((c) => c.price));
    for (const price of input.corePrices) expect(stressPrices.has(price), price).toBe(true);

    // Incomes differ per arm where ranges differ (pairing, not mixing).
    const atP0 = cellAt(cells, true, "100", "0.50", "observed");
    expect(atP0.feeIncome.WAIT).not.toBe(atP0.feeIncome.REBALANCE);
    // The pinned core tuple at a core price exists exactly once — as the
    // core cell, never duplicated as a stress cell.
    const stressAtP0 = cells.filter(
      (c) =>
        !c.core &&
        c.price === "100" &&
        c.volumeQ === "0.50" &&
        c.tirLevel === "mid" &&
        c.coverage === "1" &&
        c.costLevel === "base" &&
        c.anomalyLevel === "observed",
    );
    expect(stressAtP0).toHaveLength(0);
  });

  it("keeps core cells at the pinned tuple only", () => {
    const cells = buildPairedCells(buildInput());
    const coreCells = cells.filter((c) => c.core);
    expect(coreCells.length).toBeGreaterThan(0);
    for (const cell of coreCells) {
      expect(cell.volumeQ).toBe("0.50");
      expect(cell.coverage).toBe("1");
      expect(cell.tirLevel).toBe("mid");
      expect(cell.costLevel).toBe("base");
      expect(cell.anomalyLevel).toBe("observed");
    }
    // The non-core stress cross-product covers every dimension.
    const stress = cells.filter((c) => !c.core);
    for (const q of ["0.25", "0.50", "0.75"] as const) {
      expect(stress.some((c) => c.volumeQ === q)).toBe(true);
    }
    for (const tir of ["min", "mid", "max"] as const) {
      expect(stress.some((c) => c.tirLevel === tir)).toBe(true);
    }
    for (const coverage of ["0.5", "1"]) {
      expect(stress.some((c) => c.coverage === coverage)).toBe(true);
    }
    for (const costLevel of ["low", "base", "high"] as const) {
      expect(stress.some((c) => c.costLevel === costLevel)).toBe(true);
    }
  });

  it("keeps proposed bounds and just-outside points out of the core set", () => {
    const core = corePriceSet("100", "95", "200", "87.5", "115");
    // Deduplicated and sorted: 95 = 0.95·P0 collides with pLower and
    // 115 = 1.15·P0 with high7.
    expect(core).toEqual(["70", "85", "87.5", "95", "100", "105", "115", "130", "200"]);

    const stress = stressPriceSet(core, ["63", "158"], ["25", "400"]);
    const extras = [
      "62.937",
      "63",
      "63.063",
      "157.842",
      "158",
      "158.158",
      "24.975",
      "25",
      "25.025",
      "399.6",
      "400",
      "400.4",
    ];
    for (const point of extras) {
      expect(core).not.toContain(point);
      expect(stress).toContain(point);
    }
    expect(stress).toEqual([...stress].sort((a, b) => Number(a) - Number(b)));
    for (const price of core) expect(stress).toContain(price);
    expect(stress).toHaveLength(core.length + extras.length);
  });

  it("confines adjusted-anomaly cells to the stress set", () => {
    const cells = buildPairedCells(buildInput());
    const adjusted = cells.filter((c) => c.anomalyLevel === "adjusted");
    expect(adjusted.length).toBeGreaterThan(0);
    for (const cell of adjusted) expect(cell.core).toBe(false);
    for (const cell of cells.filter((c) => c.core)) {
      expect(cell.anomalyLevel).toBe("observed");
    }
    // The adjusted level runs the anomaly range [V×(1−fraction), V] as
    // its volume scenario: fee income scales by exactly (1 − 0.03).
    // V^0.5 = 2000: observed 2000·0.000261·0.02·0.75 = 0.00783;
    // adjusted 1940·0.000261·0.02·0.75 = 0.0075951 for WAIT and
    // 1940·0.000261·0.03·0.7 = 0.01063314 for REBALANCE (per-arm TIR
    // values differ; levels do not).
    const observed = cellAt(cells, true, "100", "0.50", "observed");
    const adjustedAtP0 = cellAt(cells, false, "100", "0.50", "adjusted");
    expect(observed.feeIncome.WAIT).toBe("0.00783");
    expect(adjustedAtP0.feeIncome.WAIT).toBe("0.0075951");
    expect(adjustedAtP0.feeIncome.REBALANCE).toBe("0.01063314");
  });

  it("projects no future income for EXIT", () => {
    const cells = buildPairedCells(buildInput());
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      expect(cell.feeIncome.EXIT).toBe("0");
      expect(cell.rewardIncome.EXIT).toBe("0");
      expect(cell.endpointEligible.EXIT).toBe(false);
    }
  });

  it("carries the series counts and reconciles incomes into net values", () => {
    const input = buildInput();
    const cells = buildPairedCells(input);
    for (const cell of cells) {
      expect(cell.seriesCounts).toEqual(SERIES_COUNTS);
      expect(cell.horizonDays).toBe(7);
    }

    // Hand-computed core cell at P0: fee 0.00783, reward 4536 (runway
    // cap: 604800 pool emission vs 604800 vault balance); WAIT net value
    // is its §6.13 principal part plus both incomes minus zero cost.
    const coreCell = cellAt(cells, true, "100", "0.50", "observed");
    expect(coreCell.feeIncome.WAIT).toBe("0.00783");
    expect(coreCell.rewardIncome.WAIT).toBe("4536");
    // Endpoint discipline at P = 25.025 (just outside the current lower
    // bound, inside [25, 400] but far below the candidate [50, 200]) —
    // the REBALANCE arm earns nothing there.
    const atEdge = cellAt(cells, false, "25.025", "0.50", "observed");
    expect(atEdge.endpointEligible.WAIT).toBe(true);
    expect(atEdge.endpointEligible.REBALANCE).toBe(false);
    expect(atEdge.feeIncome.REBALANCE).toBe("0");
    expect(atEdge.rewardIncome.REBALANCE).toBe("0");
    expect(atEdge.feeIncome.WAIT).toBe("0.00783");

    // Coverage sensitivity halves the income factors (stress c = 0.5).
    const half = cells.find(
      (c) =>
        !c.core &&
        c.price === "100" &&
        c.volumeQ === "0.50" &&
        c.tirLevel === "mid" &&
        c.coverage === "0.5" &&
        c.costLevel === "base" &&
        c.anomalyLevel === "observed",
    );
    expect(half?.feeIncome.WAIT).toBe("0.003915");

    // Cost levels enter net values once, at the selected level.
    const low = cells.find(
      (c) =>
        !c.core &&
        c.price === "100" &&
        c.volumeQ === "0.50" &&
        c.tirLevel === "mid" &&
        c.coverage === "1" &&
        c.costLevel === "low" &&
        c.anomalyLevel === "observed",
    );
    const high = cells.find(
      (c) =>
        !c.core &&
        c.price === "100" &&
        c.volumeQ === "0.50" &&
        c.tirLevel === "mid" &&
        c.coverage === "1" &&
        c.costLevel === "high" &&
        c.anomalyLevel === "observed",
    );
    expect(subDec(low!.netValue.REBALANCE, high!.netValue.REBALANCE)).toBe("15");

    // Deltas are net values against WAIT, and the declared top-up —
    // identical in every arm — cancels from every delta bit-for-bit.
    for (const cell of cells) {
      expect(cell.delta.REBALANCE).toBe(
        subDec(cell.netValue.REBALANCE, cell.netValue.WAIT),
      );
      expect(cell.delta.REDUCE).toBe(subDec(cell.netValue.REDUCE, cell.netValue.WAIT));
      expect(cell.delta.EXIT).toBe(subDec(cell.netValue.EXIT, cell.netValue.WAIT));
    }
    const withoutTopUp = buildPairedCells(buildInput({ topUp: null }));
    expect(withoutTopUp).toHaveLength(cells.length);
    for (let i = 0; i < cells.length; i++) {
      expect(withoutTopUp[i].delta).toEqual(cells[i].delta);
      // The top-up shifts WAIT's net value by U = 1 × 100 + 10 = 110 at
      // every price of this fixture's P0-containing tuples.
      if (cells[i].core) {
        expect(subDec(cells[i].netValue.WAIT, withoutTopUp[i].netValue.WAIT)).toBe(
          addDec(mulDec(input.topUp!.A, cells[i].price), input.topUp!.B),
        );
      }
    }
  });
});
