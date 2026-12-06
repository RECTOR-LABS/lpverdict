import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { orcaRangeQuoter } from "@/providers/orca-quotes";
import {
  DEFAULT_EXCLUDED_COMPONENTS,
  buildArmEconomics,
  defaultExcludedComponents,
  fundsShortfallNote,
  lvrStateFor,
  perArmReasons,
  replaceRemovedRebalance,
  type FeeEstimates,
} from "@/pipeline/arms";
import { hodlScope } from "@/econ/baselines";
import { adjustDecimals, mulDec, tickIndexToPrice, type Dec } from "@/econ/units";
import type { MarketData } from "@/pipeline/market";
import type { NormalizedSnapshot } from "@/pipeline/snapshot";
import type { Bar } from "@/econ/tir";
import type { FeePayerPreflight } from "@/pipeline/import";

/* ───────────────── fixture snapshot: the sdk-comparison literals ───────────────── */

const FIXTURE = JSON.parse(
  readFileSync(new URL("../../fixtures/sdk-comparison/position-fixture.json", import.meta.url), "utf8"),
) as {
  addresses: Record<string, string> & { tickArrays: string[] };
  literals: Record<string, unknown>;
  expectedQuotes: Record<string, string> & { rangeQuote: Record<string, string> };
};

const L = FIXTURE.literals;
const OWNER = FIXTURE.addresses.owner;
// The fixture pool is 9/6 decimals, so the human B-per-A price space sits
// 10^3 above the raw tick ratio (P0 = 1000 at tick 0).
const humanTick = (tick: number): Dec => mulDec(tickIndexToPrice(tick), "1000");

function snapshot(): NormalizedSnapshot {
  return {
    snapshotId: "arms-test-snapshot",
    computedAt: "2026-12-06T00:00:00.000Z",
    chainSlot: 200,
    dataAsOf: "2026-12-06T00:00:00.000Z",
    usdAsOf: "2026-12-06T00:00:00.000Z",
    pool: {
      address: FIXTURE.addresses.pool,
      dexId: "orca",
      feeRateHundredthsBp: 3000,
      protocolFeeRateBp: 3333,
      tickSpacing: 64,
      sqrtPriceX64: L.sqrtPriceX64 as string,
      currentTick: 0,
      liquidityPool: L.liquidityPool as string,
      feeTierIndex: 64,
      isFixedFee: true,
      mints: {
        a: { address: FIXTURE.addresses.mintA, decimals: 9, freezeAuthority: null },
        b: { address: FIXTURE.addresses.mintB, decimals: 6, freezeAuthority: null },
      },
      lowerTick: -192,
      upperTick: 320,
    },
    position: {
      mint: FIXTURE.addresses.positionMint,
      positionAccount: FIXTURE.addresses.positionAccount,
      owner: OWNER,
      lowerTick: -192,
      upperTick: 320,
      liquidityL: L.positionLiquidity as string,
      feeOwedA: "42",
      feeOwedB: "43",
      openingTimeUtc: null,
    },
    rewards: [
      {
        mint: FIXTURE.addresses.rewardMint,
        decimals: 6,
        emissionsPerSecondX64: L.rewardEmissionsPerSecondX64 as string,
        vaultBalanceRaw: "1000000000",
      },
    ],
    ticks: [],
    feeGrowth: {
      poolGlobalA: "1000",
      poolGlobalB: "2000",
      positionCheckpointA: "7",
      positionCheckpointB: "9",
      rewardLastUpdatedTimestamp: "1733500000",
    },
  };
}

/* ───────────────── market data: a two-level price path over a one-minute grid ───────────────── */

const BARS = 1440;
/** 60% of the bars sit below the position's range; the rest at the current price. */
const BELOW_SHARE = 0.6;

function bars(): Bar[] {
  const gridStart = 1_794_912_000; // minute-aligned epoch (2026-11-26T00:00Z)
  const belowMinutes = Math.floor(BARS * BELOW_SHARE);
  return Array.from({ length: BARS }, (_, i): Bar => {
    const price = i < belowMinutes ? "978" : "1000";
    return {
      intervalStartUtc: gridStart + i * 60,
      open: price,
      high: price,
      low: price,
      close: price,
      volumeB: "100000",
      empty: false,
      missing: false,
    };
  });
}

