import type {
  Action,
  ArmEconomics,
  VerdictReceipt,
} from "@/schema/receipt";

/**
 * A minimal but schema-complete receipt for UI tests (mirrors the builder
 * used by the econ hash tests — hand-authored synthetic values, never
 * provider recordings). The run view parses every stubbed response with
 * `parseVerdictResponse`, so a schema drift here fails loudly in tests.
 */

function makeArm(action: Action): ArmEconomics {
  return {
    action,
    bounds: { lower: "25", upper: "400" },
    liquidity: "1000",
    activeShareAfter: "0.01",
    tir: { min: "0", mid: "0", max: "0" },
    costsByLevel: {
      low: { total: "1", allowanceRange: null, downtime: "0" },
      base: { total: "10", allowanceRange: ["0", "20"], downtime: "0" },
      high: { total: "30", allowanceRange: null, downtime: "0" },
    },
    reasons: [],
    warnings: [],
  };
}

export function makeReceipt(overrides: Partial<VerdictReceipt> = {}): VerdictReceipt {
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
      endpoints: [
        {
          endpoint: "/api/v3/ohlcv/historical",
          params: { vs_currency: "usd" },
          fetchedAtUtc: "2026-12-05T00:00:00.000Z",
        },
      ],
      rpcReads: [
        { method: "getAccountInfo", contextSlot: 12345, fetchedAtUtc: "2026-12-05T00:00:00.000Z" },
      ],
      quota: { startRemaining: "3980", endRemaining: "3940" },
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
    cells: [],
    arms: { WAIT: makeArm("WAIT"), REBALANCE: makeArm("REBALANCE"), REDUCE: makeArm("REDUCE"), EXIT: makeArm("EXIT") },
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
    seriesCounts: { inside: 1, outside: 0, straddling: 0, missing: 0 },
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
