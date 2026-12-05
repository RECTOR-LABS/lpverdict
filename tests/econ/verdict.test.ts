import { describe, expect, it } from "vitest";
import {
  checkThresholds,
  decideVerdict,
  evaluateGateFailures,
  evaluationScope,
  failureWithNext,
  inspectionSelection,
  outcomeOrFailure,
  verdictScope,
  type GateFailure,
} from "@/econ/verdict";
import { netValue, type CellContext } from "@/econ/netvalues";
import { addDec, type Dec } from "@/econ/units";
import type {
  Action,
  ArmEconomics,
  ReceiptWarning,
  ScenarioCell,
  VerdictReceipt,
} from "@/schema/receipt";
import type { Day1Caps } from "@/econ/thresholds";
import { hashScope } from "@/lib/hash";

/**
 * §10.1 known-answer rows (SPEC-BE §6.14, §6.15, §4): "Verdict dominance",
 * "Exit at unchanged price", "Risk-driven reduction", "Replay versus fresh
 * run", and the §8.1 discipline that a gate failure is a typed failure —
 * never a verdict, never WAIT.
 *
 * Dominance grids are synthetic Δ grids: decideVerdict consumes the
 * per-cell stamped advantages (`cell.delta`), so a grid only needs
 * plausible cells, not a full economics run.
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

interface CellOptions {
  core: boolean;
  deltas: { REBALANCE: Dec; REDUCE: Dec; EXIT: Dec };
  tuple?: Partial<
    Pick<
      ScenarioCell,
      "price" | "volumeQ" | "tirLevel" | "coverage" | "costLevel" | "anomalyLevel"
    >
  >;
}

/** A synthetic paired cell whose stamped deltas drive the verdict rule. */
function makeCell(opts: CellOptions): ScenarioCell {
  const wait = "1000";
  const tuple = opts.tuple ?? {};
  return {
    price: tuple.price ?? "100",
    horizonDays: 7,
    volumeQ: tuple.volumeQ ?? "0.50",
    tirLevel: tuple.tirLevel ?? "mid",
    coverage: tuple.coverage ?? "1",
    costLevel: tuple.costLevel ?? "base",
    anomalyLevel: tuple.anomalyLevel ?? "observed",
    endpointEligible: { WAIT: true, REBALANCE: true, REDUCE: true, EXIT: true },
    feeIncome: { WAIT: "0", REBALANCE: "0", REDUCE: "0", EXIT: "0" },
    rewardIncome: { WAIT: "0", REBALANCE: "0", REDUCE: "0", EXIT: "0" },
    netValue: {
      WAIT: wait,
      REBALANCE: addDec(wait, opts.deltas.REBALANCE),
      REDUCE: addDec(wait, opts.deltas.REDUCE),
      EXIT: addDec(wait, opts.deltas.EXIT),
    },
    delta: { ...opts.deltas },
    core: opts.core,
    seriesCounts: { ...SERIES_COUNTS },
  };
}

/** Core grid: every cell's Δ_rebalance strictly positive. */
function corePositiveGrid(): ScenarioCell[] {
  return [
    makeCell({ core: true, deltas: { REBALANCE: "10", REDUCE: "1", EXIT: "2" } }),
    makeCell({ core: true, deltas: { REBALANCE: "3", REDUCE: "0", EXIT: "1" }, tuple: { price: "95" } }),
    makeCell({ core: true, deltas: { REBALANCE: "7", REDUCE: "2", EXIT: "4" }, tuple: { price: "115" } }),
  ];
}

interface PolicyInput {
  warnings?: ReceiptWarning[];
  rebalanceBlocked?: boolean;
}

const NO_POLICY: PolicyInput = {};

function decide(cells: ScenarioCell[], policy: PolicyInput = NO_POLICY, policyExitAllowed = false) {
  return decideVerdict({
    cells,
    perArmReasons: {},
    policy: {
      warnings: policy.warnings ?? [],
      rebalanceBlocked: policy.rebalanceBlocked ?? false,
    },
    policyExitAllowed,
  });
}