function market(overrides: Partial<MarketData> = {}): MarketData {
  return {
    bars: bars(),
    completeWindows: [],
    quantiles: { q25: "1008000000", q50: "1008000000", q75: "1008000000" },
    low7: "978",
    high7: "1000",
    anomaly: { fraction: null, tradesValidated: 0, notionalMismatchPct: "0", supported: false, reasons: ["empty_sample"] },
    anomalyInputs: { sample: [], candleByMinute: new Map(), ohlcvVolumeB: "0", sampledWindowVolumeB: "0" },
    coverageDays: [],
    orientation: {
      baseMint: FIXTURE.addresses.mintA,
      quoteMint: FIXTURE.addresses.mintB,
      decimalsA: 6,
      decimalsB: 9,
    },
    horizonDays: 7,
    horizonDisclosure: null,
    tauBps: "2",
    lagSeconds: 0,
    usdPrices: {
      solUsd: "150",
      aUsd: "0.5",
      bUsd: "1",
      rewardUsds: { [FIXTURE.addresses.rewardMint]: "0.5" },
    },
    usdFetchedAtUtc: "2026-12-06T00:00:00.000Z",
    tokenRisk: null,
    lvrGate: { enabled: true },
    priceBperA: () => "1" as Dec,
    dataQuality: { tradeFindings: [], candleFindings: [] },
    ...overrides,
  };
}

const WALLET_MODE = {
  mode: "third_party_owner_as_fee_payer",
  ratifiedAtUtc: "2026-12-06T10:53:00Z",
  ruledBy: "rector",
} as const;
const LVR_MODE = { enabled: true } as const;
const FEES: FeeEstimates = {
  networkFeeLamports: BigInt(5000),
  priorityFeeP50B: "0.012",
  priorityFeeP95B: "0.018",
};

const FUNDED: FeePayerPreflight = { owner: OWNER, required: BigInt(1_000_000), available: BigInt(10_000_000_000), ok: true };
const UNDERFUNDED: FeePayerPreflight = { owner: OWNER, required: BigInt(1_000_000), available: BigInt(100), ok: false };

const ARMS = buildArmEconomics(snapshot(), market(), WALLET_MODE, LVR_MODE, FEES);

/* ───────────────── assertions ───────────────── */

