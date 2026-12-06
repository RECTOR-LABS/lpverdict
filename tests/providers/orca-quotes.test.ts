import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getBase64Encoder } from "@solana/kit";
import {
  decreaseLiquidityQuote as coreDecrease,
  increaseLiquidityQuote as coreIncrease,
  increaseLiquidityQuoteA as coreIncreaseFromA,
  increaseLiquidityQuoteB as coreIncreaseFromB,
  collectFeesQuote as coreCollectFees,
  type WhirlpoolFacade,
  type PositionFacade,
  type TickFacade,
} from "@orca-so/whirlpools-core";

import {
  closeQuote,
  collectFeesQuote,
  decreaseLiquidityQuote,
  orcaRangeQuoter,
  type QuoteDeps,
} from "@/providers/orca-quotes";
import type { RangeQuoter } from "@/econ/rebalance";
import type { NormalizedSnapshot } from "@/pipeline/snapshot";
import type { PoolState, PositionState } from "@/schema/receipt";

/* ───────────────── the synthesized SDK-comparison blob (Task 41 reads it too) ───────────────── */

const FIXTURE = JSON.parse(
  readFileSync(new URL("../../fixtures/sdk-comparison/position-fixture.json", import.meta.url), "utf8"),
) as {
  meta: { programId: string; decimalsA: number; decimalsB: number };
  addresses: Record<string, string> & { tickArrays: string[] };
  literals: Record<string, unknown>;
  blobs: Record<string, unknown>;
  expectedQuotes: {
    closeQuoteA: string;
    closeQuoteB: string;
    decrease25A: string;
    decrease25B: string;
    collectFeesA: string;
    collectFeesB: string;
    rangeQuote: {
      lowerTick: number;
      upperTick: number;
      inventoryARaw: string;
      inventoryBRaw: string;
      liquidity: string;
      deployedARaw: string;
      deployedBRaw: string;
      residualARaw: string;
      residualBRaw: string;
    };
  };
};

// Kit 5's base64 encoder maps a base64 string to its bytes (the repo-wide
// fixture convention, cf. rpc.ts toAccountData).
const b64Bytes = (value: unknown): Uint8Array => new Uint8Array(getBase64Encoder().encode(value as string));
const big = (value: unknown): bigint => BigInt(value as string);
const num = (value: unknown): number => value as number;

/** The normalized snapshot the fixture's literals and blobs describe. */
function snapshotFromFixture(): NormalizedSnapshot {
  const literals = FIXTURE.literals;
  const mints = {
    a: {
      address: FIXTURE.addresses.mintA,
      decimals: num(FIXTURE.meta.decimalsA),
      freezeAuthority: null,
    },
    b: {
      address: FIXTURE.addresses.mintB,
      decimals: num(FIXTURE.meta.decimalsB),
      freezeAuthority: null,
    },
  };
  const pool: PoolState = {
    address: FIXTURE.addresses.pool,
    dexId: "orca",
    feeRateHundredthsBp: num(literals.feeRateHundredthsBp),
    protocolFeeRateBp: num(literals.protocolFeeRateBp),
    tickSpacing: num(literals.tickSpacing),
    sqrtPriceX64: literals.sqrtPriceX64 as string,
    currentTick: num(literals.currentTick),
    liquidityPool: literals.liquidityPool as string,
    feeTierIndex: num(literals.tickSpacing),
    isFixedFee: true,
    mints,
    lowerTick: num(literals.lowerTick),
    upperTick: num(literals.upperTick),
  };
  const position: PositionState = {
    mint: FIXTURE.addresses.positionMint,
    positionAccount: FIXTURE.addresses.positionAccount,
    owner: FIXTURE.addresses.owner,
    lowerTick: num(literals.lowerTick),
    upperTick: num(literals.upperTick),
    liquidityL: literals.positionLiquidity as string,
    feeOwedA: literals.feeOwedA as string,
    feeOwedB: literals.feeOwedB as string,
    openingTimeUtc: null,
  };
  const ticks = FIXTURE.addresses.tickArrays.map((addr, i) => ({
    address: addr,
    startTickIndex: (literals.tickArrayStarts as number[])[i],
    ticks: Array.from({ length: 88 }, (_, j) => {
      const tickIndex = (literals.tickArrayStarts as number[])[i] + num(literals.tickSpacing) * j;
      const isBound = tickIndex === num(literals.lowerTick) || tickIndex === num(literals.upperTick);
      return {
        tickIndex,
        initialized: isBound,
        liquidityNet: "100000",
        liquidityGross: "200000",
        feeGrowthOutsideA: literals.boundTickFeeGrowthOutsideA as string,
        feeGrowthOutsideB: literals.boundTickFeeGrowthOutsideB as string,
      };
    }),
  }));
  return {
    snapshotId: "test-snapshot-id",
    computedAt: "2026-12-06T00:00:00.000Z",
    chainSlot: 200,
    dataAsOf: "2026-12-06T00:00:00.000Z",
    usdAsOf: "2026-12-06T00:00:00.000Z",
    pool,
    position,
    rewards: [
      {
        mint: FIXTURE.addresses.rewardMint,
        decimals: 6,
        emissionsPerSecondX64: literals.rewardEmissionsPerSecondX64 as string,
        vaultBalanceRaw: literals.rewardVaultBalanceRaw as string,
      },
    ],
    ticks,
    feeGrowth: {
      poolGlobalA: literals.feeGrowthGlobalA as string,
      poolGlobalB: literals.feeGrowthGlobalB as string,
      positionCheckpointA: literals.feeGrowthCheckpointA as string,
      positionCheckpointB: literals.feeGrowthCheckpointB as string,
      rewardLastUpdatedTimestamp: "1733500000",
    },
  } satisfies NormalizedSnapshot;
}