describe("verdict dominance (SPEC-BE §6.14, §10.1)", () => {
  it("all core positive with no negative stress cell is REBALANCE robust", () => {
    const stress = [
      makeCell({ core: false, deltas: { REBALANCE: "2", REDUCE: "-1", EXIT: "0" }, tuple: { price: "63" } }),
      makeCell({ core: false, deltas: { REBALANCE: "0.5", REDUCE: "1", EXIT: "-2" }, tuple: { price: "158" } }),
    ];
    const verdict = decide([...corePositiveGrid(), ...stress]);
    expect(verdict).toEqual({
      outcome: "REBALANCE",
      confidence: "robust",
      selectedAction: "REBALANCE",
      inspectTarget: "REBALANCE",
      failingCells: [],
    });
  });

  it("core positive with a negative stress cell is REBALANCE conditional and names it", () => {
    const failing = makeCell({
      core: false,
      deltas: { REBALANCE: "-4", REDUCE: "0", EXIT: "0" },
      tuple: {
        price: "63.5",
        volumeQ: "0.25",
        tirLevel: "max",
        coverage: "0.5",
        costLevel: "high",
        anomalyLevel: "adjusted",
      },
    });
    const verdict = decide([...corePositiveGrid(), failing]);
    expect(verdict.outcome).toBe("REBALANCE");
    expect(verdict.confidence).toBe("conditional");
    expect(verdict.selectedAction).toBe("REBALANCE");
    // §6.14: "Display failing cells" — the name carries the cell's pairing
    // tuple so the receipt can render exactly which stress scenario failed.
    expect(verdict.failingCells).toEqual(["63.5|0.25|max|0.5|high|adjusted"]);
  });

  it("mixed core signs are UNCERTAIN with no recommendation and INSPECT_EXIT", () => {
    const cells = [
      makeCell({ core: true, deltas: { REBALANCE: "10", REDUCE: "0", EXIT: "0" } }),
      makeCell({ core: true, deltas: { REBALANCE: "-3", REDUCE: "0", EXIT: "0" }, tuple: { price: "95" } }),
      makeCell({ core: true, deltas: { REBALANCE: "0", REDUCE: "0", EXIT: "0" }, tuple: { price: "115" } }),
    ];
    const verdict = decide(cells);
    expect(verdict.outcome).toBe("UNCERTAIN");
    expect(verdict.confidence).toBe("not supportable");
    expect(verdict.selectedAction).toBe("WAIT");
    expect(verdict.inspectTarget).toBe("EXIT");
    expect(verdict.failingCells).toEqual([]);
  });

  it("all core cells nonpositive with no override is WAIT", () => {
    const cells = [
      makeCell({ core: true, deltas: { REBALANCE: "-10", REDUCE: "-1", EXIT: "-2" } }),
      makeCell({ core: true, deltas: { REBALANCE: "0", REDUCE: "0", EXIT: "0" }, tuple: { price: "95" } }),
    ];
    const verdict = decide(cells);
    expect(verdict.outcome).toBe("WAIT");
    expect(verdict.selectedAction).toBe("WAIT");
    expect(verdict.inspectTarget).toBe("EXIT");
    // No stress cell beats waiting either, so the no-dominance evidence is
    // uniform across core and stress: robust.
    expect(verdict.confidence).toBe("robust");
  });

  it("WAIT with a stress cell that beats waiting is conditional", () => {
    const cells = [
      makeCell({ core: true, deltas: { REBALANCE: "-10", REDUCE: "-1", EXIT: "-2" } }),
      makeCell({ core: true, deltas: { REBALANCE: "0", REDUCE: "0", EXIT: "0" }, tuple: { price: "95" } }),
      makeCell({ core: false, deltas: { REBALANCE: "-1", REDUCE: "0", EXIT: "5" }, tuple: { price: "63" } }),
    ];
    const verdict = decide(cells);
    expect(verdict.outcome).toBe("WAIT");
    expect(verdict.confidence).toBe("conditional");
  });
});