describe("buildArmEconomics", () => {
  it("builds all four arms with costsByLevel at all three levels", () => {
    for (const action of ["WAIT", "REBALANCE", "REDUCE", "EXIT"] as const) {
      expect(ARMS[action].action).toBe(action);
      expect(Object.keys(ARMS[action].costsByLevel).sort()).toEqual(["base", "high", "low"]);
      for (const level of ["low", "base", "high"] as const) {
        // EXIT books the reclaimed position rent against one-off costs, so a
      // negative net total is legitimate there; every total is a canonical Dec.
      expect(ARMS[action].costsByLevel[level].total).toMatch(/^-?\d+(\.\d+)?$/);
      }
    }
    // WAIT costs nothing at all (§6.11).
    for (const level of ["low", "base", "high"] as const) {
      expect(ARMS.WAIT.costsByLevel[level].total).toBe("0");
      expect(ARMS.WAIT.costsByLevel[level].allowanceRange).toBeNull();
      expect(ARMS.WAIT.costsByLevel[level].downtime).toBe("0");
    }
    // Cost levels are ordered: low ≤ base ≤ high for every non-WAIT arm.
    for (const action of ["REBALANCE", "REDUCE", "EXIT"] as const) {
      const { low, base, high } = ARMS[action].costsByLevel;
      expect(Number(low.total)).toBeLessThanOrEqual(Number(base.total));
      expect(Number(base.total)).toBeLessThanOrEqual(Number(high.total));
    }
  });

  it("keeps WAIT as-is: current bounds, hybrid liquidity, the position's share and TIR", () => {
    expect(ARMS.WAIT.bounds).toEqual({ lower: humanTick(-192), upper: humanTick(320) });
    // TIR over the path: 60% of bars below the range, the rest inside.
    expect(ARMS.WAIT.tir.min).toBe("0.4");
    expect(ARMS.WAIT.tir.max).toBe("0.4");
    expect(ARMS.WAIT.tir.mid).toBe("0.4");
    expect(ARMS.WAIT.activeShareAfter).toBe("0.002");
  });

  it("REDUCE carries the smallest sufficient fraction's SDK withdrawal quote", () => {
    // s0 = 0.2% is already within the 25% block, so the smallest fraction suffices.
    expect(ARMS.REDUCE.bounds).toEqual(ARMS.WAIT.bounds);
    expect(ARMS.REDUCE.withdrawn).toBeDefined();
    // 25% of the close quote, with the SDK's rounding — the fixture's literals.
    expect(ARMS.REDUCE.withdrawn?.a).toBe(adjustDecimals(BigInt(FIXTURE.expectedQuotes.decrease25A), 9));
    expect(ARMS.REDUCE.withdrawn?.b).toBe(adjustDecimals(BigInt(FIXTURE.expectedQuotes.decrease25B), 6));
    // Remaining hybrid liquidity is 75% of WAIT's (fraction rounding exact).
    const ratio = Number(ARMS.REDUCE.liquidity) / Number(ARMS.WAIT.liquidity);
    expect(Math.abs(ratio - 0.75)).toBeLessThan(1e-9);
  });

  it("EXIT is the 100% decrease with the close-quote withdrawal and zero share", () => {
    expect(ARMS.EXIT.liquidity).toBe("0");
    expect(ARMS.EXIT.activeShareAfter).toBe("0");
    // The fixture's close-quote literals, converted to human units.
    expect(ARMS.EXIT.withdrawn?.a).toBe(adjustDecimals(BigInt(FIXTURE.expectedQuotes.closeQuoteA), 9));
    expect(ARMS.EXIT.withdrawn?.b).toBe(adjustDecimals(BigInt(FIXTURE.expectedQuotes.closeQuoteB), 6));
  });

  it("REBALANCE runs the inventory search: maximum-deployed candidate with quoted residual", () => {
    // The grid search maximizes deployed principal value: the winner re-centers
    // so P0 sits lower in the range, deploying the A-heavy inventory further.
    expect(ARMS.REBALANCE.candidate).toEqual({ j: 2, lowerTick: -192, upperTick: 384 });
    expect(ARMS.REBALANCE.bounds).toEqual({ lower: humanTick(-192), upper: humanTick(384) });
    expect(ARMS.REBALANCE.reasons).toEqual([]);
    // The arm's residual is the quoter's untouched remainder — deployed plus
    // residual conserves the close-quote inventory exactly (principal-only).
    const quoterQuote = orcaRangeQuoter({ snapshot: snapshot() })(
      -192,
      384,
      BigInt(FIXTURE.expectedQuotes.rangeQuote.inventoryARaw),
      BigInt(FIXTURE.expectedQuotes.rangeQuote.inventoryBRaw),
    );
    expect(ARMS.REBALANCE.residual).toEqual({
      a: adjustDecimals(quoterQuote.residualARaw, 9),
      b: adjustDecimals(quoterQuote.residualBRaw, 6),
    });
    expect(quoterQuote.deployedARaw + quoterQuote.residualARaw).toBe(
      BigInt(FIXTURE.expectedQuotes.rangeQuote.inventoryARaw),
    );
    expect(quoterQuote.deployedBRaw + quoterQuote.residualBRaw).toBe(
      BigInt(FIXTURE.expectedQuotes.rangeQuote.inventoryBRaw),
    );
    // The path's below-range bars keep the candidate's TIR honest (not 1).
    expect(ARMS.REBALANCE.tir).toEqual({ min: "0.4", mid: "0.4", max: "0.4" });
  });
});

describe("perArmReasons and the removed-REBALANCE arm", () => {
  it("funded preflight yields no reasons; an underfunded owner removes REBALANCE", () => {
    expect(perArmReasons(ARMS, FUNDED)).toEqual({});
    expect(perArmReasons(ARMS, UNDERFUNDED)).toEqual({
      REBALANCE: ["REBALANCE_INFEASIBLE_FUNDS"],
    });
  });

  it("the removed arm is replaced by a WAIT mirror — never simulated as funded", () => {
    const removed = replaceRemovedRebalance(ARMS, perArmReasons(ARMS, UNDERFUNDED));
    expect(removed.REBALANCE.action).toBe("REBALANCE");
    expect(removed.REBALANCE.reasons).toEqual(["REBALANCE_INFEASIBLE_FUNDS"]);
    // The mirror is economically identical to WAIT, so Δ_REBALANCE is 0 in
    // every cell and the arm can never win a dominance comparison.
    expect(removed.REBALANCE.bounds).toEqual(removed.WAIT.bounds);
    expect(removed.REBALANCE.liquidity).toBe(removed.WAIT.liquidity);
    expect(removed.REBALANCE.tir).toEqual(removed.WAIT.tir);
    expect(removed.REBALANCE.costsByLevel).toEqual(removed.WAIT.costsByLevel);
    // The zero residual quote makes the mirror a legal REBALANCE arm for
    // the cell kernel: netValue adds nothing, so Δ_REBALANCE reads 0.
    expect(removed.REBALANCE.residual).toEqual({ a: "0", b: "0" });
    expect(removed.WAIT.reasons).toEqual([]);
    // A funded run passes the arms through unchanged.
    expect(replaceRemovedRebalance(ARMS, {})).toBe(ARMS);
  });
});

