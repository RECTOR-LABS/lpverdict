import { describe, expect, it } from "vitest";
import { evaluatePolicy, exposureShares, loadPolicy } from "@/econ/policy";

/** Neutral exposure below the single-token threshold, for active-share rows. */
const midExposure = { aPct: "0.5", bPct: "0.5" };

describe("exposure-policy reduction (SPEC-BE §10.1)", () => {
  it("keeps a share exactly at 10% silent — warn is strictly above", () => {
    const decision = evaluatePolicy({ s0: "0.10", exposure: midExposure, vLp: "1000" });
    expect(decision.warnings).toEqual([]);
    expect(decision.rebalanceBlocked).toBe(false);
  });

  it("warns strictly above 10% without blocking rebalance", () => {
    const decision = evaluatePolicy({ s0: "0.11", exposure: midExposure, vLp: "1000" });
    expect(decision.warnings).toEqual(["ACTIVE_SHARE_WARNING"]);
    expect(decision.rebalanceBlocked).toBe(false);
  });

  it("warns only at 25% — the block is strictly above", () => {
    const decision = evaluatePolicy({ s0: "0.25", exposure: midExposure, vLp: "1000" });
    expect(decision.warnings).toEqual(["ACTIVE_SHARE_WARNING"]);
    expect(decision.rebalanceBlocked).toBe(false);
  });

  it("marks active share unsupported strictly above 25% and blocks rebalance", () => {
    const decision = evaluatePolicy({ s0: "0.26", exposure: midExposure, vLp: "1000" });
    expect(decision.warnings).toEqual(["ACTIVE_SHARE_UNSUPPORTED"]);
    expect(decision.rebalanceBlocked).toBe(true);
  });

  it("stays silent at 99.4% exposure in token A", () => {
    const decision = evaluatePolicy({
      s0: "0.1",
      exposure: { aPct: "0.994", bPct: "0.006" },
      vLp: "1000",
    });
    expect(decision.warnings).toEqual([]);
  });

  it("flags single-token range exposure at 99.5% as warning-only — no action cap", () => {
    const decision = evaluatePolicy({
      s0: "0.1",
      exposure: { aPct: "0.995", bPct: "0.005" },
      vLp: "1000",
    });
    expect(decision.warnings).toEqual(["SINGLE_TOKEN_RANGE_EXPOSURE"]);
    expect(decision.rebalanceBlocked).toBe(false);
  });
});

describe("exposure shares", () => {
  it("reports UNKNOWN on both shares for a zero LP value, never 0", () => {
    expect(exposureShares("10", "10", "0", "100")).toEqual({
      aPct: "UNKNOWN",
      bPct: "UNKNOWN",
    });
  });

  it("splits value across tokens through priceB (B per A)", () => {
    // 25 A at a B-per-A price of 4 is worth 100 B; 75 B is worth 75 B;
    // against vLp 175 the shares are 100/175 and 75/175 at six digits.
    expect(exposureShares("25", "75", "175", "4")).toEqual({
      aPct: "0.571429",
      bPct: "0.428571",
    });
  });
});

describe("policy config (SPEC-BE §6.15/§6.10 defaults)", () => {
  it("parses once and ships the ratified defaults", () => {
    expect(loadPolicy()).toEqual({
      maxActiveLiquidityShareWarn: 0.1,
      maxActiveLiquidityShareBlock: 0.25,
      singleTokenRangeExposure: 0.995,
      residualCapOfPrincipal: 0.5,
      liquidityGrowthEpsilon: 0.05,
      slotLagMax: 2,
      sourceAgeSeconds: 90,
      snapshotMaxAttempts: 3,
      snapshotWindowSeconds: 90,
      materialityDeltaLnP: 0.001,
      materialityLOtherRel: 0.02,
      materialityFeeGrowthRel: 0.01,
      ohlcvLagCapMaxSeconds: 300,
      ohlcvLagSlackSeconds: 60,
      returnedCoverageMin: 0.9,
      swapCoverageMin: 0.5,
      swapCoverageLvrMin: 0.8,
      completeWindowsMin: 4,
      lvrMinUtcDays: 3,
      slippageToleranceBps: 50,
      reduceFractions: [0.25, 0.5, 0.75],
      centerGridStep: 0.005,
      centerGridJ: [-4, -3, -2, -1, 0, 1, 2, 3, 4],
      minDiscoveryActiveShare: 0.001,
    });
    // Typed, parsed once: repeated loads return the cached instance.
    expect(loadPolicy()).toBe(loadPolicy());
  });
});