describe("precedence: policy-driven EXIT/REDUCE outrank a positive REBALANCE (§6.14)", () => {
  it("a share breach with no exit allowance selects the risk-driven REDUCE", () => {
    const cells = [...corePositiveGrid()];
    const withoutBreach = decide(cells);
    expect(withoutBreach.outcome).toBe("REBALANCE");
    expect(withoutBreach.confidence).toBe("robust");

    const verdict = decide(cells, { warnings: ["ACTIVE_SHARE_UNSUPPORTED"], rebalanceBlocked: true });
    // The reduction is recorded as policy-driven: the same cells that would
    // be REBALANCE robust flip to REDUCE purely because the breach demands
    // action — never a profit claim (§10.1 "Risk-driven reduction").
    expect(verdict.outcome).toBe("REDUCE");
    expect(verdict.selectedAction).toBe("REDUCE");
    expect(verdict.confidence).toBe("not supportable");
    expect(verdict.inspectTarget).toBe("REDUCE");
  });

  it("an explicit full-exit allowance selects policy-driven EXIT", () => {
    const verdict = decide(corePositiveGrid(), { rebalanceBlocked: true }, true);
    expect(verdict.outcome).toBe("EXIT");
    expect(verdict.selectedAction).toBe("EXIT");
    expect(verdict.inspectTarget).toBe("EXIT");
    expect(verdict.confidence).toBe("not supportable");
  });

  it("ACTIVE_SHARE_UNSUPPORTED blocks rebalance even without the blocked flag", () => {
    const verdict = decide(corePositiveGrid(), { warnings: ["ACTIVE_SHARE_UNSUPPORTED"] });
    expect(verdict.outcome).toBe("REDUCE");
  });

  it("an exit allowance without a breach never forces EXIT", () => {
    const verdict = decide(corePositiveGrid(), NO_POLICY, true);
    expect(verdict.outcome).toBe("REBALANCE");
  });

  it("a removed REBALANCE arm (per-arm infeasibility) yields WAIT when no breach demands action", () => {
    const verdict = decideVerdict({
      cells: corePositiveGrid(),
      perArmReasons: { REBALANCE: ["REBALANCE_INFEASIBLE_FUNDS"] },
      policy: { warnings: [], rebalanceBlocked: false },
      policyExitAllowed: false,
    });
    expect(verdict.outcome).toBe("WAIT");
    expect(verdict.selectedAction).toBe("WAIT");
  });
});

describe("risk-driven reduction (§10.1)", () => {
  it("reduction is justified by the breach alone, not by its own dominance", () => {
    // The REDUCE arm loses value in every cell — a policy-driven reduction is
    // still the verdict, with no economic-support claim attached.
    const cells = [
      makeCell({ core: true, deltas: { REBALANCE: "10", REDUCE: "-5", EXIT: "-9" } }),
      makeCell({ core: true, deltas: { REBALANCE: "4", REDUCE: "-2", EXIT: "-3" }, tuple: { price: "95" } }),
    ];
    const verdict = decide(cells, { warnings: ["ACTIVE_SHARE_UNSUPPORTED"], rebalanceBlocked: true });
    expect(verdict.outcome).toBe("REDUCE");
    expect(verdict.confidence).toBe("not supportable");
  });
});