describe("defaultExcludedComponents", () => {
  it("carries the four §7.3 defaults on every result", () => {
    const components = defaultExcludedComponents({
      openingTimeUtc: 1_700_000_000,
      rewardStates: [],
      preflight: FUNDED,
      networkFeeKnown: true,
    });
    expect(components.slice(0, 4)).toEqual([...DEFAULT_EXCLUDED_COMPONENTS]);
    expect(DEFAULT_EXCLUDED_COMPONENTS).toHaveLength(4);
  });

  it("discloses the blocked deposit-HODL note when the opening time is unknown", () => {
    expect(hodlScope(null).depositHodlAllowed).toBe(false);
    const components = defaultExcludedComponents({
      openingTimeUtc: null,
      rewardStates: [],
      preflight: FUNDED,
      networkFeeKnown: true,
    });
    expect(components.some((note) => note.includes("Original-deposit HODL"))).toBe(true);
    // Current-composition scenarios stay evaluated regardless — the note is
    // a disclosure, and the exposure inputs remain priced (asserted above).
  });

  it("discloses per-reward exclusions, a preflight shortfall and a missing fee estimate", () => {
    const components = defaultExcludedComponents({
      openingTimeUtc: null,
      rewardStates: [{ state: "excluded", reason: "REWARD_PROGRAM_UNSUPPORTED" }],
      preflight: UNDERFUNDED,
      networkFeeKnown: false,
    });
    expect(components).toContain("Reward excluded: REWARD_PROGRAM_UNSUPPORTED");
    expect(components.some((note) => note.startsWith("Rebalance funding preflight failed: required"))).toBe(true);
    expect(components.some((note) => note.includes("Network fee estimate unavailable"))).toBe(true);
  });

  it("renders the preflight shortfall in SOL without leaking more than balances", () => {
    expect(fundsShortfallNote(FUNDED)).toBeNull();
    const note = fundsShortfallNote(UNDERFUNDED) as string;
    expect(note).toContain("required 0.001 SOL");
    expect(note).toContain("available 0.0000001 SOL");
    expect(fundsShortfallNote({ ...UNDERFUNDED, required: null }) ?? "").toContain("estimate was unusable");
  });
});

describe("lvrStateFor", () => {
  it("is enabled with a rate when the mode and the coverage gate both hold", () => {
    const state = lvrStateFor(LVR_MODE, market(), snapshot());
    expect(state.state).toBe("enabled");
    expect(state.rateBPerSecond).toMatch(/^\d+(\.\d+)?$/);
    expect(Number(state.rateBPerSecond)).toBeGreaterThan(0);
  });

  it("is zero out of range (dx/dP = 0), never a fabricated rate", () => {
    const outOfRange = {
      ...snapshot(),
      position: { ...snapshot().position, lowerTick: 64, upperTick: 128 },
    };
    const state = lvrStateFor(LVR_MODE, market(), outOfRange);
    expect(state.state).toBe("enabled");
    expect(state.rateBPerSecond).toBe("0");
  });

  it("is suppressed with the gate's reason when lvrCoverageGate fails", () => {
    const state = lvrStateFor(LVR_MODE, market({ lvrGate: { enabled: false, reason: "no swap-minute bars in the evaluation window" } }), snapshot());
    expect(state).toEqual({ state: "suppressed", reason: "no swap-minute bars in the evaluation window" });
  });

  it("is suppressed with reason when config/lvr-mode.json disables it", () => {
    const state = lvrStateFor({ enabled: false }, market(), snapshot());
    expect(state.state).toBe("suppressed");
    expect(state.reason).toContain("lvr-mode config");
  });
});

