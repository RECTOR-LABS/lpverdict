import { describe, expect, it } from "vitest";
import {
  DecSchema,
  InspectRejectedSchema,
  VerdictReceiptSchema,
  parseInspectReceipt,
  parseInspectRejected,
  parseVerdictReceipt,
  parseVerdictResponse,
  parseTypedFailure,
} from "@/schema/receipt";
import type { VerdictReceipt } from "@/schema/receipt";

// Minimal but complete: every nested shape of the frozen receipt contract is
// exercised once — mints, discovery, manifest, economics, one scenario cell,
// all four arms, series and coverage bookkeeping.
const validReceipt = {
  snapshotId: "snap-0001",
  computedAt: "2026-12-04T00:01:12Z",
  chainSlot: 351234567,
  dataAsOf: "2026-12-04T00:00:42Z",
  usdAsOf: "2026-12-04T00:00:40Z",
  freshUntilUtc: "2026-12-04T00:02:12Z",
  modelVersion: "lpverdict-orca-clmm-v1",
  inputs: {
    position: {
      mint: "3u8vFkYtTqBmgfinEtoS9motWV2eyfkTBc9WQhP18xWu",
      positionAccount: "F8bGfMzdDEug4SbXcDoNy4DaUvHmYkRQKb62BfPQcR5L",
      owner: "9WzDXwBbmkg8ZTbNMqUxvQ3yrhFn9PdKZ6KCuybLn2aG",
      lowerTick: -887220,
      upperTick: 887220,
      liquidityL: "1284921098947302846",
      feeOwedA: "120000",
      feeOwedB: "3450000",
      openingTimeUtc: 1762000000,
    },
    pool: {
      address: "CebN5WGQ4jvEPvsVU4EoHEpgzq1VV7AbicfhtW4xC9iM",
      dexId: "orca",
      feeRateHundredthsBp: 400,
      protocolFeeRateBp: 1300,
      tickSpacing: 64,
      sqrtPriceX64: "7348698049889295482812407",
      currentTick: -27315,
      liquidityPool: "98765432109876543210",
      feeTierIndex: 0,
      isFixedFee: true,
      mints: {
        a: {
          address: "So11111111111111111111111111111111111111112",
          decimals: 9,
          freezeAuthority: null,
        },
        b: {
          address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          decimals: 6,
          symbol: "USDC",
          freezeAuthority: "2wmVCSfZnkfieGVBjRyv2Tsd6jHVq4dvRegTZZK8CzzS",
        },
      },
      lowerTick: -27316,
      upperTick: 27316,
    },
    discovery: {
      ranked: [
        {
          poolAddress: "CebN5WGQ4jvEPvsVU4EoHEpgzq1VV7AbicfhtW4xC9iM",
          volume7dB: "125000.50",
        },
        {
          poolAddress: "G6nzJcPtyDcDdMNUeWAKZkdYGrRdrnB92pTr6vZKaSa7",
          volume7dB: "98000.00",
          rejectedReason: "ADAPTIVE_FEE_POOL",
        },
      ],
      rejections: [
        {
          poolAddress: "8Bg1mfEye8bbtL4madmYcSpjUzRSWS6ypNU8sg7nwRht",
          reason: "adaptive fee tier unsupported",
        },
      ],
      selected: {
        poolAddress: "CebN5WGQ4jvEPvsVU4EoHEpgzq1VV7AbicfhtW4xC9iM",
        positionMint: "3u8vFkYtTqBmgfinEtoS9motWV2eyfkTBc9WQhP18xWu",
        activeShare: "0.0314",
      },
      walletMode: "third_party_owner_as_fee_payer",
    },
    overrides: { volumeQ: "0.50" },
  },
  manifest: {
    endpoints: [
      {
        endpoint: "/onchains/history/dex.solana.whirlpool.pools/volume7d",
        params: { base: "SOL", quote: "USDC" },
        fetchedAtUtc: "2026-12-04T00:00:01Z",
      },
      {
        endpoint: "/onchains/history/dex.solana.whirlpool.pools/ohlcv/minute",
        params: { base: "SOL", quote: "USDC", paginate: "true" },
        fetchedAtUtc: "2026-12-04T00:00:02Z",
        cursor: "eyJwYWdlIjozfQ",
      },
    ],
    rpcReads: [
      {
        method: "getAccountInfo",
        contextSlot: 351234500,
        fetchedAtUtc: "2026-12-04T00:00:00Z",
      },
      {
        method: "simulateTransaction",
        contextSlot: 351234560,
        fetchedAtUtc: "2026-12-04T00:00:05Z",
      },
    ],
    quota: { startRemaining: "398", endRemaining: "371" },
    attribution: { coingecko: true },
  },
  current: {
    amountA: "1.512345678",
    amountB: "4125.25",
    priceP0: "2726.35",
    lowerBound: "2500.00",
    upperBound: "2975.00",
    inRange: true,
    feesOwedCurrent: "12.05",
    principalValueB: "8250.50",
    totalValueB: "8262.55",
    activeShare: "3.14",
    exposureAPct: "50.0",
    exposureBPct: "UNKNOWN",
    inventory: { closeQuoteA: "1.512345678", closeQuoteB: "4125.25" },
    declaredTopUp: { a: "0.25", b: "250.00" },
    warnings: ["ACTIVE_SHARE_WARNING"],
    rewardStates: [
      {
        mint: "mSoLzYCxHdYwdz3NoshhGj9KcxSTJgc3KeGrbB4DoXo",
        emissionsPerSecond: "0.0000135",
        vaultBalanceRaw: "881234567",
        priceUsd: "2.41",
        state: "modeled",
      },
      {
        mint: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
        emissionsPerSecond: "0",
        vaultBalanceRaw: "0",
        priceUsd: null,
        state: "excluded",
        reason: "no emissions during horizon",
      },
    ],
  },
  baselines: {
    hodlValue: "8375.00",
    passiveValue: "8251.20",
    ilPct: "0.12",
    depositHodlAllowed: true,
  },
  lvr: { state: "enabled", rateBPerSecond: "0.42" },
  cells: [
    {
      price: "2500.00",
      horizonDays: 7,
      volumeQ: "0.50",
      tirLevel: "mid",
      coverage: "0.96",
      costLevel: "base",
      anomalyLevel: "observed",
      endpointEligible: { WAIT: true, REBALANCE: true, REDUCE: true, EXIT: true },
      feeIncome: { WAIT: "18.40", REBALANCE: "17.90", REDUCE: "16.10", EXIT: "14.75" },
      rewardIncome: { WAIT: "2.10", REBALANCE: "2.05", REDUCE: "1.20", EXIT: "0.00" },
      rewardExcluded: "0.30",
      netValue: { WAIT: "8262.55", REBALANCE: "8265.10", REDUCE: "8261.80", EXIT: "8258.40" },
      delta: { REBALANCE: "2.55", REDUCE: "-0.75", EXIT: "-4.15" },
      core: true,
      seriesCounts: { inside: 6720, outside: 240, straddling: 0, missing: 24 },
    },
  ],
  arms: {
    WAIT: {
      action: "WAIT",
      bounds: { lower: "2500.00", upper: "2975.00" },
      liquidity: "1284921098947302846",
      activeShareAfter: "3.14",
      tir: { min: "8260.10", mid: "8262.55", max: "8265.90" },
      costsByLevel: {
        low: { total: "0.00", allowanceRange: null, downtime: "0.00" },
        base: { total: "0.00", allowanceRange: null, downtime: "0.00" },
        high: { total: "0.00", allowanceRange: null, downtime: "0.00" },
      },
      reasons: [],
      warnings: [],
    },
    REBALANCE: {
      action: "REBALANCE",
      bounds: { lower: "2500.00", upper: "2975.00" },
      liquidity: "1286555400412079894",
      activeShareAfter: "3.12",
      tir: { min: "8262.20", mid: "8265.10", max: "8268.40" },
      costsByLevel: {
        low: { total: "41.31", allowanceRange: ["20.66", "41.31"], downtime: "2.10" },
        base: { total: "41.31", allowanceRange: ["20.66", "41.31"], downtime: "2.10" },
        high: { total: "55.00", allowanceRange: ["27.50", "55.00"], downtime: "2.10" },
      },
      withdrawn: { a: "0.000000000", b: "0.00" },
      residual: { a: "0.000000000", b: "0.00" },
      candidate: { j: 0, lowerTick: -27316, upperTick: 27316 },
      reasons: [],
      warnings: [],
    },
    REDUCE: {
      action: "REDUCE",
      bounds: { lower: "2500.00", upper: "2975.00" },
      liquidity: "963690824210547134",
      activeShareAfter: "2.36",
      tir: { min: "8259.90", mid: "8261.80", max: "8263.70" },
      costsByLevel: {
        low: { total: "0.00", allowanceRange: null, downtime: "1.05" },
        base: { total: "0.00", allowanceRange: null, downtime: "1.05" },
        high: { total: "0.00", allowanceRange: null, downtime: "1.05" },
      },
      residual: { a: "0.378086419", b: "1031.31" },
      reasons: [],
      warnings: ["SINGLE_TOKEN_RANGE_EXPOSURE"],
    },
    EXIT: {
      action: "EXIT",
      bounds: { lower: "2500.00", upper: "2975.00" },
      liquidity: "0",
      activeShareAfter: "0",
      tir: { min: "8256.20", mid: "8258.40", max: "8260.60" },
      costsByLevel: {
        low: { total: "0.00", allowanceRange: null, downtime: "2.40" },
        base: { total: "0.00", allowanceRange: null, downtime: "2.40" },
        high: { total: "0.00", allowanceRange: null, downtime: "2.40" },
      },
      withdrawn: { a: "1.512345678", b: "4125.25" },
      reasons: [],
      warnings: [],
    },
  },
  perArmReasons: { REBALANCE: ["REBALANCE_INFEASIBLE_RESIDUAL"] },
  warnings: ["ACTIVE_SHARE_WARNING"],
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
  priceSeries: [
    { tsUtc: 1762200000, close: "2726.35", status: "inside" },
    { tsUtc: 1762200060, close: null, status: "missing" },
    { tsUtc: 1762200120, close: "2400.00", status: "outside" },
  ],
  seriesCounts: { inside: 6720, outside: 240, straddling: 0, missing: 24 },
  coverageDays: [
    { dayUtc: "2026-12-03", returnedCoverage: "0.97", swapCoverage: "0.91", lagSeconds: 42 },
    { dayUtc: "2026-12-04", returnedCoverage: "0.95", swapCoverage: "0.88", lagSeconds: 57 },
  ],
  anomaly: {
    fraction: "0.0021",
    tradesValidated: 2400,
    notionalMismatchPct: "0.04",
    supported: true,
    reasons: [],
  },
  tokenRisk: {
    address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    holderContext: "6.1M holders, top-10 share 12.3%",
  },
  horizonDays: 7,
  horizonDisclosure: "seven UTC days ending 2026-12-04T00:00:00Z",
  evaluationHash: "5d41402abc4b2a76b9719d911017c592a1b2c3d4e5f60718293a4b5c6d7e8f90",
  verdictHash: "7f9c24a4d021a3e83f914c2b0b1e6d5c8a7f3e2b1d0c9a8b7c6d5e4f3a2b1c0d",
} satisfies VerdictReceipt;