describe("gate failure yields typed failure, never WAIT (§8.1 class ii)", () => {
  it("evaluateGateFailures returns the first failure and null on none", () => {
    const first: GateFailure = { code: "SNAPSHOT_UNSTABLE" };
    const second: GateFailure = { code: "STALE_SOURCE" };
    expect(evaluateGateFailures([first, second])).toBe(first);
    expect(evaluateGateFailures([])).toBeNull();
  });

  it("outcomeOrFailure returns the typed-failure response arm with next filled", () => {
    const cells = corePositiveGrid(); // a verdict-producing matrix on purpose
    const response = outcomeOrFailure(cells, { code: "SNAPSHOT_UNSTABLE" });
    expect(response.class).toBe("typed_failure");
    expect(response.failure.code).toBe("SNAPSHOT_UNSTABLE");
    expect(response.failure.next.length).toBeGreaterThan(0);
    // Class (ii) carries no verdict fields at all — never a recommendation.
    expect("outcome" in response).toBe(false);
    expect("selectedAction" in response).toBe(false);
  });

  it("failureWithNext fills measured/threshold and the per-code next sentence", () => {
    const failure = failureWithNext(
      "DATA_COVERAGE_INSUFFICIENT",
      "512",
      "300",
    );
    expect(failure).toEqual({
      code: "DATA_COVERAGE_INSUFFICIENT",
      measured: "512",
      threshold: "300",
      next: "Re-run when fresher data is available; if the measured cap still fails before Day 7, this is a re-target decision.",
    });
    // Every terminal code has a next sentence — no bare failures.
    for (const code of [
      "SNAPSHOT_UNSTABLE",
      "STALE_SOURCE",
      "DATA_COVERAGE_INSUFFICIENT",
      "INSUFFICIENT_HISTORY",
      "ANOMALY_UNSUPPORTED",
      "DISCOVERY_UNSUPPORTED",
      "POOL_PRICE_MISMATCH",
      "CURSOR_FAILURE",
      "REWARD_VALUATION_UNSUPPORTED",
    ] as const) {
      expect(failureWithNext(code).next.length).toBeGreaterThan(0);
    }
  });
});

describe("checkThresholds implements the §6.15 coverage rows", () => {
  const caps: Day1Caps = {
    measuredAtUtc: "2026-12-05T03:08:02.013Z",
    sampleCount: 30,
    measuredP95LagSeconds: 58,
    lagCapSeconds: 118,
    lagCapMaxSeconds: 300,
    swapCoverage: 0.999,
    returnedCoverage7d: 1,
    retentionDays: 28,
    largestCompleteHorizonDays: null,
    r1mP95Bps: 49.9,
  };

  function input(overrides: Partial<Parameters<typeof checkThresholds>[0]> = {}) {
    return {
      returnedCoverage: "0.95",
      swapCoverage: "0.75",
      completeWindows: 4,
      lagSeconds: 100,
      caps,
      priceGapBps: "5",
      tauBps: "20",
      ...overrides,
    };
  }

  it("passes a healthy run with zero failures", () => {
    expect(checkThresholds(input())).toEqual([]);
  });

  it("flags returned coverage below the ratified minimum as INSUFFICIENT_HISTORY", () => {
    expect(checkThresholds(input({ returnedCoverage: "0.85" }))).toEqual([
      { code: "INSUFFICIENT_HISTORY", measured: "0.85", threshold: "0.9" },
    ]);
  });

  it("flags swap coverage below the robust minimum as DATA_COVERAGE_INSUFFICIENT", () => {
    expect(checkThresholds(input({ swapCoverage: "0.49" }))).toEqual([
      { code: "DATA_COVERAGE_INSUFFICIENT", measured: "0.49", threshold: "0.5" },
    ]);
  });

  it("flags fewer than the required complete windows as DATA_COVERAGE_INSUFFICIENT", () => {
    expect(checkThresholds(input({ completeWindows: 3 }))).toEqual([
      { code: "DATA_COVERAGE_INSUFFICIENT", measured: "3", threshold: "4" },
    ]);
  });

  it("flags a candle lag beyond the measured cap as DATA_COVERAGE_INSUFFICIENT", () => {
    expect(checkThresholds(input({ lagSeconds: 119 }))).toEqual([
      { code: "DATA_COVERAGE_INSUFFICIENT", measured: "119", threshold: "118" },
    ]);
  });

  it("flags a price gap beyond τ as POOL_PRICE_MISMATCH", () => {
    expect(checkThresholds(input({ priceGapBps: "35" }))).toEqual([
      { code: "POOL_PRICE_MISMATCH", measured: "35", threshold: "20" },
    ]);
  });

  it("reports failures in the §6.15 table row order", () => {
    const failures = checkThresholds(
      input({
        lagSeconds: 400,
        returnedCoverage: "0.1",
        swapCoverage: "0.1",
        completeWindows: 0,
        priceGapBps: "999",
      }),
    );
    expect(failures.map((f) => f.code)).toEqual([
      "DATA_COVERAGE_INSUFFICIENT",
      "INSUFFICIENT_HISTORY",
      "DATA_COVERAGE_INSUFFICIENT",
      "DATA_COVERAGE_INSUFFICIENT",
      "POOL_PRICE_MISMATCH",
    ]);
  });

  it("does not gate the LVR sensitivity threshold (80% is suppression, not failure)", () => {
    expect(checkThresholds(input({ swapCoverage: "0.6" }))).toEqual([]);
  });
});

