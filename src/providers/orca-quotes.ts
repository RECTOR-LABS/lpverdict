/**
 * The single Orca SDK-quote surface (SPEC-BE §6.3, §6.12; Task 37).
 *
 * Every quote is protocol math over the `@orca-so/whirlpools-core` utilities
 * — the same functions `@orca-so/whirlpools` instruction builders call —
 * evaluated against the joined §5 snapshot. No instruction is ever built
 * from untrusted bytes here, nothing is simulated or sent (§11), and no
 * chain read happens: replay must re-derive the receipt from the stored
 * normalized snapshot, so the quotes are pure functions of it. `QuoteDeps`
 * carries exactly the snapshot its quotes derive from; the pipeline's
 * `Deps` satisfies it structurally.
 *
 * Units: all returned amounts are raw base units (bigints), straight from
 * the SDK quotes; human/Dec conversions are the consumers' (arms builder,
 * engine) job, so the quote surface stays byte-comparable with the SDK.
 */

import { getMinimumBalanceForRentExemption } from "@solana/kit";
import {
  collectFeesQuote as coreCollectFees,
  decreaseLiquidityQuote as coreDecrease,
  increaseLiquidityQuote as coreIncrease,
  increaseLiquidityQuoteA,
  increaseLiquidityQuoteB,
  type PositionFacade,
  type TickFacade,
  type WhirlpoolFacade,
} from "@orca-so/whirlpools-core";
import { getPositionSize } from "@orca-so/whirlpools-client";

import type { RangeQuote, RangeQuoter } from "@/econ/rebalance";
import type { NormalizedSnapshot } from "@/pipeline/snapshot";

/** Quote-context deps: the joined §5 snapshot every quote derives from. */
export interface QuoteDeps {
  readonly snapshot: NormalizedSnapshot;
}

/** §6.12 step 1: the principal-only close quote (`quoteA`/`quoteB` raw). */
export interface CloseQuote {
  quoteA: bigint;
  quoteB: bigint;
}

/** REDUCE/EXIT withdrawal quote: principal-only amounts plus close rent. */
export interface DecreaseQuote {
  withdrawnA: bigint;
  withdrawnB: bigint;
  rentRefundLamports: bigint;
}

/** §6.3: the SDK-refreshed current fees owed on the position (raw). */
export interface CollectFees {
  feeOwedA: bigint;
  feeOwedB: bigint;
}

/**
 * Rent-exempt lamports for one Whirlpool position account — the kit rent
 * formula, a pure local computation (no RPC). A full decrease closes the
 * position account and reclaims exactly this rent; partial decreases
 * reclaim nothing.
 */
const FULL_CLOSE_RENT_LAMPORTS: bigint = getMinimumBalanceForRentExemption(
  BigInt(getPositionSize()),
);

/**
 * The `deps` seam is uniform across the adapter; `closeQuote` derives from
 * `position` alone (it is the same snapshot `deps` carries — the adapter
 * keeps the parameter so every quote shares one call shape).
 */
export function closeQuote(deps: QuoteDeps, position: NormalizedSnapshot): CloseQuote {
  void deps;
  const liquidity = BigInt(position.position.liquidityL);
  const facade = facadeInputs(position);
  const quote = coreDecrease(liquidity, 0, facade.sqrtPrice, facade.lowerTick, facade.upperTick);
  return { quoteA: quote.tokenEstA, quoteB: quote.tokenEstB };
}

/**
 * Withdrawal quote for a fraction of the position's liquidity (REDUCE
 * `r ∈ {0.25, 0.5, 0.75}`; EXIT = 1). The fraction rounds DOWN to a whole
 * raw-liquidity granule before the SDK quote — the SDK's token rounding
 * then applies to the withdrawal amounts. `rentRefundLamports` is the
 * reclaimed position rent only at fraction 1 (the account closes); a
 * partial decrease refunds nothing.
 */