describe("receipt schema contract", () => {
  it("parses a minimal valid receipt exercising the nested shapes", () => {
    const parsed = parseVerdictReceipt(validReceipt);
    expect(parsed.selectedAction).toBe("REBALANCE");
    expect(parsed.inputs.pool.mints.b.symbol).toBe("USDC");
    expect(parsed.arms.REBALANCE.candidate?.j).toBe(0);
    expect(parsed.cells[0]?.delta.EXIT).toBe("-4.15");
    expect(parsed.lvr.rateBPerSecond).toBe("0.42");
  });

  it("rejects a lowercase outcome", () => {
    expect(VerdictReceiptSchema.safeParse({ ...validReceipt, outcome: "wait" }).success).toBe(false);
  });

  it("rejects a cell whose volumeQ is outside the frozen quantile set", () => {
    const bad = {
      ...validReceipt,
      cells: [{ ...validReceipt.cells[0], volumeQ: "0.60" }],
    };
    expect(VerdictReceiptSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects horizonDays 0", () => {
    expect(VerdictReceiptSchema.safeParse({ ...validReceipt, horizonDays: 0 }).success).toBe(false);
  });

  it("pins DecSchema to plain decimal strings", () => {
    expect(DecSchema.safeParse("1e5").success).toBe(false);
    expect(DecSchema.safeParse("-1234.5").success).toBe(true);
  });

  it("pins the frozen modelVersion literal", () => {
    expect(VerdictReceiptSchema.shape.modelVersion.value).toBe("lpverdict-orca-clmm-v1");
  });

  it("strips unknown trail fields from discovery.rejections so hash inputs equal persisted bytes", () => {
    // Regression: a rich trail field (dead-read mints) present at mint time
    // but stripped at persist made replay re-derive different hashes than
    // the minted receipt — the integrity failure the frozen shape exists to
    // prevent. The schema must strip at parse, and the minting seam must
    // freeze before hashing.
    const rich = {
      ...validReceipt,
      inputs: {
        ...validReceipt.inputs,
        discovery: {
          ...validReceipt.inputs.discovery,
          rejections: [
            ...validReceipt.inputs.discovery.rejections,
            {
              poolAddress: "8Bg1mfEye8bbtL4madmYcSpjUzRSWS6ypNU8sg7nwRht",
              reason: "position_reads_failed",
              failedPositionMints: ["DeAdMiNt11111111111111111111111111111111111"],
            },
          ],
        },
      },
    };
    const parsed = parseVerdictReceipt(rich);
    const last = parsed.inputs.discovery.rejections.at(-1);
    expect(last).toEqual({
      poolAddress: "8Bg1mfEye8bbtL4madmYcSpjUzRSWS6ypNU8sg7nwRht",
      reason: "position_reads_failed",
    });
    expect("failedPositionMints" in (last ?? {})).toBe(false);
  });

  it("discriminates all three response classes", () => {
    const receipt = parseVerdictResponse({ class: "receipt", receipt: validReceipt });
    expect(receipt.class).toBe("receipt");

    const rejection = parseVerdictResponse({ class: "rejection", reason: "ADAPTIVE_FEE_POOL" });
    if (rejection.class !== "rejection") throw new Error("rejection class not discriminated");
    expect(rejection.reason).toBe("ADAPTIVE_FEE_POOL");

    const failure = parseVerdictResponse({
      class: "typed_failure",
      failure: { code: "STALE_SOURCE", measured: "142s", threshold: "90s", next: "refresh sources and rerun" },
    });
    if (failure.class !== "typed_failure") throw new Error("typed_failure class not discriminated");
    expect(failure.failure.code).toBe("STALE_SOURCE");
    expect(parseTypedFailure(failure.failure).code).toBe("STALE_SOURCE");
  });

  it("accepts the inspect-rejected envelope and inspect receipt", () => {
    const rejected = { code: "INSPECT_ALREADY_RUN", snapshotId: "s1" };
    expect(InspectRejectedSchema.safeParse(rejected).success).toBe(true);
    expect(parseInspectRejected(rejected).code).toBe("INSPECT_ALREADY_RUN");
    expect(
      parseInspectReceipt({
        snapshotId: "snap-0001",
        action: "REBALANCE",
        slot: 351234599,
        logs: ["Program whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc invoke [1]"],
        unitsConsumed: 48110,
        feeLamports: "5000",
        tokenDeltas: [{ mint: "So11111111111111111111111111111111111111112", deltaRaw: "-250000" }],
        inspectReceiptHash: "c3a2b1d0c9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2",
      }).unitsConsumed,
    ).toBe(48110);
  });
});