describe("inspection selection (§6.14, deterministic)", () => {
  it("follows the selected non-WAIT arm", () => {
    expect(inspectionSelection({ outcome: "REBALANCE", selectedAction: "REBALANCE" })).toBe("REBALANCE");
    expect(inspectionSelection({ outcome: "REDUCE", selectedAction: "REDUCE" })).toBe("REDUCE");
    expect(inspectionSelection({ outcome: "EXIT", selectedAction: "EXIT" })).toBe("EXIT");
  });

  it("falls back to EXIT (INSPECT_EXIT) when no non-WAIT arm is eligible", () => {
    expect(inspectionSelection({ outcome: "WAIT", selectedAction: "WAIT" })).toBe("EXIT");
    expect(inspectionSelection({ outcome: "UNCERTAIN", selectedAction: "WAIT" })).toBe("EXIT");
  });
});

describe("exit at unchanged price (§10.1)", () => {
  it("with zero future fees and costs, EXIT at P0 equals current total value", () => {
    const ctx: CellContext = {
      price: "100",
      volumeQ: "0.50",
      tirLevel: "mid",
      coverage: "1",
      costLevel: "base",
      anomalyLevel: "observed",
    };
    const carry = { feesOwedAtPrice: "0", topUpValue: "0" };
    // Current position: L = 1000 on [25, 400] at P0 = 100 is exactly
    // 50 A + 5000 B = 10000 B of principal. A full-exit arm withdraws
    // exactly that inventory, so exit value equals the unexited position.
    const exit = makeArm("EXIT", { liquidity: "0", withdrawn: { a: "50", b: "5000" } });
    const wait = makeArm("WAIT");
    expect(netValue("EXIT", ctx, exit, carry)).toBe("10000");
    expect(netValue("WAIT", ctx, wait, carry)).toBe("10000");
    // No phantom improvement: the EXIT advantage over waiting is exactly 0.
    expect(netValue("EXIT", ctx, exit, carry)).toBe(netValue("WAIT", ctx, wait, carry));
  });
});