const SNAPSHOT = snapshotFromFixture();
const deps: QuoteDeps = { snapshot: SNAPSHOT };

/** Decoded blob lengths prove the fixture carries real SDK encodings. */
const decoded = {
  whirlpool: b64Bytes(FIXTURE.blobs.whirlpool),
  position: b64Bytes(FIXTURE.blobs.position),
  tickArrays: (FIXTURE.blobs.tickArrays as string[]).map(b64Bytes),
};

/* ───────────────── the independent core-utility reference over the same literals ───────────────── */

const L = FIXTURE.literals;
const SQRT = big(L.sqrtPriceX64);
const LOWER = num(L.lowerTick);
const UPPER = num(L.upperTick);
const LIQUIDITY = big(L.positionLiquidity);

const whirlpoolFacade: WhirlpoolFacade = {
  feeTierIndexSeed: Uint8Array.from((L.feeTierIndexSeed as number[])),
  tickSpacing: num(L.tickSpacing),
  feeRate: num(L.feeRateHundredthsBp),
  protocolFeeRate: num(L.protocolFeeRateBp),
  liquidity: big(L.liquidityPool),
  sqrtPrice: SQRT,
  tickCurrentIndex: num(L.currentTick),
  feeGrowthGlobalA: big(L.feeGrowthGlobalA),
  feeGrowthGlobalB: big(L.feeGrowthGlobalB),
  rewardLastUpdatedTimestamp: BigInt(1733500000),
  rewardInfos: [
    { emissionsPerSecondX64: big(L.rewardEmissionsPerSecondX64), growthGlobalX64: BigInt(5) },
    { emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
    { emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
  ],
};
const positionFacade: PositionFacade = {
  liquidity: LIQUIDITY,
  tickLowerIndex: LOWER,
  tickUpperIndex: UPPER,
  feeGrowthCheckpointA: big(L.feeGrowthCheckpointA),
  feeOwedA: big(L.feeOwedA),
  feeGrowthCheckpointB: big(L.feeGrowthCheckpointB),
  feeOwedB: big(L.feeOwedB),
  rewardInfos: [
    { growthInsideCheckpoint: BigInt(1), amountOwed: BigInt(0) },
    { growthInsideCheckpoint: BigInt(2), amountOwed: BigInt(0) },
    { growthInsideCheckpoint: BigInt(3), amountOwed: BigInt(0) },
  ],
};
const boundTickFacade: TickFacade = {
  initialized: true,
  liquidityNet: BigInt("100000"),
  liquidityGross: BigInt("200000"),
  feeGrowthOutsideA: big(L.boundTickFeeGrowthOutsideA),
  feeGrowthOutsideB: big(L.boundTickFeeGrowthOutsideB),
  rewardGrowthsOutside: [BigInt(0), BigInt(0), BigInt(0)],
};

/* ───────────────── §6.12/§6.3 quote surface ───────────────── */

describe("orca-quotes (fixture mode, synthesized SDK-comparison blob)", () => {
  it("the blob decodes as real SDK encodings and pins the program", () => {
    expect(FIXTURE.meta.programId).toBe("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc");
    // Whirlpool wire layout: 8-byte discriminator + 64 whirlpoolsConfig + u8 bump…
    expect(decoded.whirlpool.length).toBeGreaterThan(400);
    expect(decoded.position.length).toBeGreaterThan(200);
    expect(decoded.tickArrays).toHaveLength((L.tickArrayStarts as number[]).length);
  });

  it("closeQuote returns the principal-only amounts (§6.12 step 1)", () => {
    const quote = closeQuote(deps, SNAPSHOT);
    expect(quote.quoteA).toBe(BigInt(FIXTURE.expectedQuotes.closeQuoteA));
    expect(quote.quoteB).toBe(BigInt(FIXTURE.expectedQuotes.closeQuoteB));
    // Independent reference: the same core utility over the same literals.
    const reference = coreDecrease(LIQUIDITY, 0, SQRT, LOWER, UPPER);
    expect(quote.quoteA).toBe(reference.tokenEstA);
    expect(quote.quoteB).toBe(reference.tokenEstB);
  });

  it("decreaseLiquidityQuote(0.25) withdraws ~25% of liquidity with the SDK's rounding", () => {
    const quote = decreaseLiquidityQuote(deps, SNAPSHOT, 0.25);
    const reference = coreDecrease(LIQUIDITY / BigInt(4), 0, SQRT, LOWER, UPPER);
    expect(quote.withdrawnA).toBe(reference.tokenEstA);
    expect(quote.withdrawnB).toBe(reference.tokenEstB);
    expect(quote.withdrawnA).toBe(BigInt(FIXTURE.expectedQuotes.decrease25A));
    expect(quote.withdrawnB).toBe(BigInt(FIXTURE.expectedQuotes.decrease25B));
    // ~25% of the close quote, rounded by the SDK's token math.
    expect(quote.withdrawnA * BigInt(4)).toBeLessThanOrEqual(BigInt(FIXTURE.expectedQuotes.closeQuoteA));
    expect(quote.withdrawnA * BigInt(4)).toBeGreaterThan(BigInt(FIXTURE.expectedQuotes.closeQuoteA) * BigInt(99) / BigInt(100));
    // Partial decreases reclaim no rent.
    expect(quote.rentRefundLamports).toBe(BigInt(0));
  });

  it("EXIT's full decrease reclaims the position account's rent-exempt minimum", () => {
    const quote = decreaseLiquidityQuote(deps, SNAPSHOT, 1);
    expect(quote.withdrawnA).toBe(BigInt(FIXTURE.expectedQuotes.closeQuoteA));
    expect(quote.withdrawnB).toBe(BigInt(FIXTURE.expectedQuotes.closeQuoteB));
    expect(quote.rentRefundLamports).toBeGreaterThan(BigInt(0));
  });

  it("collectFeesQuote returns the SDK-refreshed current fees exactly", () => {
    const quote = collectFeesQuote(deps, SNAPSHOT);
    const reference = coreCollectFees(whirlpoolFacade, positionFacade, boundTickFacade, boundTickFacade);
    expect(quote.feeOwedA).toBe(reference.feeOwedA);
    expect(quote.feeOwedB).toBe(reference.feeOwedB);
    expect(quote.feeOwedA).toBe(BigInt(FIXTURE.expectedQuotes.collectFeesA));
    expect(quote.feeOwedB).toBe(BigInt(FIXTURE.expectedQuotes.collectFeesB));
  });

  it("orcaRangeQuoter satisfies the RangeQuoter interface and deploys the inventory principal-only", () => {
    // Structural typing: the production quoter IS a RangeQuoter.
    const quoter: RangeQuoter = orcaRangeQuoter(deps);
    const range = FIXTURE.expectedQuotes.rangeQuote;
    const quote = quoter(range.lowerTick, range.upperTick, BigInt(range.inventoryARaw), BigInt(range.inventoryBRaw));
    expect(quote.liquidity).toBe(BigInt(range.liquidity));
    expect(quote.deployedARaw).toBe(BigInt(range.deployedARaw));
    expect(quote.deployedBRaw).toBe(BigInt(range.deployedBRaw));
    expect(quote.residualARaw).toBe(BigInt(range.residualARaw));
    expect(quote.residualBRaw).toBe(BigInt(range.residualBRaw));
    // Independent reference: the core utilities over the same range/inventory.
    const fromA = coreIncreaseFromA(BigInt(range.inventoryARaw), 0, SQRT, range.lowerTick, range.upperTick);
    const fromB = coreIncreaseFromB(BigInt(range.inventoryBRaw), 0, SQRT, range.lowerTick, range.upperTick);
    const liquidity = fromA.liquidityDelta <= fromB.liquidityDelta ? fromA.liquidityDelta : fromB.liquidityDelta;
    const reference = coreIncrease(liquidity, 0, SQRT, range.lowerTick, range.upperTick);
    expect(quote.deployedARaw).toBe(reference.tokenEstA);
    expect(quote.deployedBRaw).toBe(reference.tokenEstB);
    // Principal conservation: deployed + residual equals the inventory, and
    // nothing leaves the inventory (fees are a separate quote).
    expect(quote.deployedARaw + quote.residualARaw).toBe(BigInt(range.inventoryARaw));
    expect(quote.deployedBRaw + quote.residualBRaw).toBe(BigInt(range.inventoryBRaw));
  });

  it("quotes match @orca-so/whirlpools-core utilities within one raw base-unit", () => {
    const closeRef = coreDecrease(LIQUIDITY, 0, SQRT, LOWER, UPPER);
    const quote = closeQuote(deps, SNAPSHOT);
    const withinOne = (adapter: bigint, reference: bigint): number =>
      Number(adapter > reference ? adapter - reference : reference - adapter);
    expect(withinOne(quote.quoteA, closeRef.tokenEstA)).toBeLessThanOrEqual(1);
    expect(withinOne(quote.quoteB, closeRef.tokenEstB)).toBeLessThanOrEqual(1);
  });

  it("a bound tick missing from the snapshot's join is a loud defect, never zero liquidity", () => {
    const broken = {
      ...SNAPSHOT,
      ticks: SNAPSHOT.ticks.map((array) => ({
        ...array,
        ticks: array.ticks.map((tick) => ({ ...tick, tickIndex: tick.tickIndex + 1 })),
      })),
    };
    expect(() => collectFeesQuote({ snapshot: broken }, broken)).toThrow(/bound tick/);
  });
});
