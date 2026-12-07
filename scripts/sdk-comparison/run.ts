/**
 * §10.2 Independent Orca SDK comparison harness (Task 41, submission
 * requirement). The harness derives every §10.2 comparison row twice —
 * once through the repo's own math (the kernel `positionAmounts`, the
 * units conversions, the Task 37 `orca-quotes` adapter) and once through
 * the pinned Orca SDK utilities directly (`@orca-so/whirlpools-core`
 * quotes and conversions, `@orca-so/whirlpools-client` IDL codecs and PDA
 * derivations, kit's rent formula) — and reports each row against its
 * §10.2 tolerance:
 *
 *   1. position token amounts at the current price, both bounds and both
 *      out-of-range states vs the SDK liquidity/token-amount utilities —
 *      within one raw base unit;
 *   2. tick/√price conversions (raw-ratio tick ↔ x64 sqrt, human prices)
 *      vs `@orca-so/whirlpools-core` — documented ±1-tick / x64-unit /
 *      1e-12-relative bounds per row;
 *   3. current fee checkpoints/quotes vs the SDK fee quote — exact at the
 *      protocol boundary (`collectFeesQuote` is the function
 *      `harvestPosition` calls; no pool-volume approximation);
 *   4. close/decrease/exit/rebalance token deltas + fee quotes vs the SDK
 *      utilities, the frozen authoring quotes (fixture mode), and the
 *      inspection receipt's canonical simulation logs (`--inspect-receipt`
 *      extends row 4 with §10.2's "and inspection simulation logs"
 *      witness);
 *   5. whirlpools program ID + deployment verified against the pinned
 *      SDK/IDL (Task 3's boot assertion re-run, the SDK's default
 *      deployment, and the fixture's IDL decode);
 *   6. no instruction surface built from untrusted bytes: every protocol
 *      account the harness feeds is an SDK-derived PDA and the adapter's
 *      quote surface returns scalar quotes only;
 *   7. adaptive detection cross-checked against `fee_tier_index !=
 *      tick_spacing` (§2 classification, both directions).
 *
 * Modes: default runs on the synthesized Task 37 fixture
 * (`fixtures/sdk-comparison/position-fixture.json`) — offline, CI-checkable.
 * `--inspect-receipt <path>` loads an inspection receipt (Task 38's
 * InspectReceipt JSON) and adds the §10.2 row-4 simulation-log witness row.
 * `--live` runs the same rows on a live §5 snapshot of the demo position
 * (RECTOR-gated: real RPC + CoinGecko reads) and writes the result to
 * `evidence/submission/sdk-comparison-<date>.json`; it refuses to run with
 * `LPVERDICT_FIXTURE_DIR` set, because the RPC adapter would silently serve
 * fixtures instead of chain state.
 *
 * The SDK's instruction builders are never imported here and none of the
 * compared surfaces build, simulate or send instructions (SPEC-BE §11). The
 * receipt-log row consumes only `inspect`'s exported log parser and policy
 * fraction (the parity seams), never its instruction path.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  address,
  getBase64Encoder,
  getMinimumBalanceForRentExemption,
  lamports,
  type EncodedAccount,
} from "@solana/kit";
import {
  collectFeesQuote as coreCollectFees,
  decreaseLiquidityQuote as coreDecrease,
  increaseLiquidityQuote as coreIncrease,
  increaseLiquidityQuoteA as coreIncreaseFromA,
  increaseLiquidityQuoteB as coreIncreaseFromB,
  tickIndexToPrice as coreTickToPrice,
  tickIndexToSqrtPrice,
  positionStatus as corePositionStatus,
  priceToSqrtPrice as corePriceToSqrt,
  sqrtPriceToPrice as coreSqrtToPrice,
  sqrtPriceToTickIndex as coreSqrtToTick,
  _MAX_TICK_INDEX,
  _MIN_TICK_INDEX,
  type PositionFacade,
  type TickFacade,
  type WhirlpoolFacade,
} from "@orca-so/whirlpools-core";
import {
  decodePosition,
  decodeTickArray,
  decodeWhirlpool,
  DEFAULT_WHIRLPOOL_DEPLOYMENT,
  getPositionAddress,
  getPositionSize,
  getTickArrayAddress,
  WhirlpoolDeployment,
} from "@orca-so/whirlpools-client";

import { positionAmounts } from "@/econ/position";
import {
  humanTickPriceOf,
  priceToSqrtPriceX64,
  priceToTickIndex,
  sqrtPriceX64ToPrice,
  tickIndexToPrice,
} from "@/econ/units";
import { classifyImportState, type DecodedPositionState } from "@/pipeline/classify";
import { deterministicCandidate } from "@/pipeline/discovery";
import { discoveryDeps } from "@/pipeline/engine";
import { parseSimulateLogs, policyReduceFraction } from "@/pipeline/inspect";
import { takeSnapshot, type NormalizedSnapshot } from "@/pipeline/snapshot";
import {
  closeQuote,
  collectFeesQuote,
  decreaseLiquidityQuote,
  orcaRangeQuoter,
  type QuoteDeps,
} from "@/providers/orca-quotes";
import { assertWhirlpoolProgramId, PINNED_WHIRLPOOL_PROGRAM_ID } from "@/providers/program-id";
import { RpcClient, type AccountData } from "@/providers/rpc";
import { CoinGeckoClient } from "@/providers/coingecko";
import { InspectReceiptSchema, type InspectReceipt } from "@/schema/receipt";

/* ───────────────────────── fixture (Task 37's synthesized blob) ───────────────────────── */

/** The synthesized SDK-comparison fixture: literals + SDK-encoded blobs + frozen authoring quotes. */
export interface SdkComparisonFixture {
  meta: { description: string; programId: string; decimalsA: number; decimalsB: number };
  addresses: {
    config: string;
    pool: string;
    positionAccount: string;
    positionMint: string;
    mintA: string;
    mintB: string;
    vaultA: string;
    vaultB: string;
    rewardMint: string;
    rewardVault: string;
    owner: string;
    tokenProgram: string;
    tickArrays: string[];
  };
  literals: {
    tickSpacing: number;
    feeTierIndexSeed: number[];
    feeRateHundredthsBp: number;
    protocolFeeRateBp: number;
    liquidityPool: string;
    sqrtPriceX64: string;
    currentTick: number;
    lowerTick: number;
    upperTick: number;
    candidateLowerTick: number;
    candidateUpperTick: number;
    positionLiquidity: string;
    feeGrowthGlobalA: string;
    feeGrowthGlobalB: string;
    feeGrowthCheckpointA: string;
    feeGrowthCheckpointB: string;
    feeOwedA: string;
    feeOwedB: string;
    boundTickFeeGrowthOutsideA: string;
    boundTickFeeGrowthOutsideB: string;
    rewardEmissionsPerSecondX64: string;
    rewardVaultBalanceRaw: string;
    tickArrayStarts: number[];
  };
  blobs: {
    whirlpool: string;
    position: string;
    tickArrays: string[];
  };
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
}

const FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  "../../fixtures/sdk-comparison/position-fixture.json",
);

/** Loads the synthesized Task 37 fixture (default) or an explicit copy of it. */
export function loadFixture(fixturePath: string = FIXTURE_PATH): SdkComparisonFixture {
  // The fixture is repo-authored content whose exact shape Task 37 owns and
  // whose quotes are frozen at authoring time; it is not untrusted input.
  return JSON.parse(readFileSync(fixturePath, "utf8")) as SdkComparisonFixture;
}