/** A minimal but schema-complete receipt for hash-scope tests. */
function makeReceipt(overrides: Partial<VerdictReceipt> = {}): VerdictReceipt {
  const arm = makeArm("WAIT");
  const base: VerdictReceipt = {
    snapshotId: "snap-1",
    computedAt: "2026-12-05T00:00:00.000Z",
    chainSlot: 12345,
    dataAsOf: "2026-12-05T00:00:00.000Z",
    usdAsOf: "2026-12-05T00:00:00.000Z",
    freshUntilUtc: "2026-12-05T00:01:30.000Z",
    modelVersion: "lpverdict-orca-clmm-v1",
    inputs: {
      position: {
        mint: "MINT111111111111111111111111111111111111111",
        positionAccount: "POS111111111111111111111111111111111111111",
        owner: "OWN1111111111111111111111111111111111111111",
        lowerTick: -13860,
        upperTick: 27630,
        liquidityL: "1000",
        feeOwedA: "2",
        feeOwedB: "50",
        openingTimeUtc: 1764800400,
      },
      pool: {
        address: "POOL11111111111111111111111111111111111111",
        dexId: "orca",
        feeRateHundredthsBp: 0,
        protocolFeeRateBp: 0,
        tickSpacing: 64,
        sqrtPriceX64: "18446744073709551616",
        currentTick: 0,
        liquidityPool: "1000000",
        feeTierIndex: 2,
        isFixedFee: true,
        mints: {
          a: { address: "MINTA1111111111111111111111111111111111111", decimals: 9, freezeAuthority: null },
          b: { address: "MINTB1111111111111111111111111111111111111", decimals: 6, freezeAuthority: null },
        },
        lowerTick: -13860,
        upperTick: 27630,
      },
      discovery: {
        ranked: [{ poolAddress: "POOL11111111111111111111111111111111111111", volume7dB: "10" }],
        rejections: [],
        selected: {
          poolAddress: "POOL11111111111111111111111111111111111111",
          positionMint: "MINT111111111111111111111111111111111111111",
          activeShare: "0.01",
        },
        walletMode: "third_party_owner_as_fee_payer",
      },
      overrides: null,
    },
    manifest: {
      endpoints: [],
      rpcReads: [],
      quota: { startRemaining: null, endRemaining: null },
      attribution: { coingecko: true },
    },
    current: {
      amountA: "50",
      amountB: "5000",
      priceP0: "100",
      lowerBound: "25",
      upperBound: "400",
      inRange: true,
      feesOwedCurrent: "1000",
      principalValueB: "10000",
      totalValueB: "11000",
      activeShare: "0.01",
      exposureAPct: "UNKNOWN",
      exposureBPct: "UNKNOWN",
      inventory: { closeQuoteA: "50", closeQuoteB: "5000" },
      declaredTopUp: null,
      warnings: [],
      rewardStates: [],
    },
    baselines: { hodlValue: "10000", passiveValue: "9900", ilPct: "1", depositHodlAllowed: true },
    lvr: { state: "suppressed", reason: "coverage gate off" },
    cells: [makeCell({ core: true, deltas: { REBALANCE: "1", REDUCE: "0", EXIT: "0" } })],
    arms: { WAIT: arm, REBALANCE: makeArm("REBALANCE"), REDUCE: makeArm("REDUCE"), EXIT: makeArm("EXIT") },
    perArmReasons: {},
    warnings: [],
    excludedComponents: [
      "MEV not captured by LVR",
      "historical active-liquidity changes",
      "taxes",
      "protocol exploits",
    ],
    selectedAction: "REBALANCE",
    inspectTarget: "REBALANCE",
    outcome: "REBALANCE",
    confidence: "robust",
    failingCells: [],
    priceSeries: [],
    seriesCounts: { ...SERIES_COUNTS },
    coverageDays: [
      { dayUtc: "2026-12-04", returnedCoverage: "1", swapCoverage: "0.99", lagSeconds: 50 },
    ],
    anomaly: { fraction: null, tradesValidated: 0, notionalMismatchPct: "0", supported: true, reasons: [] },
    tokenRisk: null,
    horizonDays: 7,
    horizonDisclosure: null,
    evaluationHash: "aa".repeat(32),
    verdictHash: "bb".repeat(32),
  };
  return { ...base, ...overrides };
}