export function decreaseLiquidityQuote(
  deps: QuoteDeps,
  position: NormalizedSnapshot,
  fraction: number,
): DecreaseQuote {
  void deps;
  if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) {
    throw new RangeError(`fraction must be in (0, 1], got ${fraction}`);
  }
  const liquidity = BigInt(position.position.liquidityL);
  const hundredths = BigInt(Math.round(fraction * 100));
  const liquidityDelta = (liquidity * hundredths) / BigInt(100);
  if (liquidityDelta <= BigInt(0)) {
    throw new RangeError(`fraction ${fraction} of liquidity ${liquidity} rounds to zero`);
  }
  const facade = facadeInputs(position);
  const quote = coreDecrease(liquidityDelta, 0, facade.sqrtPrice, facade.lowerTick, facade.upperTick);
  return {
    withdrawnA: quote.tokenEstA,
    withdrawnB: quote.tokenEstB,
    rentRefundLamports: fraction === 1 ? FULL_CLOSE_RENT_LAMPORTS : BigInt(0),
  };
}

/**
 * §6.3 SDK-refreshed current fees: the `collectFeesQuote` the SDK's
 * harvest path computes, rebuilt from the snapshot's chain facts (pool
 * globals, position checkpoints, bound-tick outside counters). The
 * snapshot's stored `feeOwedA/B` are the chain-stored owed values; this
 * recomputation is the current-fee display the engine books (§6.2
 * `F_current = F_owed(P0)` uses the refreshed pair).
 */
export function collectFeesQuote(deps: QuoteDeps, position: NormalizedSnapshot): CollectFees {
  void deps;
  const { whirlpool, pos, lowerTick, upperTick } = facades(position);
  const quote = coreCollectFees(whirlpool, pos, lowerTick, upperTick);
  return { feeOwedA: quote.feeOwedA, feeOwedB: quote.feeOwedB };
}

/**
 * The production `RangeQuoter` (Task 18's seam): quotes a candidate
 * position on `[lowerTick, upperTick]` funded by exactly the close-quote
 * inventory. Deployment liquidity is the smaller of what each side of the
 * inventory can fund (`increaseLiquidityQuoteA`/`B` at zero slippage), the
 * deployed amounts are the SDK quote for that liquidity, and the residual
 * is the untouched remainder — principal-only, never a proportional
 * approximation. Rent is the position-account exempt minimum (pure kit
 * formula).
 */
export function orcaRangeQuoter(deps: QuoteDeps): RangeQuoter {
  const sqrtPrice = BigInt(deps.snapshot.pool.sqrtPriceX64);
  return (lowerTick: number, upperTick: number, inventoryARaw: bigint, inventoryBRaw: bigint): RangeQuote => {
    const quoteFromA = increaseLiquidityQuoteA(inventoryARaw, 0, sqrtPrice, lowerTick, upperTick);
    const quoteFromB = increaseLiquidityQuoteB(inventoryBRaw, 0, sqrtPrice, lowerTick, upperTick);
    const liquidityDelta =
      quoteFromA.liquidityDelta <= quoteFromB.liquidityDelta
        ? quoteFromA.liquidityDelta
        : quoteFromB.liquidityDelta;
    if (liquidityDelta <= BigInt(0)) {
      // A one-sided inventory cannot fund a two-sided range without a swap;
      // the search reads this as zero post-quote liquidity (infeasible).
      return {
        liquidity: BigInt(0),
        deployedARaw: BigInt(0),
        deployedBRaw: BigInt(0),
        residualARaw: inventoryARaw,
        residualBRaw: inventoryBRaw,
        rentLamports: FULL_CLOSE_RENT_LAMPORTS,
      };
    }
    const quote = coreIncrease(liquidityDelta, 0, sqrtPrice, lowerTick, upperTick);
    const deployedARaw = quote.tokenEstA;
    const deployedBRaw = quote.tokenEstB;
    if (deployedARaw > inventoryARaw || deployedBRaw > inventoryBRaw) {
      throw new RangeError(
        `range quote deploys more than the inventory: A ${deployedARaw}/${inventoryARaw}, B ${deployedBRaw}/${inventoryBRaw}`,
      );
    }
    return {
      liquidity: quote.liquidityDelta,
      deployedARaw,
      deployedBRaw,
      residualARaw: inventoryARaw - deployedARaw,
      residualBRaw: inventoryBRaw - deployedBRaw,
      rentLamports: FULL_CLOSE_RENT_LAMPORTS,
    };
  };
}

/* ───────────────────────── facade plumbing ───────────────────────── */

interface FacadeInputs {
  sqrtPrice: bigint;
  lowerTick: number;
  upperTick: number;
}