/** Kit's account envelope for the pinned IDL decoders (mirrors the snapshot pipeline's shape). */
function asSdkAccount(accountAddress: string, account: AccountData): EncodedAccount {
  return {
    address: address(accountAddress),
    data: account.data,
    executable: false,
    lamports: lamports(BigInt(0)),
    programAddress: address(account.owner),
    space: BigInt(account.data.length),
  };
}

/** Base64 blob → account bytes (the repo-wide fixture convention). */
function blobBytes(value: string): Uint8Array {
  return new Uint8Array(getBase64Encoder().encode(value));
}

/** The u16 `feeTierIndexSeed` the whirlpool wire format carries little-endian. */
function seedU16(seed: ArrayLike<number>): number {
  return (seed[0] ?? 0) | ((seed[1] ?? 0) << 8);
}

/**
 * The normalized snapshot the fixture's literals describe — the same join
 * the §5 pipeline normalizes chain reads into, built here from the blob so
 * the comparison exercises the identical adapter surface a run would.
 */
export function fixtureSnapshot(fixture: SdkComparisonFixture): NormalizedSnapshot {
  const literals = fixture.literals;
  return {
    snapshotId: "sdk-comparison-fixture",
    computedAt: "1970-01-01T00:00:00.000Z",
    chainSlot: 0,
    dataAsOf: "1970-01-01T00:00:00.000Z",
    usdAsOf: "1970-01-01T00:00:00.000Z",
    pool: {
      address: fixture.addresses.pool,
      dexId: "orca",
      feeRateHundredthsBp: literals.feeRateHundredthsBp,
      protocolFeeRateBp: literals.protocolFeeRateBp,
      tickSpacing: literals.tickSpacing,
      sqrtPriceX64: literals.sqrtPriceX64,
      currentTick: literals.currentTick,
      liquidityPool: literals.liquidityPool,
      feeTierIndex: literals.tickSpacing,
      isFixedFee: true,
      mints: {
        a: {
          address: fixture.addresses.mintA,
          decimals: fixture.meta.decimalsA,
          freezeAuthority: null,
        },
        b: {
          address: fixture.addresses.mintB,
          decimals: fixture.meta.decimalsB,
          freezeAuthority: null,
        },
      },
      lowerTick: literals.lowerTick,
      upperTick: literals.upperTick,
    },
    position: {
      mint: fixture.addresses.positionMint,
      positionAccount: fixture.addresses.positionAccount,
      owner: fixture.addresses.owner,
      lowerTick: literals.lowerTick,
      upperTick: literals.upperTick,
      liquidityL: literals.positionLiquidity,
      feeOwedA: literals.feeOwedA,
      feeOwedB: literals.feeOwedB,
      openingTimeUtc: null,
    },
    rewards: [
      {
        mint: fixture.addresses.rewardMint,
        decimals: 6,
        emissionsPerSecondX64: literals.rewardEmissionsPerSecondX64,
        vaultBalanceRaw: literals.rewardVaultBalanceRaw,
      },
    ],
    ticks: fixture.addresses.tickArrays.map((arrayAddress, i) => ({
      address: arrayAddress,
      startTickIndex: literals.tickArrayStarts[i],
      ticks: Array.from({ length: 88 }, (_, j) => {
        const tickIndex = literals.tickArrayStarts[i] + literals.tickSpacing * j;
        const isBound = tickIndex === literals.lowerTick || tickIndex === literals.upperTick;
        return {
          tickIndex,
          initialized: isBound,
          liquidityNet: "100000",
          liquidityGross: "200000",
          feeGrowthOutsideA: literals.boundTickFeeGrowthOutsideA,
          feeGrowthOutsideB: literals.boundTickFeeGrowthOutsideB,
        };
      }),
    })),
    feeGrowth: {
      poolGlobalA: literals.feeGrowthGlobalA,
      poolGlobalB: literals.feeGrowthGlobalB,
      positionCheckpointA: literals.feeGrowthCheckpointA,
      positionCheckpointB: literals.feeGrowthCheckpointB,
      rewardLastUpdatedTimestamp: "1733500000",
    },
  };
}

/* ───────────────────────── report shape ───────────────────────── */

export interface ComparisonRow {
  id: string;
  description: string;
  /** The §10.2 tolerance this row asserts: "exact" or a documented numeric bound. */
  tolerance: string;
  pass: boolean;
  /** JSON-safe observations: adapter vs SDK values, diffs, counts (bigints as decimal strings). */
  detail: Record<string, string | number | boolean | null>;
}

export interface ComparisonReport {
  mode: "fixture" | "live";
  generatedAtUtc: string;
  snapshotId: string | null;
  rows: ComparisonRow[];
  allPass: boolean;
}

type Detail = Record<string, string | number | boolean | null>;

function row(
  id: string,
  description: string,
  tolerance: string,
  pass: boolean,
  detail: Detail,
): ComparisonRow {
  return { id, description, tolerance, pass, detail };
}

/* ───────────────────────── the harness-side SDK derivation ───────────────────────── */

interface IndependentFacades {
  whirlpool: WhirlpoolFacade;
  position: PositionFacade;
  lower: TickFacade;
  upper: TickFacade;
}

/**
 * The harness's own SDK facades, built straight from the normalized
 * snapshot's typed fields — the independent plumbing twin of the adapter's
 * `facades()` in `orca-quotes`. A field-path or seed-construction defect on
 * either side shows up as a row mismatch. The fee quote reads no reward
 * state, so zero reward slots satisfy the facades honestly.
 */