describe("replay reproduces hashes bit-identically (§4, §10.1)", () => {
  it("verdictScope over the same receipt hashes identically twice", () => {
    const receipt = makeReceipt();
    expect(hashScope(verdictScope(receipt))).toBe(hashScope(verdictScope(receipt)));
  });

  it("adding an inspect field does not change hashScope(verdictScope(receipt))", () => {
    const receipt = makeReceipt();
    const inspected: VerdictReceipt = { ...receipt, inspectTarget: "EXIT" };
    expect(inspected.inspectTarget).not.toBe(receipt.inspectTarget);
    // The verdict scope builder excludes inspect fields by construction
    // (§4: verdictHash excludes inspect and receipt fields).
    expect(hashScope(verdictScope(inspected))).toBe(hashScope(verdictScope(receipt)));
  });

  it("envelope and receipt-only fields never enter the verdict scope", () => {
    const receipt = makeReceipt();
    const restamped: VerdictReceipt = {
      ...receipt,
      computedAt: "2026-12-05T00:00:01.000Z",
      evaluationHash: "cc".repeat(32),
      verdictHash: "dd".repeat(32),
    };
    expect(hashScope(verdictScope(restamped))).toBe(hashScope(verdictScope(receipt)));
  });

  it("the recommended verdict itself does change the verdict scope", () => {
    const receipt = makeReceipt();
    const changed: VerdictReceipt = { ...receipt, outcome: "WAIT", confidence: "conditional" };
    expect(hashScope(verdictScope(changed))).not.toBe(hashScope(verdictScope(receipt)));
  });

  it("evaluationScope is stable under key reordering of its inputs", () => {
    const receipt = makeReceipt();
    const a = hashScope(evaluationScope(receipt.inputs, receipt.cells, receipt.baselines));
    // Same content, different insertion order for every input object level.
    const reorderedInputs = {
      overrides: null,
      discovery: {
        walletMode: receipt.inputs.discovery.walletMode,
        selected: {
          activeShare: receipt.inputs.discovery.selected.activeShare,
          positionMint: receipt.inputs.discovery.selected.positionMint,
          poolAddress: receipt.inputs.discovery.selected.poolAddress,
        },
        rejections: [],
        ranked: receipt.inputs.discovery.ranked,
      },
      pool: {
        upperTick: receipt.inputs.pool.upperTick,
        lowerTick: receipt.inputs.pool.lowerTick,
        mints: {
          b: receipt.inputs.pool.mints.b,
          a: receipt.inputs.pool.mints.a,
        },
        isFixedFee: receipt.inputs.pool.isFixedFee,
        feeTierIndex: receipt.inputs.pool.feeTierIndex,
        liquidityPool: receipt.inputs.pool.liquidityPool,
        currentTick: receipt.inputs.pool.currentTick,
        sqrtPriceX64: receipt.inputs.pool.sqrtPriceX64,
        tickSpacing: receipt.inputs.pool.tickSpacing,
        protocolFeeRateBp: receipt.inputs.pool.protocolFeeRateBp,
        feeRateHundredthsBp: receipt.inputs.pool.feeRateHundredthsBp,
        dexId: receipt.inputs.pool.dexId,
        address: receipt.inputs.pool.address,
      },
      position: {
        openingTimeUtc: receipt.inputs.position.openingTimeUtc,
        feeOwedB: receipt.inputs.position.feeOwedB,
        feeOwedA: receipt.inputs.position.feeOwedA,
        liquidityL: receipt.inputs.position.liquidityL,
        upperTick: receipt.inputs.position.upperTick,
        lowerTick: receipt.inputs.position.lowerTick,
        owner: receipt.inputs.position.owner,
        positionAccount: receipt.inputs.position.positionAccount,
        mint: receipt.inputs.position.mint,
      },
    };
    const b = hashScope(evaluationScope(reorderedInputs, receipt.cells, receipt.baselines));
    expect(a).toBe(b);
  });

  it("evaluationScope moves when scenario outputs move", () => {
    const receipt = makeReceipt();
    const otherCells = [makeCell({ core: true, deltas: { REBALANCE: "2", REDUCE: "0", EXIT: "0" } })];
    expect(
      hashScope(evaluationScope(receipt.inputs, otherCells, receipt.baselines)),
    ).not.toBe(hashScope(evaluationScope(receipt.inputs, receipt.cells, receipt.baselines)));
  });
});