function facadeInputs(position: NormalizedSnapshot): FacadeInputs {
  return {
    sqrtPrice: BigInt(position.pool.sqrtPriceX64),
    lowerTick: position.position.lowerTick,
    upperTick: position.position.upperTick,
  };
}

/**
 * SDK facades rebuilt from the normalized snapshot. `feeTierIndexSeed` is
 * reconstructed from the pool's fixed-fee invariant — every pool past the
 * import screens carries `feeTierIndex === tickSpacing` (§10.2), and the
 * wire seed is that u16 little-endian — exactly the reconstruction the
 * snapshot decoder's `u16OfSeed` inverts. Fixed-fee is a schema invariant
 * (`isFixedFee: z.literal(true)`), so the round-trip is exact.
 */
function facades(position: NormalizedSnapshot): {
  whirlpool: WhirlpoolFacade;
  pos: PositionFacade;
  lowerTick: TickFacade;
  upperTick: TickFacade;
} {
  const tickSpacing = position.pool.tickSpacing;
  const seed = Uint8Array.from([tickSpacing & 0xff, (tickSpacing >> 8) & 0xff]);
  const whirlpool: WhirlpoolFacade = {
    feeTierIndexSeed: seed,
    tickSpacing,
    feeRate: position.pool.feeRateHundredthsBp,
    protocolFeeRate: position.pool.protocolFeeRateBp,
    liquidity: BigInt(position.pool.liquidityPool),
    sqrtPrice: BigInt(position.pool.sqrtPriceX64),
    tickCurrentIndex: position.pool.currentTick,
    feeGrowthGlobalA: BigInt(position.feeGrowth.poolGlobalA),
    feeGrowthGlobalB: BigInt(position.feeGrowth.poolGlobalB),
    rewardLastUpdatedTimestamp: BigInt(position.feeGrowth.rewardLastUpdatedTimestamp),
    // The Whirlpools layout carries a fixed 3-slot reward array and the core
    // quote validates the slot count; the fee quote reads no reward state,
    // so zero slots satisfy the facade without pretending reward knowledge.
    rewardInfos: [
      { emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
      { emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
      { emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
    ],
  };
  const pos: PositionFacade = {
    liquidity: BigInt(position.position.liquidityL),
    tickLowerIndex: position.position.lowerTick,
    tickUpperIndex: position.position.upperTick,
    feeGrowthCheckpointA: BigInt(position.feeGrowth.positionCheckpointA),
    feeOwedA: BigInt(position.position.feeOwedA),
    feeGrowthCheckpointB: BigInt(position.feeGrowth.positionCheckpointB),
    feeOwedB: BigInt(position.position.feeOwedB),
    // The fee quote reads no reward state, but the facade validates the
    // Whirlpools 3-slot layout — zero slots satisfy it honestly.
    rewardInfos: [
      { growthInsideCheckpoint: BigInt(0), amountOwed: BigInt(0) },
      { growthInsideCheckpoint: BigInt(0), amountOwed: BigInt(0) },
      { growthInsideCheckpoint: BigInt(0), amountOwed: BigInt(0) },
    ],
  };
  return {
    whirlpool,
    pos,
    lowerTick: boundTick(position, position.position.lowerTick),
    upperTick: boundTick(position, position.position.upperTick),
  };
}

/**
 * The bound tick's outside counters from the joined tick arrays. A missing
 * bound tick is a snapshot-join defect (§5 joins the bounds' arrays) and
 * throws — it never reads as zero liquidity.
 */
function boundTick(position: NormalizedSnapshot, tickIndex: number): TickFacade {
  for (const array of position.ticks) {
    const tick = array.ticks.find((candidate) => candidate.tickIndex === tickIndex);
    if (tick !== undefined) {
      return {
        initialized: tick.initialized,
        liquidityNet: BigInt(tick.liquidityNet),
        liquidityGross: BigInt(tick.liquidityGross),
        feeGrowthOutsideA: BigInt(tick.feeGrowthOutsideA),
        feeGrowthOutsideB: BigInt(tick.feeGrowthOutsideB),
        rewardGrowthsOutside: [BigInt(0), BigInt(0), BigInt(0)],
      };
    }
  }
  throw new Error(
    `bound tick ${tickIndex} of position ${position.position.mint} is not in the snapshot's tick arrays`,
  );
}