function independentFacades(snap: NormalizedSnapshot): IndependentFacades {
  const tickSpacing = snap.pool.tickSpacing;
  const seed = Uint8Array.from([tickSpacing & 0xff, (tickSpacing >> 8) & 0xff]);
  const whirlpool: WhirlpoolFacade = {
    feeTierIndexSeed: seed,
    tickSpacing,
    feeRate: snap.pool.feeRateHundredthsBp,
    protocolFeeRate: snap.pool.protocolFeeRateBp,
    liquidity: BigInt(snap.pool.liquidityPool),
    sqrtPrice: BigInt(snap.pool.sqrtPriceX64),
    tickCurrentIndex: snap.pool.currentTick,
    feeGrowthGlobalA: BigInt(snap.feeGrowth.poolGlobalA),
    feeGrowthGlobalB: BigInt(snap.feeGrowth.poolGlobalB),
    rewardLastUpdatedTimestamp: BigInt(snap.feeGrowth.rewardLastUpdatedTimestamp),
    rewardInfos: [
      { emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
      { emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
      { emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
    ],
  };
  const position: PositionFacade = {
    liquidity: BigInt(snap.position.liquidityL),
    tickLowerIndex: snap.position.lowerTick,
    tickUpperIndex: snap.position.upperTick,
    feeGrowthCheckpointA: BigInt(snap.feeGrowth.positionCheckpointA),
    feeOwedA: BigInt(snap.position.feeOwedA),
    feeGrowthCheckpointB: BigInt(snap.feeGrowth.positionCheckpointB),
    feeOwedB: BigInt(snap.position.feeOwedB),
    rewardInfos: [
      { growthInsideCheckpoint: BigInt(0), amountOwed: BigInt(0) },
      { growthInsideCheckpoint: BigInt(0), amountOwed: BigInt(0) },
      { growthInsideCheckpoint: BigInt(0), amountOwed: BigInt(0) },
    ],
  };
  const bound = (tickIndex: number): TickFacade => {
    for (const array of snap.ticks) {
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
    throw new Error(`bound tick ${tickIndex} is not in the snapshot's tick arrays`);
  };
  return {
    whirlpool,
    position,
    lower: bound(snap.position.lowerTick),
    upper: bound(snap.position.upperTick),
  };
}

const absoluteDiff = (a: bigint, b: bigint): bigint => (a > b ? a - b : b - a);

/** Representative tick set for the conversion rows: bounds, zero, current ± spacing, two steps out. */
function conversionTicks(snap: NormalizedSnapshot): number[] {
  const spacing = snap.pool.tickSpacing;
  const min = _MIN_TICK_INDEX() + 1;
  const max = _MAX_TICK_INDEX() - 1;
  const raw = [
    snap.position.lowerTick,
    snap.position.upperTick,
    0,
    snap.pool.currentTick - spacing,
    snap.pool.currentTick + spacing,
    snap.position.lowerTick - 2 * spacing,
    snap.position.upperTick + 2 * spacing,
  ];
  return [...new Set(raw.map((tick) => Math.max(min, Math.min(tick, max))))].sort((a, b) => a - b);
}

/** The §10.2 "rebalance" candidate: width preserved around the current price (live derivation). */
function liveRangeCandidate(snap: NormalizedSnapshot): { lowerTick: number; upperTick: number } {
  const width = snap.position.upperTick - snap.position.lowerTick;
  const lowerTick = snap.pool.currentTick - Math.floor(width / 2);
  return { lowerTick, upperTick: lowerTick + width };
}

interface SnapshotContext {
  snap: NormalizedSnapshot;
  /** Fixture mode only: the blob and its frozen authoring quotes. */
  fixture: SdkComparisonFixture | null;
  /** When supplied: the inspection receipt feeding the §10.2 row-4 log witness. */
  inspectReceipt?: InspectReceipt;
}

/* ───────────────────────── row builders ───────────────────────── */

const ONE_RAW_UNIT = BigInt(1);

/** §10.2 row 1: kernel `positionAmounts` vs the SDK decrease-quote token amounts, per price state. */
function amountRows(ctx: SnapshotContext): ComparisonRow[] {
  const { snap } = ctx;
  const L = BigInt(snap.position.liquidityL);
  const sL = tickIndexToSqrtPrice(snap.position.lowerTick);
  const sU = tickIndexToSqrtPrice(snap.position.upperTick);
  const spacing = snap.pool.tickSpacing;
  const min = _MIN_TICK_INDEX() + 1;
  const max = _MAX_TICK_INDEX() - 1;
  const states: { id: string; description: string; price: bigint }[] = [
    {
      id: "amounts-at-current-price",
      description: "position token amounts at the snapshot's current price vs the SDK utilities",
      price: BigInt(snap.pool.sqrtPriceX64),
    },
    {
      id: "amounts-at-lower-bound",
      description: "position token amounts at the lower bound vs the SDK utilities",
      price: sL,
    },
    {
      id: "amounts-at-upper-bound",
      description: "position token amounts at the upper bound vs the SDK utilities",
      price: sU,
    },
    {
      id: "amounts-below-range",
      description: "position token amounts below the range (all-A state) vs the SDK utilities",
      price: tickIndexToSqrtPrice(Math.max(min, snap.position.lowerTick - 2 * spacing)),
    },
    {
      id: "amounts-above-range",
      description: "position token amounts above the range (all-B state) vs the SDK utilities",
      price: tickIndexToSqrtPrice(Math.min(max, snap.position.upperTick + 2 * spacing)),
    },
  ];
  return states.map(({ id, description, price }) => {
    const kernel = positionAmounts(
      L,
      price,
      sL,
      sU,
      snap.pool.mints.a.decimals,
      snap.pool.mints.b.decimals,
    );
    const sdk = coreDecrease(L, 0, price, snap.position.lowerTick, snap.position.upperTick);
    const diffARaw = absoluteDiff(kernel.amountARaw, sdk.tokenEstA);
    const diffBRaw = absoluteDiff(kernel.amountBRaw, sdk.tokenEstB);
    return row(
      id,
      description,
      "≤ 1 raw base unit",
      diffARaw <= ONE_RAW_UNIT && diffBRaw <= ONE_RAW_UNIT,
      {
        priceState: price.toString(),
        kernelAmountARaw: kernel.amountARaw.toString(),
        kernelAmountBRaw: kernel.amountBRaw.toString(),
        sdkTokenEstA: sdk.tokenEstA.toString(),
        sdkTokenEstB: sdk.tokenEstB.toString(),
        diffARaw: diffARaw.toString(),
        diffBRaw: diffBRaw.toString(),
        sdkPositionStatus: corePositionStatus(
          price,
          snap.position.lowerTick,
          snap.position.upperTick,
        ),
      },
    );
  });
}

/** §10.2 row 2: tick/√price and price conversions vs the core utilities, at documented bounds. */
function conversionRows(ctx: SnapshotContext): ComparisonRow[] {
  const { snap } = ctx;
  const decA = snap.pool.mints.a.decimals;
  const decB = snap.pool.mints.b.decimals;
  const ticks = conversionTicks(snap);

  let maxSqrtDiff = BigInt(0);
  let worstSqrtTick = ticks[0];
  for (const tick of ticks) {
    const ours = priceToSqrtPriceX64(tickIndexToPrice(tick), 0, 0);
    const sdk = tickIndexToSqrtPrice(tick);
    const diff = absoluteDiff(ours, sdk);
    if (diff > maxSqrtDiff) {
      maxSqrtDiff = diff;
      worstSqrtTick = tick;
    }
  }
  const tickToSqrt = row(
    "tick-index-to-sqrt-price",
    "our exact tick → x64 sqrt path vs the core `tickIndexToSqrtPrice` utility",
    "≤ 64 x64 units (one 18-digit Dec price rounding ≈ 9 granules + the floor ops; measured max 14)",
    maxSqrtDiff <= BigInt(64),
    { maxDiffX64: maxSqrtDiff.toString(), worstTick: worstSqrtTick, checkedTicks: ticks.length },
  );

  const sqrtPoints = [
    ...ticks.map((tick) => tickIndexToSqrtPrice(tick)),
    BigInt(snap.pool.sqrtPriceX64),
  ];
  let beyondOneTick = 0;
  let firstTickMismatch: string | null = null;
  for (const sqrtPrice of sqrtPoints) {
    const ours = priceToTickIndex(sqrtPriceX64ToPrice(sqrtPrice, 0, 0));
    const sdk = coreSqrtToTick(sqrtPrice);
    const delta = Math.abs(ours - sdk);
    if (delta > 1) {
      beyondOneTick += 1;
      if (firstTickMismatch === null) {
        firstTickMismatch = `sqrt ${sqrtPrice}: ours ${ours}, core ${sdk}`;
      }
    }
  }
  const sqrtToTick = row(
    "sqrt-price-to-tick-index",
    "our exact sqrt → tick recovery (raw ratio) vs the core `sqrtPriceToTickIndex` utility",
    "±1 tick (both sides convert x64-rounded prices; a boundary-adjacent rounding differs by one 1bp tick)",
    beyondOneTick === 0,
    { checkedPoints: sqrtPoints.length, beyondOneTick, firstMismatch: firstTickMismatch },
  );

  let maxSqrtPriceRel = 0;
  let worstSqrtPricePoint = "";
  for (const sqrtPrice of sqrtPoints) {
    const ours = Number(sqrtPriceX64ToPrice(sqrtPrice, decA, decB));
    const sdk = coreSqrtToPrice(sqrtPrice, decA, decB);
    const rel = Math.abs(ours - sdk) / sdk;
    if (rel > maxSqrtPriceRel) {
      maxSqrtPriceRel = rel;
      worstSqrtPricePoint = sqrtPrice.toString();
    }
  }
  const sqrtToHuman = row(
    "sqrt-price-to-human-price",
    "our exact sqrt → human price path vs the core f64 `sqrtPriceToPrice` utility",
    "rel ≤ 1e-12 (the core result is f64-seeded; measured ~4e-16)",
    maxSqrtPriceRel <= 1e-12,
    {
      maxRelErr: maxSqrtPriceRel,
      worstPoint: worstSqrtPricePoint,
      checkedPoints: sqrtPoints.length,
    },
  );

  let maxTickPriceRel = 0;
  let worstTickPriceTick = ticks[0];
  for (const tick of ticks) {
    const ours = Number(humanTickPriceOf(tick, decA, decB));
    const sdk = coreTickToPrice(tick, decA, decB);
    const rel = Math.abs(ours - sdk) / sdk;
    if (rel > maxTickPriceRel) {
      maxTickPriceRel = rel;
      worstTickPriceTick = tick;
    }
  }
  const tickToHuman = row(
    "tick-index-to-human-price",
    "our exact tick → human price path vs the core f64 `tickIndexToPrice` utility",
    "rel ≤ 1e-12 (the core result is f64-seeded; measured ~4e-16)",
    maxTickPriceRel <= 1e-12,
    { maxRelErr: maxTickPriceRel, worstTick: worstTickPriceTick, checkedTicks: ticks.length },
  );

  let maxPriceSqrtRel = 0;
  let worstPriceSqrtTick = ticks[0];
  for (const tick of ticks) {
    const humanPrice = humanTickPriceOf(tick, decA, decB);
    const ours = priceToSqrtPriceX64(humanPrice, decA, decB);
    const sdk = corePriceToSqrt(Number(humanPrice), decA, decB);
    const rel = Number(absoluteDiff(ours, sdk)) / Number(ours);
    if (rel > maxPriceSqrtRel) {
      maxPriceSqrtRel = rel;
      worstPriceSqrtTick = tick;
    }
  }
  const humanToSqrt = row(
    "human-price-to-sqrt-price",
    "our exact human price → x64 sqrt path vs the core f64-seeded `priceToSqrtPrice` utility",
    "rel ≤ 1e-12 (the core seed is f64 by documented design; measured ~2e-16)",
    maxPriceSqrtRel <= 1e-12,
    { maxRelErr: maxPriceSqrtRel, worstTick: worstPriceSqrtTick, checkedTicks: ticks.length },
  );

  return [tickToSqrt, sqrtToTick, sqrtToHuman, tickToHuman, humanToSqrt];
}

/** §10.2 row 3: the SDK-refreshed current fees — exact at the protocol boundary. */
function feeRows(ctx: SnapshotContext): ComparisonRow[] {
  const { snap, fixture } = ctx;
  const deps: QuoteDeps = { snapshot: snap };
  const adapter = collectFeesQuote(deps, snap);
  const facades = independentFacades(snap);
  const sdk = coreCollectFees(facades.whirlpool, facades.position, facades.lower, facades.upper);
  const boundaryPass = adapter.feeOwedA === sdk.feeOwedA && adapter.feeOwedB === sdk.feeOwedB;
  const boundary = row(
    "collect-fees-protocol-boundary",
    "the adapter's SDK-refreshed fee quote vs the core `collectFeesQuote` — the exact function `harvestPosition` calls",
    "exact",
    boundaryPass,
    {
      adapterFeeOwedA: adapter.feeOwedA.toString(),
      adapterFeeOwedB: adapter.feeOwedB.toString(),
      sdkFeeOwedA: sdk.feeOwedA.toString(),
      sdkFeeOwedB: sdk.feeOwedB.toString(),
      snapshotCheckpointA: snap.feeGrowth.positionCheckpointA,
      snapshotCheckpointB: snap.feeGrowth.positionCheckpointB,
    },
  );

  let frozen: ComparisonRow | null = null;
  if (fixture !== null) {
    const frozenPass =
      adapter.feeOwedA === BigInt(fixture.expectedQuotes.collectFeesA) &&
      adapter.feeOwedB === BigInt(fixture.expectedQuotes.collectFeesB);
    frozen = row(
      "collect-fees-vs-fixture",
      "the adapter's fee quote vs the fixture's frozen authoring-time collectFees values",
      "exact",
      frozenPass,
      {
        adapterFeeOwedA: adapter.feeOwedA.toString(),
        adapterFeeOwedB: adapter.feeOwedB.toString(),
        frozenFeeOwedA: fixture.expectedQuotes.collectFeesA,
        frozenFeeOwedB: fixture.expectedQuotes.collectFeesB,
      },
    );
  }
  return frozen === null ? [boundary] : [boundary, frozen];
}

/** §10.2 row 4: close/decrease/exit/rebalance token deltas + fee quotes vs the SDK utilities. */
function actionRows(ctx: SnapshotContext): ComparisonRow[] {
  const { snap, fixture } = ctx;
  const deps: QuoteDeps = { snapshot: snap };
  const L = BigInt(snap.position.liquidityL);
  const sqrtPrice = BigInt(snap.pool.sqrtPriceX64);
  const lower = snap.position.lowerTick;
  const upper = snap.position.upperTick;

  const adapterClose = closeQuote(deps, snap);
  const sdkClose = coreDecrease(L, 0, sqrtPrice, lower, upper);
  const closePass =
    adapterClose.quoteA === sdkClose.tokenEstA &&
    adapterClose.quoteB === sdkClose.tokenEstB &&
    (fixture === null ||
      (adapterClose.quoteA === BigInt(fixture.expectedQuotes.closeQuoteA) &&
        adapterClose.quoteB === BigInt(fixture.expectedQuotes.closeQuoteB)));
  const closeRow = row(
    "close-quote",
    "the §6.12 principal-only close quote vs the SDK full-decrease utility (and the frozen authoring values)",
    "exact",
    closePass,
    {
      adapterQuoteA: adapterClose.quoteA.toString(),
      adapterQuoteB: adapterClose.quoteB.toString(),
      sdkTokenEstA: sdkClose.tokenEstA.toString(),
      sdkTokenEstB: sdkClose.tokenEstB.toString(),
      frozenQuoteA: fixture === null ? null : fixture.expectedQuotes.closeQuoteA,
      frozenQuoteB: fixture === null ? null : fixture.expectedQuotes.closeQuoteB,
    },
  );

  const fractions = [0.25, 0.5, 0.75];
  const detail: Detail = {};
  let decreasePass = true;
  for (const fraction of fractions) {
    const adapter = decreaseLiquidityQuote(deps, snap, fraction);
    // Independent re-derivation of the adapter's fraction rule: round DOWN
    // to a whole raw-liquidity granule before the SDK quote.
    const hundredths = BigInt(Math.round(fraction * 100));
    const liquidityDelta = (L * hundredths) / BigInt(100);
    const sdk = coreDecrease(liquidityDelta, 0, sqrtPrice, lower, upper);
    const pass =
      adapter.withdrawnA === sdk.tokenEstA &&
      adapter.withdrawnB === sdk.tokenEstB &&
      adapter.rentRefundLamports === BigInt(0);
    decreasePass = decreasePass && pass;
    const suffix = `r${String(Math.round(fraction * 100)).padStart(2, "0")}`;
    detail[`withdrawnA_${suffix}`] = adapter.withdrawnA.toString();
    detail[`withdrawnB_${suffix}`] = adapter.withdrawnB.toString();
    detail[`sdkTokenEstA_${suffix}`] = sdk.tokenEstA.toString();
    detail[`sdkTokenEstB_${suffix}`] = sdk.tokenEstB.toString();
    detail[`pass_${suffix}`] = pass;
  }
  if (fixture !== null) {
    const frozenDecreasePass =
      detail.withdrawnA_r25 === fixture.expectedQuotes.decrease25A &&
      detail.withdrawnB_r25 === fixture.expectedQuotes.decrease25B;
    decreasePass = decreasePass && frozenDecreasePass;
    detail.frozenDecrease25A = fixture.expectedQuotes.decrease25A;
    detail.frozenDecrease25B = fixture.expectedQuotes.decrease25B;
    detail.frozenDecrease25Matches = frozenDecreasePass;
  }
  const decreaseRow = row(
    "decrease-fractions",
    "REDUCE withdrawal quotes at r ∈ {0.25, 0.5, 0.75} vs independently re-derived SDK decrease quotes",
    "exact",
    decreasePass,
    detail,
  );

  const adapterExit = decreaseLiquidityQuote(deps, snap, 1);
  const sdkRent = getMinimumBalanceForRentExemption(BigInt(getPositionSize()));
  const exitPass =
    adapterExit.withdrawnA === adapterClose.quoteA &&
    adapterExit.withdrawnB === adapterClose.quoteB &&
    adapterExit.rentRefundLamports === sdkRent;
  const exitRow = row(
    "exit-rent-and-full-close",
    "EXIT's full decrease: withdrawn principal equals the close quote and the rent refund equals kit's position rent minimum",
    "exact",
    exitPass,
    {
      adapterWithdrawnA: adapterExit.withdrawnA.toString(),
      adapterWithdrawnB: adapterExit.withdrawnB.toString(),
      closeQuoteA: adapterClose.quoteA.toString(),
      closeQuoteB: adapterClose.quoteB.toString(),
      adapterRentLamports: adapterExit.rentRefundLamports.toString(),
      sdkRentLamports: sdkRent.toString(),
    },
  );

  const range =
    fixture === null
      ? liveRangeCandidate(snap)
      : {
          lowerTick: fixture.expectedQuotes.rangeQuote.lowerTick,
          upperTick: fixture.expectedQuotes.rangeQuote.upperTick,
        };
  const inventoryARaw = adapterClose.quoteA;
  const inventoryBRaw = adapterClose.quoteB;
  const quoter = orcaRangeQuoter(deps);
  const adapterRange = quoter(range.lowerTick, range.upperTick, inventoryARaw, inventoryBRaw);
  const fromA = coreIncreaseFromA(
    inventoryARaw,
    0,
    sqrtPrice,
    range.lowerTick,
    range.upperTick,
  ).liquidityDelta;
  const fromB = coreIncreaseFromB(
    inventoryBRaw,
    0,
    sqrtPrice,
    range.lowerTick,
    range.upperTick,
  ).liquidityDelta;
  const sdkLiquidity = fromA <= fromB ? fromA : fromB;
  const sdkRange =
    sdkLiquidity <= BigInt(0)
      ? null
      : coreIncrease(sdkLiquidity, 0, sqrtPrice, range.lowerTick, range.upperTick);
  let rangePass =
    adapterRange.liquidity === sdkLiquidity &&
    adapterRange.rentLamports === sdkRent &&
    (sdkRange === null
      ? adapterRange.deployedARaw === BigInt(0) && adapterRange.deployedBRaw === BigInt(0)
      : adapterRange.deployedARaw === sdkRange.tokenEstA &&
        adapterRange.deployedBRaw === sdkRange.tokenEstB &&
        adapterRange.residualARaw === inventoryARaw - adapterRange.deployedARaw &&
        adapterRange.residualBRaw === inventoryBRaw - adapterRange.deployedBRaw);
  const rangeDetail: Detail = {
    candidateLowerTick: range.lowerTick,
    candidateUpperTick: range.upperTick,
    inventoryARaw: inventoryARaw.toString(),
    inventoryBRaw: inventoryBRaw.toString(),
    adapterLiquidity: adapterRange.liquidity.toString(),
    adapterDeployedARaw: adapterRange.deployedARaw.toString(),
    adapterDeployedBRaw: adapterRange.deployedBRaw.toString(),
    adapterResidualARaw: adapterRange.residualARaw.toString(),
    adapterResidualBRaw: adapterRange.residualBRaw.toString(),
    sdkLiquidity: sdkLiquidity.toString(),
    sdkDeployedARaw: sdkRange === null ? null : sdkRange.tokenEstA.toString(),
    sdkDeployedBRaw: sdkRange === null ? null : sdkRange.tokenEstB.toString(),
    rentLamports: adapterRange.rentLamports.toString(),
  };
  if (fixture !== null) {
    const frozenRange = fixture.expectedQuotes.rangeQuote;
    const frozenRangePass =
      adapterRange.liquidity === BigInt(frozenRange.liquidity) &&
      adapterRange.deployedARaw === BigInt(frozenRange.deployedARaw) &&
      adapterRange.deployedBRaw === BigInt(frozenRange.deployedBRaw) &&
      adapterRange.residualARaw === BigInt(frozenRange.residualARaw) &&
      adapterRange.residualBRaw === BigInt(frozenRange.residualBRaw);
    rangePass = rangePass && frozenRangePass;
    rangeDetail.frozenLiquidity = frozenRange.liquidity;
    rangeDetail.frozenDeployedARaw = frozenRange.deployedARaw;
    // Task 62 carry (T41 review): the frozen pass checks the B-side
    // deployment, so its reference belongs in the detail too — a B-side
    // range failure must log the B value the row was judged against.
    rangeDetail.frozenDeployedBRaw = frozenRange.deployedBRaw;
    rangeDetail.frozenResidualARaw = frozenRange.residualARaw;
    rangeDetail.frozenResidualBRaw = frozenRange.residualBRaw;
    rangeDetail.frozenRangeMatches = frozenRangePass;
  }
  const rangeRow = row(
    "rebalance-range-quote",
    "the §6.12 candidate range quote vs independently re-derived SDK increase quotes (deployment, residuals, rent)",
    "exact",
    rangePass,
    rangeDetail,
  );

  return [closeRow, decreaseRow, exitRow, rangeRow];
}

/**
 * §10.2 row 4's "and inspection simulation logs": the inspection receipt's
 * canonical TOKEN_DELTA/FEE_LAMPORTS lines are a third, independent witness
 * beside the kernel/adapter quotes and the re-derived SDK utilities. The
 * receipt's action fixes the fraction (REDUCE at the policy fraction,
 * EXIT/REBALANCE as the full move-out, exactly what inspect simulates);
 * parsed delta lines on the pool's two mints must agree with the
 * SDK-decreased principal plus owed fees within one raw base unit (the
 * receipt pipeline's own contradiction rule); lines on other mints (reward
 * tokens) sit outside this row's expected set; absent delta lines are
 * consistent absence (plain program logs carry no amounts); the receipt's
 * tokenDeltas field must be exactly the parsed lines; and a fee line, when
 * present, must equal the receipt's booked fee exactly. An absent fee line
 * is the same honest absence, never a failure: the receipt pipeline books
 * the fee from getFeeForMessage when the logs carry no line and refuses a
 * fabricated zero outright (the T38 log-grammar ruling of record), so the
 * witness never invents a failure mode for absent lines.
 */
function inspectLogRows(ctx: SnapshotContext): ComparisonRow[] {
  const receipt = ctx.inspectReceipt;
  if (receipt === undefined) return [];
  const { snap } = ctx;
  const parsed = parseSimulateLogs(receipt.logs);
  const fraction = receipt.action === "REDUCE" ? policyReduceFraction(snap) : 1;
  const facades = independentFacades(snap);
  const liquidityDelta =
    (BigInt(snap.position.liquidityL) * BigInt(Math.round(fraction * 100))) / BigInt(100);
  const decrease = coreDecrease(
    liquidityDelta,
    0,
    BigInt(snap.pool.sqrtPriceX64),
    snap.position.lowerTick,
    snap.position.upperTick,
  );
  const fees = coreCollectFees(facades.whirlpool, facades.position, facades.lower, facades.upper);
  const expected = [
    { mint: snap.pool.mints.a.address, raw: decrease.tokenEstA + fees.feeOwedA },
    { mint: snap.pool.mints.b.address, raw: decrease.tokenEstB + fees.feeOwedB },
  ];

  const receiptFieldMatchesLogs =
    JSON.stringify(receipt.tokenDeltas) === JSON.stringify(parsed.tokenDeltas);
  let linesAgree = true;
  const absent: string[] = [];
  let comparedMintLines = 0;
  for (const side of expected) {
    const line = parsed.tokenDeltas.find((delta) => delta.mint === side.mint);
    if (line === undefined) {
      absent.push(side.mint);
      continue;
    }
    comparedMintLines += 1;
    if (absoluteDiff(BigInt(line.deltaRaw), side.raw) > ONE_RAW_UNIT) linesAgree = false;
  }
  const feeAgrees =
    parsed.feeLamports === null || BigInt(parsed.feeLamports) === BigInt(receipt.feeLamports);
  const pass = receiptFieldMatchesLogs && linesAgree && feeAgrees;
  return [
    row(
      "action-quotes-vs-inspection-logs",
      "the inspection receipt's canonical TOKEN_DELTA/FEE_LAMPORTS simulation lines vs the SDK-quoted action",
      "one raw base unit per parsed delta line; fee line, when present, exact vs the receipt's booked fee",
      pass,
      {
        receiptSnapshotId: receipt.snapshotId,
        receiptAction: receipt.action,
        receiptFraction: fraction,
        expectedDeltaARaw: expected[0].raw.toString(),
        expectedDeltaBRaw: expected[1].raw.toString(),
        parsedDeltaLineCount: parsed.tokenDeltas.length,
        receiptDeltaCount: receipt.tokenDeltas.length,
        comparedMintLines,
        absentDeltaMints: absent.join(","),
        otherMintLines: parsed.tokenDeltas.length - comparedMintLines,
        receiptFieldMatchesLogs,
        feeLineLamports: parsed.feeLamports,
        receiptFeeLamports: receipt.feeLamports,
        consistentAbsence: absent.length === expected.length,
      },
    ),
  ];
}

/** §10.2 row 5: program ID + deployment verified against the pinned SDK/IDL. */
function programRow(ctx: SnapshotContext): ComparisonRow {
  const { snap, fixture } = ctx;
  let bootAssertion = true;
  // Task 62 carry (T41 review): a submission-evidence harness keeps the
  // assertion's "why" — the detail carries null on pass, the message on failure.
  let bootAssertionError: string | null = null;
  try {
    // Task 3's boot assertion, re-run by the harness (§10.2 "Task 3's assertion re-run").
    assertWhirlpoolProgramId();
  } catch (error) {
    bootAssertion = false;
    bootAssertionError = error instanceof Error ? error.message : String(error);
  }
  // The SDK's DEFAULT deployment is environment-dependent (devnet until
  // setRpc points elsewhere); the mainnet deployment record is the
  // submission-relevant verification target. The fixture's config address is
  // a synthesized literal (Task 37), so only its program ID is gated here —
  // the IDL decode row pins the fixture's config literal instead.
  const deploymentMatches = WhirlpoolDeployment.mainnet.programId === PINNED_WHIRLPOOL_PROGRAM_ID;
  const fixtureMatches = fixture === null || fixture.meta.programId === PINNED_WHIRLPOOL_PROGRAM_ID;
  const pass = bootAssertion && deploymentMatches && fixtureMatches && snap.pool.dexId === "orca";
  return row(
    "program-id-and-deployment",
    "whirlpools program ID + deployment verified against the pinned SDK/IDL (boot assertion re-run)",
    "exact",
    pass,
    {
      pinnedProgramId: PINNED_WHIRLPOOL_PROGRAM_ID,
      sdkMainnetDeploymentProgramId: WhirlpoolDeployment.mainnet.programId,
      mainnetDeploymentConfigAddress: WhirlpoolDeployment.mainnet.configAddress,
      sdkDefaultDeploymentProgramId: DEFAULT_WHIRLPOOL_DEPLOYMENT.programId,
      fixtureProgramId: fixture === null ? null : fixture.meta.programId,
      bootAssertionPassed: bootAssertion,
      bootAssertionError,
    },
  );
}

/** §10.2 row 5 extension (fixture mode): the pinned IDL codecs decode the blobs onto the literals. */
function decodeRows(ctx: SnapshotContext): ComparisonRow[] {
  const { snap, fixture } = ctx;
  if (fixture === null) return [];
  const literals = fixture.literals;
  const decodedPool = decodeWhirlpool(
    asSdkAccount(fixture.addresses.pool, {
      data: blobBytes(fixture.blobs.whirlpool),
      owner: PINNED_WHIRLPOOL_PROGRAM_ID,
    }),
  ).data;
  const decodedPosition = decodePosition(
    asSdkAccount(fixture.addresses.positionAccount, {
      data: blobBytes(fixture.blobs.position),
      owner: PINNED_WHIRLPOOL_PROGRAM_ID,
    }),
  ).data;
  const decodedTickArrays = fixture.blobs.tickArrays.map(
    (blob, i) =>
      decodeTickArray(
        asSdkAccount(fixture.addresses.tickArrays[i], {
          data: blobBytes(blob),
          owner: PINNED_WHIRLPOOL_PROGRAM_ID,
        }),
      ).data,
  );

  const detail: Detail = {};
  const mismatches: string[] = [];
  const expectEqual = (field: string, expected: unknown, actual: unknown): void => {
    detail[`decoded${field}`] =
      typeof actual === "bigint"
        ? actual.toString()
        : typeof actual === "number" || typeof actual === "boolean"
          ? actual
          : String(actual);
    if (expected !== actual)
      mismatches.push(`${field}: expected ${String(expected)}, decoded ${String(actual)}`);
  };
  expectEqual("Liquidity", BigInt(literals.liquidityPool), decodedPool.liquidity);
  expectEqual("SqrtPrice", BigInt(literals.sqrtPriceX64), decodedPool.sqrtPrice);
  expectEqual("CurrentTick", literals.currentTick, decodedPool.tickCurrentIndex);
  expectEqual("TickSpacing", literals.tickSpacing, decodedPool.tickSpacing);
  expectEqual("FeeRate", literals.feeRateHundredthsBp, decodedPool.feeRate);
  expectEqual("ProtocolFeeRate", literals.protocolFeeRateBp, decodedPool.protocolFeeRate);
  expectEqual("FeeGrowthGlobalA", BigInt(literals.feeGrowthGlobalA), decodedPool.feeGrowthGlobalA);
  expectEqual("FeeGrowthGlobalB", BigInt(literals.feeGrowthGlobalB), decodedPool.feeGrowthGlobalB);
  expectEqual(
    "RewardLastUpdated",
    BigInt(snap.feeGrowth.rewardLastUpdatedTimestamp),
    decodedPool.rewardLastUpdatedTimestamp,
  );
  expectEqual("SeedU16", literals.tickSpacing, seedU16(decodedPool.feeTierIndexSeed));
  expectEqual(
    "RewardEmissions",
    BigInt(literals.rewardEmissionsPerSecondX64),
    decodedPool.rewardInfos[0]?.emissionsPerSecondX64,
  );
  expectEqual("ConfigAddress", true, decodedPool.whirlpoolsConfig === fixture.addresses.config);
  expectEqual("MintA", true, decodedPool.tokenMintA === fixture.addresses.mintA);
  expectEqual("MintB", true, decodedPool.tokenMintB === fixture.addresses.mintB);
  expectEqual("VaultA", true, decodedPool.tokenVaultA === fixture.addresses.vaultA);
  expectEqual("VaultB", true, decodedPool.tokenVaultB === fixture.addresses.vaultB);
  expectEqual("PositionLiquidity", BigInt(literals.positionLiquidity), decodedPosition.liquidity);
  expectEqual("PositionLowerTick", literals.lowerTick, decodedPosition.tickLowerIndex);
  expectEqual("PositionUpperTick", literals.upperTick, decodedPosition.tickUpperIndex);
  expectEqual("PositionFeeOwedA", BigInt(literals.feeOwedA), decodedPosition.feeOwedA);
  expectEqual("PositionFeeOwedB", BigInt(literals.feeOwedB), decodedPosition.feeOwedB);
  expectEqual(
    "PositionCheckpointA",
    BigInt(literals.feeGrowthCheckpointA),
    decodedPosition.feeGrowthCheckpointA,
  );
  expectEqual(
    "PositionCheckpointB",
    BigInt(literals.feeGrowthCheckpointB),
    decodedPosition.feeGrowthCheckpointB,
  );
  expectEqual("PositionWhirlpool", true, decodedPosition.whirlpool === fixture.addresses.pool);

  detail.startTickIndexesMatch = decodedTickArrays.every(
    (array, i) => array.startTickIndex === literals.tickArrayStarts[i],
  );
  if (!detail.startTickIndexesMatch)
    mismatches.push("tick array startTickIndex vs literals.tickArrayStarts");
  for (const [i, array] of decodedTickArrays.entries()) {
    for (const [j, tick] of array.ticks.entries()) {
      const tickIndex = array.startTickIndex + j * literals.tickSpacing;
      if (tickIndex !== literals.lowerTick && tickIndex !== literals.upperTick) continue;
      const snapshotTick = snap.ticks[i]?.ticks.find(
        (candidate) => candidate.tickIndex === tickIndex,
      );
      const boundChecks: [string, unknown, unknown][] = [
        ["initialized", snapshotTick?.initialized, tick.initialized],
        [
          "liquidityNet",
          snapshotTick === undefined ? null : BigInt(snapshotTick.liquidityNet),
          tick.liquidityNet,
        ],
        [
          "liquidityGross",
          snapshotTick === undefined ? null : BigInt(snapshotTick.liquidityGross),
          tick.liquidityGross,
        ],
        [
          "outsideA",
          snapshotTick === undefined ? null : BigInt(snapshotTick.feeGrowthOutsideA),
          tick.feeGrowthOutsideA,
        ],
        [
          "outsideB",
          snapshotTick === undefined ? null : BigInt(snapshotTick.feeGrowthOutsideB),
          tick.feeGrowthOutsideB,
        ],
      ];
      for (const [field, expected, actual] of boundChecks) {
        if (expected !== actual)
          mismatches.push(
            `bound ${tickIndex}.${field}: expected ${String(expected)}, decoded ${String(actual)}`,
          );
      }
    }
  }
  detail.mismatchCount = mismatches.length;
  detail.mismatches = mismatches.slice(0, 5).join("; ");
  return [
    row(
      "sdk-idl-decode-vs-literals",
      "the pinned IDL codecs decode the synthesized blobs onto the fixture's literals and the snapshot's tick facts",
      "exact",
      mismatches.length === 0 && detail.startTickIndexesMatch === true,
      detail,
    ),
  ];
}

/** §10.2 row 6: protocol-derived accounts only, and a quote surface with no instruction shape. */
async function untrustedBytesRows(ctx: SnapshotContext): Promise<ComparisonRow[]> {
  const { snap } = ctx;
  const positionPda = (await getPositionAddress(address(snap.position.mint)))[0];
  const positionPdaMatches = positionPda === snap.position.positionAccount;
  let tickArrayPdaMatches = true;
  for (const array of snap.ticks) {
    const derived = (
      await getTickArrayAddress(address(snap.pool.address), array.startTickIndex)
    )[0];
    if (derived !== array.address) tickArrayPdaMatches = false;
  }
  const pdaRow = row(
    "protocol-derived-accounts",
    "every protocol account the comparison feeds derives from the pinned program's PDAs (position mint, tick arrays)",
    "exact",
    positionPdaMatches && tickArrayPdaMatches,
    {
      positionPdaMatches,
      tickArrayPdaMatches,
      tickArraysChecked: snap.ticks.length,
      positionAccount: snap.position.positionAccount,
      derivedPositionAccount: positionPda,
    },
  );

  // The quote surface returns scalar quotes only — no instruction, account
  // list or message bytes is ever produced from snapshot or user input (§11).
  const deps: QuoteDeps = { snapshot: snap };
  const sqrtPrice = BigInt(snap.pool.sqrtPriceX64);
  const quoter = orcaRangeQuoter(deps);
  const L = BigInt(snap.position.liquidityL);
  const rangeCandidate =
    ctx.fixture === null
      ? liveRangeCandidate(snap)
      : {
          lowerTick: ctx.fixture.expectedQuotes.rangeQuote.lowerTick,
          upperTick: ctx.fixture.expectedQuotes.rangeQuote.upperTick,
        };
  const surfaces: unknown[] = [
    closeQuote(deps, snap),
    collectFeesQuote(deps, snap),
    decreaseLiquidityQuote(deps, snap, 0.5),
    decreaseLiquidityQuote(deps, snap, 1),
    quoter(rangeCandidate.lowerTick, rangeCandidate.upperTick, L, L),
    positionAmounts(
      L,
      sqrtPrice,
      tickIndexToSqrtPrice(snap.position.lowerTick),
      tickIndexToSqrtPrice(snap.position.upperTick),
      snap.pool.mints.a.decimals,
      snap.pool.mints.b.decimals,
    ),
  ];
  const forbiddenSurfaceKeys: Record<string, true> = {
    instructions: true,
    programAddress: true,
    accounts: true,
    messageBytes: true,
    transactionMessage: true,
  };
  const found: string[] = [];
  let scalarOnly = true;
  for (const surface of surfaces) {
    for (const [key, value] of Object.entries(surface as Record<string, unknown>)) {
      if (forbiddenSurfaceKeys[key] === true) found.push(key);
      if (value instanceof Uint8Array || (value !== null && typeof value === "object"))
        scalarOnly = false;
    }
  }
  const surfaceRow = row(
    "quote-surface-is-instruction-free",
    "the kernel and adapter quote surfaces return scalar quotes only — no instruction is built from untrusted bytes",
    "exact",
    found.length === 0 && scalarOnly,
    {
      surfacesChecked: surfaces.length,
      instructionFieldsFound: found.join(","),
      scalarQuotesOnly: scalarOnly,
    },
  );
  return [pdaRow, surfaceRow];
}

/** §10.2 row 7: adaptive detection cross-checked against `fee_tier_index != tick_spacing`. */
function adaptiveRow(ctx: SnapshotContext): ComparisonRow {
  const { snap } = ctx;
  const equalOnSnapshot = snap.pool.feeTierIndex === snap.pool.tickSpacing;
  const state: DecodedPositionState = {
    programOwner: PINNED_WHIRLPOOL_PROGRAM_ID,
    poolProgramOwner: PINNED_WHIRLPOOL_PROGRAM_ID,
    feeTierIndex: snap.pool.feeTierIndex,
    tickSpacing: snap.pool.tickSpacing,
    lowerTick: snap.position.lowerTick,
    upperTick: snap.position.upperTick,
    nftOwner: snap.position.owner,
    nftOwnerIsUser: true,
    bundleLayout: false,
    transferable: true,
    unsupportedExtensions: [],
    mints: snap.pool.mints,
  };
  // The ownership/transfer screens are import-phase facts this row pins to
  // their passing values on purpose: it isolates the §2 adaptive rule
  // (`fee_tier_index() != tick_spacing`) both directions.
  const fixedVerdict = classifyImportState(state);
  const adaptiveVerdict = classifyImportState({ ...state, feeTierIndex: state.tickSpacing + 1 });
  const pass = equalOnSnapshot && fixedVerdict === null && adaptiveVerdict === "ADAPTIVE_FEE_POOL";
  return row(
    "adaptive-fee-crosscheck",
    "adaptive detection: the snapshot's feeTierIndex equals tickSpacing, the screen passes, and any inequality is adaptive",
    "exact",
    pass,
    {
      snapshotFeeTierIndex: snap.pool.feeTierIndex,
      snapshotTickSpacing: snap.pool.tickSpacing,
      equalOnFixture: equalOnSnapshot,
      fixedFeeScreenVerdict: fixedVerdict === null ? "pass" : fixedVerdict,
      adaptiveOnMutation: adaptiveVerdict === "ADAPTIVE_FEE_POOL",
    },
  );
}

/* ───────────────────────── comparison entry points ───────────────────────── */

/** Runs every §10.2 row against an arbitrary normalized snapshot (fixture or live). */
export async function compareSnapshot(
  snap: NormalizedSnapshot,
  options: {
    fixture?: SdkComparisonFixture | null;
    generatedAtUtc?: string;
    inspectReceipt?: InspectReceipt;
  } = {},
): Promise<ComparisonReport> {
  const ctx: SnapshotContext = {
    snap,
    fixture: options.fixture ?? null,
    inspectReceipt: options.inspectReceipt,
  };
  const rows: ComparisonRow[] = [];
  rows.push(...amountRows(ctx));
  rows.push(...conversionRows(ctx));
  rows.push(...feeRows(ctx));
  rows.push(...actionRows(ctx));
  rows.push(...inspectLogRows(ctx));
  rows.push(programRow(ctx));
  rows.push(...decodeRows(ctx));
  rows.push(...(await untrustedBytesRows(ctx)));
  rows.push(adaptiveRow(ctx));
  return {
    mode: ctx.fixture === null ? "live" : "fixture",
    generatedAtUtc: options.generatedAtUtc ?? new Date().toISOString(),
    snapshotId: snap.snapshotId,
    rows,
    allPass: rows.every((candidate) => candidate.pass),
  };
}

/** Runs the full §10.2 comparison on the synthesized Task 37 fixture (the CI path). */
export async function compareFixture(
  fixture: SdkComparisonFixture = loadFixture(),
  generatedAtUtc?: string,
  inspectReceipt?: InspectReceipt,
): Promise<ComparisonReport> {
  return compareSnapshot(fixtureSnapshot(fixture), { fixture, generatedAtUtc, inspectReceipt });
}

/* ───────────────────────── live mode (RECTOR-gated) ───────────────────────── */

/** The demo position's owner-of-record — mirrors the engine's `nftHolder` demo read (DR-1). */
async function liveNftHolder(rpc: RpcClient, positionMint: string): Promise<string> {
  const largest = await rpc.getTokenLargestAccounts(positionMint);
  const holder = largest.find((entry) => entry.amount >= BigInt(1));
  if (holder === undefined)
    throw new Error(`position NFT ${positionMint} has no holder with a balance`);
  return holder.address;
}

/** The whirlpool a RECTOR-supplied position belongs to (decode-only SDK read). */
async function liveWhirlpoolOfPosition(rpc: RpcClient, positionMint: string): Promise<string> {
  const positionAccount = (await getPositionAddress(address(positionMint)))[0];
  const read = await rpc.getMultipleAccountsSameSlot([positionAccount]);
  const account = read.accounts[0];
  if (account === null) throw new Error(`position account ${positionAccount} is absent on chain`);
  const decoded = decodePosition(asSdkAccount(positionAccount, account)).data;
  return decoded.whirlpool;
}

/**
 * The live §5 snapshot: discovery (or a RECTOR-supplied mint) → owner-of-record
 * → the same `takeSnapshot` loop a verdict run uses (finalized, ≤3 passes/90s,
 * byte-equality across passes).
 */
async function liveSnapshot(positionMint: string | null): Promise<NormalizedSnapshot> {
  if (process.env.LPVERDICT_FIXTURE_DIR !== undefined && process.env.LPVERDICT_FIXTURE_DIR !== "") {
    throw new Error(
      "--live refuses LPVERDICT_FIXTURE_DIR: the RPC adapter would silently serve fixtures",
    );
  }
  const apiKey = process.env.COINGECKO_API_KEY;
  if (apiKey === undefined || apiKey === "")
    throw new Error("missing required env COINGECKO_API_KEY");
  const cg = new CoinGeckoClient({ apiKey });
  cg.startRunBudget(25);
  const rpc = RpcClient.fromEnv();
  const nowUtc = (): string => new Date().toISOString();

  let poolAddress: string;
  let mint: string;
  if (positionMint !== null) {
    mint = positionMint;
    poolAddress = await liveWhirlpoolOfPosition(rpc, mint);
  } else {
    const walked = await deterministicCandidate(discoveryDeps(cg, rpc, nowUtc));
    if (!walked.ok) throw new Error(`discovery failed: ${walked.failure.code}`);
    mint = walked.candidate.position.positionMint;
    poolAddress = walked.candidate.pool.poolAddress;
  }
  const owner = await liveNftHolder(rpc, mint);
  const taken = await takeSnapshot({ rpc, nowUtc }, { poolAddress, positionMint: mint, owner });
  if (!taken.ok) throw new Error(`snapshot failed: ${taken.failure.code}`);
  return taken.snapshot;
}

/* ───────────────────────── CLI ───────────────────────── */

function cliArgValue(argv: string[], flag: string): string | null {
  const index = argv.indexOf(flag);
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : null;
}

function printReport(report: ComparisonReport, asJson: boolean): void {
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  for (const item of report.rows) {
    const marker = item.pass ? "pass" : "FAIL";
    console.log(`[${marker}] ${item.id} (${item.tolerance})`);
    if (!item.pass) console.log(`        ${JSON.stringify(item.detail)}`);
  }
  console.log(
    `${report.rows.filter((item) => item.pass).length}/${report.rows.length} rows pass (mode: ${report.mode})`,
  );
}

export async function main(argv: string[]): Promise<number> {
  const live = argv.includes("--live");
  const asJson = argv.includes("--json");
  const positionMint = cliArgValue(argv, "--position");
  const inspectReceiptPath = cliArgValue(argv, "--inspect-receipt");
  let report: ComparisonReport;
  try {
    const inspectReceipt =
      inspectReceiptPath === null
        ? undefined
        : InspectReceiptSchema.parse(JSON.parse(readFileSync(inspectReceiptPath, "utf8")));
    report = live
      ? await compareSnapshot(await liveSnapshot(positionMint), {
          generatedAtUtc: new Date().toISOString(),
          inspectReceipt,
        })
      : await compareFixture(loadFixture(), undefined, inspectReceipt);
  } catch (error) {
    console.error(
      `sdk-comparison failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
  if (live) {
    const evidencePath = path.resolve(
      "evidence/submission",
      `sdk-comparison-${report.generatedAtUtc.slice(0, 10)}.json`,
    );
    mkdirSync(path.dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(report, null, 2)}\n`);
    console.error(`evidence written: ${evidencePath}`);
  }
  printReport(report, asJson);
  return report.allPass ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
