/**
 * Snapshot pipeline with the bounded consistency loop (SPEC-BE §5).
 *
 * One `takeSnapshot` call runs up to `snapshotMaxAttempts` raw passes inside
 * the `snapshotWindowSeconds` window: every pass reads the position and pool
 * at `finalized` commitment through the same-slot account read, then joins
 * the pool mints, every initialized reward's mint and vault accounts, and
 * the required tick arrays into that one consistent snapshot (their addresses
 * are only known after the pool decode, so the join is a second same-slot
 * read pinned to the head read's context slot). Consecutive passes are
 * compared by `snapshotConsistent` (§6.15); exhaustion returns the terminal
 * `SNAPSHOT_UNSTABLE` — never a patched result.
 *
 * A missing required tick array is not zero liquidity (§5): the run is
 * unsupported (`tick_state_unsupported`) rather than substituted with empty
 * ticks.
 */

import {
  address,
  lamports,
  type Address,
  type EncodedAccount,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { DEFAULT_ADDRESS } from "@orca-so/whirlpools";
import {
  decodePosition,
  decodeTickArray,
  decodeWhirlpool,
  getPositionAddress,
  getTickArrayAddress,
  type Position,
  type Whirlpool,
} from "@orca-so/whirlpools-client";
import { getTickArrayStartTickIndex } from "@orca-so/whirlpools-core";

import { loadPolicy } from "@/econ/policy";
import type { GateFailure } from "@/econ/verdict";
import { hashScope } from "@/lib/hash";
import { PINNED_WHIRLPOOL_PROGRAM_ID } from "@/providers/program-id";
import {
  RpcClient,
  SnapshotUnstableError,
  StaleRpcError,
  type AccountData,
} from "@/providers/rpc";
import { snapshotConsistent, type RawSnapshot } from "@/pipeline/consistency";
import { parseMintAccount, type ParsedMint } from "@/pipeline/import";
import {
  MintStateSchema,
  PoolStateSchema,
  PositionStateSchema,
  type MintState,
  type PoolState,
  type PositionState,
} from "@/schema/receipt";

/** The snapshot target: the already-verified pool/position pair plus its owner. */
export interface SnapshotTarget {
  poolAddress: string;
  positionMint: string;
  /** Verified NFT owner (import, or the demo position's presumed fee payer, DR-1) — recorded, not re-read. */
  owner: string;
}

export interface SnapshotDeps {
  rpc: Pick<RpcClient, "getSlotFinalized" | "getMultipleAccountsSameSlot" | "assertSlotFresh">;
  /** ISO-8601 UTC clock, injectable for deterministic tests. */
  nowUtc?(): string;
}

/** One joined, initialized reward: chain facts in raw units, conversions left to consumers. */
export interface NormalizedSnapshotReward {
  mint: string;
  decimals: number;
  emissionsPerSecondX64: string;
  vaultBalanceRaw: string;
}

export interface NormalizedSnapshotTick {
  tickIndex: number;
  initialized: boolean;
  liquidityNet: string;
  liquidityGross: string;
  feeGrowthOutsideA: string;
  feeGrowthOutsideB: string;
}

export interface NormalizedSnapshotTickArray {
  address: string;
  startTickIndex: number;
  ticks: NormalizedSnapshotTick[];
}

/**
 * Fee-growth facts the §6.3 SDK-refreshed fee quote needs but the receipt
 * schemas deliberately do not carry: the pool's global counters, the
 * position's checkpoints and the reward-update timestamp. They are chain
 * facts of the same consistent pass — stored on the normalized snapshot so
 * the quote surface (Task 37) can recompute owed fees without a second
 * chain read, and replay stays a pure function of the stored snapshot.
 */
export interface NormalizedSnapshotFeeGrowth {
  poolGlobalA: string;
  poolGlobalB: string;
  positionCheckpointA: string;
  positionCheckpointB: string;
  rewardLastUpdatedTimestamp: string;
}

/**
 * §5's normalized snapshot: the receipt-adjacent, canonical-JSON-safe state
 * a run (and its replay) is computed from. `snapshotId` covers exactly the
 * three inputs below — a fresh run with a new `chainSlot` or `dataAsOfUtc`
 * is honestly a new snapshot.
 */
export interface NormalizedSnapshot {
  /** sha256Hex(canonicalJson({ positionMint, chainSlot, dataAsOfUtc })) — new chainSlot or dataAsOfUtc ⇒ new id. */
  snapshotId: string;
  /** When the consistent pass was normalized (never an id input). */
  computedAt: string;
  chainSlot: number;
  /** When the consistent chain read was taken — the id's `dataAsOfUtc`. */
  dataAsOf: string;
  /** The run's USD conversion anchor: the snapshot's computation instant. */
  usdAsOf: string;
  pool: PoolState;
  position: PositionState;
  rewards: NormalizedSnapshotReward[];
  ticks: NormalizedSnapshotTickArray[];
  feeGrowth: NormalizedSnapshotFeeGrowth;
}

export type SnapshotResult =
  | { ok: true; snapshot: NormalizedSnapshot }
  | { ok: false; failure: GateFailure };

type DecodedWhirlpool = Whirlpool;
type DecodedPosition = Position;

/** Everything one raw pass read, plus the decoded views and the comparison projection. */
interface SnapshotPass {
  chainSlot: number;
  dataAsOf: string;
  positionAccountAddress: Address;
  raw: RawSnapshot;
  decodedPool: DecodedWhirlpool;
  decodedPosition: DecodedPosition;
  mints: { a: ParsedMint; b: ParsedMint };
  rewards: NormalizedSnapshotReward[];
  ticks: NormalizedSnapshotTickArray[];
}

type PassOutcome =
  | { ok: true; pass: SnapshotPass }
  | { ok: false; failure: GateFailure };

/** SPL token account amount: mint[32] owner[32] amount u64 LE. */
const TOKEN_ACCOUNT_AMOUNT_OFFSET = 64;

/**
 * The §5 loop: ≤ `snapshotMaxAttempts` raw passes within `snapshotWindowSeconds`,
 * every read at `finalized` commitment and freshness-checked, consecutive passes
 * held to the §6.15 materiality tolerances. Internal retryable states
 * (`STALE_RPC_RETRY`, `SNAPSHOT_CHANGED`) stay here; exhaustion returns the
 * terminal `SNAPSHOT_UNSTABLE`.
 */
export async function takeSnapshot(deps: SnapshotDeps, target: SnapshotTarget): Promise<SnapshotResult> {
  const policy = loadPolicy();
  const nowUtc = deps.nowUtc ?? (() => new Date().toISOString());
  const startedMs = Date.now();
  const windowMs = policy.snapshotWindowSeconds * 1000;
  const positionAccount = (await getPositionAddress(address(target.positionMint)))[0];

  let prev: SnapshotPass | null = null;
  let lastState = "no_consistent_pass";
  let attempts = 0;
  while (attempts < policy.snapshotMaxAttempts) {
    if (Date.now() - startedMs >= windowMs) {
      lastState = "window_exhausted";
      break;
    }
    attempts += 1;
    const dataAsOf = nowUtc();
    let pass: SnapshotPass;
    try {
      const outcome = await readPass(deps, target, positionAccount, dataAsOf);
      if (!outcome.ok) return outcome; // tick_state_unsupported: terminal, never retried into a substitution
      pass = outcome.pass;
    } catch (error) {
      // Node-lag and chunk-consistency states consume the attempt; transport
      // and data-integrity errors are not consistency states — they propagate.
      if (error instanceof StaleRpcError || error instanceof SnapshotUnstableError) {
        lastState = error.message;
        continue;
      }
      throw error;
    }
    if (prev !== null) {
      const verdict = snapshotConsistent(prev.raw, pass.raw, policy);
      if (verdict.ok) {
        return { ok: true, snapshot: normalizeSnapshot(pass, target, nowUtc()) };
      }
      lastState = verdict.code === "STALE_RPC_RETRY" ? "slot_regression" : verdict.reason;
    }
    prev = pass;
  }
  return {
    ok: false,
    failure: {
      code: "SNAPSHOT_UNSTABLE",
      measured: `${lastState} after ${attempts} attempt(s) within ${policy.snapshotWindowSeconds}s window`,
    },
  };
}

/** One raw pass: head read (position + pool) and the same-slot reward/tick join read. */
async function readPass(
  deps: SnapshotDeps,
  target: SnapshotTarget,
  positionAccountAddress: Address,
  dataAsOf: string,
): Promise<PassOutcome> {
  const finalizedHead = await deps.rpc.getSlotFinalized();
  const headRead = await deps.rpc.getMultipleAccountsSameSlot([positionAccountAddress, target.poolAddress]);
  deps.rpc.assertSlotFresh(finalizedHead, headRead.slot);
  const positionAccountData = headRead.accounts[0];
  const poolAccountData = headRead.accounts[1];
  if (positionAccountData === null) {
    throw new Error(`position account ${positionAccountAddress} has no account on chain`);
  }
  if (poolAccountData === null) {
    throw new Error(`whirlpool ${target.poolAddress} has no account on chain`);
  }
  const decodedPool = decodeWhirlpool(asSdkAccount(address(target.poolAddress), poolAccountData)).data;
  const decodedPosition = decodePosition(asSdkAccount(positionAccountAddress, positionAccountData)).data;
  if (decodedPosition.whirlpool !== target.poolAddress) {
    throw new Error(
      `position account ${positionAccountAddress} points at whirlpool ${decodedPosition.whirlpool}, not ${target.poolAddress}`,
    );
  }
  if (decodedPosition.positionMint !== target.positionMint) {
    throw new Error(
      `position account ${positionAccountAddress} carries mint ${decodedPosition.positionMint}, not ${target.positionMint}`,
    );
  }
  if (decodedPool.sqrtPrice <= BigInt(0)) {
    throw new Error(`whirlpool ${target.poolAddress} carries a non-positive sqrtPrice ${decodedPool.sqrtPrice}`);
  }

  // Initialized rewards only: the Whirlpool's reward_infos slots carry just
  // the addresses — the accounts join the consistent snapshot below (§5).
  const activeRewards = decodedPool.rewardInfos.filter((reward) => reward.mint !== DEFAULT_ADDRESS);

  // Required tick arrays: the position's bounds and the current tick's array,
  // deduplicated (they collapse when the range is tight or the price sits in
  // the same array as a bound).
  const tickStarts = [
    ...new Set<number>([
      getTickArrayStartTickIndex(decodedPosition.tickLowerIndex, decodedPool.tickSpacing),
      getTickArrayStartTickIndex(decodedPosition.tickUpperIndex, decodedPool.tickSpacing),
      getTickArrayStartTickIndex(decodedPool.tickCurrentIndex, decodedPool.tickSpacing),
    ]),
  ].sort((a, b) => a - b);
  const tickArrayAddresses = await Promise.all(
    tickStarts.map(
      async (start): Promise<Address> =>
        (await getTickArrayAddress(address(target.poolAddress), start, address(PINNED_WHIRLPOOL_PROGRAM_ID)))[0],
    ),
  );

  // The reward join read is pinned to the head read's context slot so every
  // account of the pass belongs to one consistent snapshot.
  const finalizedJoin = await deps.rpc.getSlotFinalized();
  const joinAddresses: string[] = [
    decodedPool.tokenMintA,
    decodedPool.tokenMintB,
    ...activeRewards.flatMap((reward) => [reward.mint, reward.vault]),
    ...tickArrayAddresses,
  ];
  const joinRead = await deps.rpc.getMultipleAccountsSameSlot(joinAddresses);
  deps.rpc.assertSlotFresh(finalizedJoin, joinRead.slot);
  if (joinRead.slot !== headRead.slot) {
    throw new StaleRpcError(
      `reward join read slot ${joinRead.slot} differs from pool read slot ${headRead.slot} — accounts were not read in one consistent snapshot`,
    );
  }

  const mintAData = joinRead.accounts[0];
  const mintBData = joinRead.accounts[1];
  if (mintAData === null) throw new Error(`mint ${decodedPool.tokenMintA} has no account on chain`);
  if (mintBData === null) throw new Error(`mint ${decodedPool.tokenMintB} has no account on chain`);
  const parsedMintA = parseMintAccount(mintAData.data);
  const parsedMintB = parseMintAccount(mintBData.data);

  const rewards: NormalizedSnapshotReward[] = activeRewards.map((reward, i) => {
    const mintData = joinRead.accounts[2 + i * 2];
    const vaultData = joinRead.accounts[3 + i * 2];
    if (mintData === null) throw new Error(`reward mint ${reward.mint} has no account on chain`);
    if (vaultData === null) throw new Error(`reward vault ${reward.vault} has no account on chain`);
    return {
      mint: reward.mint,
      decimals: parseMintAccount(mintData.data).decimals,
      emissionsPerSecondX64: reward.emissionsPerSecondX64.toString(),
      vaultBalanceRaw: tokenAccountAmount(vaultData.data).toString(),
    };
  });

  const ticks: NormalizedSnapshotTickArray[] = [];
  const tickBase = 2 + activeRewards.length * 2;
  for (let i = 0; i < tickArrayAddresses.length; i++) {
    const tickData = joinRead.accounts[tickBase + i];
    if (tickData === null) {
      // An uninitialized tick array is not evidence of zero liquidity (§5):
      // the run is unsupported rather than substituted with empty ticks.
      return {
        ok: false,
        failure: {
          code: "SNAPSHOT_UNSTABLE",
          measured: `tick_state_unsupported: required tick array ${tickArrayAddresses[i]} is missing on chain`,
        },
      };
    }
    const decodedTickArray = decodeTickArray(asSdkAccount(address(tickArrayAddresses[i]), tickData)).data;
    if (decodedTickArray.startTickIndex !== tickStarts[i]) {
      throw new Error(
        `tick array ${tickArrayAddresses[i]} carries startTickIndex ${decodedTickArray.startTickIndex}, expected ${tickStarts[i]}`,
      );
    }
    ticks.push({
      address: tickArrayAddresses[i],
      startTickIndex: decodedTickArray.startTickIndex,
      ticks: decodedTickArray.ticks.map((tick, j) => ({
        tickIndex: decodedTickArray.startTickIndex + j * decodedPool.tickSpacing,
        initialized: tick.initialized,
        liquidityNet: tick.liquidityNet.toString(),
        liquidityGross: tick.liquidityGross.toString(),
        feeGrowthOutsideA: tick.feeGrowthOutsideA.toString(),
        feeGrowthOutsideB: tick.feeGrowthOutsideB.toString(),
      })),
    });
  }

  return {
    ok: true,
    pass: {
      chainSlot: headRead.slot,
      dataAsOf,
      positionAccountAddress,
      raw: {
        chainSlot: headRead.slot,
        positionBytes: positionAccountData.data,
        positionLiquidity: decodedPosition.liquidity,
        positionLowerTick: decodedPosition.tickLowerIndex,
        positionUpperTick: decodedPosition.tickUpperIndex,
        poolCurrentTick: decodedPool.tickCurrentIndex,
        poolLiquidity: decodedPool.liquidity,
        sqrtPriceX64: decodedPool.sqrtPrice,
        feeGrowthGlobalA: decodedPool.feeGrowthGlobalA,
        feeGrowthGlobalB: decodedPool.feeGrowthGlobalB,
      },
      decodedPool,
      decodedPosition,
      mints: { a: parsedMintA, b: parsedMintB },
      rewards,
      ticks,
    },
  };
}

/** The §5 normalized snapshot of the final consistent pass. */
function normalizeSnapshot(pass: SnapshotPass, target: SnapshotTarget, computedAt: string): NormalizedSnapshot {
  const snapshotId = hashScope({
    positionMint: target.positionMint,
    chainSlot: pass.chainSlot,
    dataAsOfUtc: pass.dataAsOf,
  });
  const pool = PoolStateSchema.parse({
    address: target.poolAddress,
    dexId: "orca",
    feeRateHundredthsBp: pass.decodedPool.feeRate,
    protocolFeeRateBp: pass.decodedPool.protocolFeeRate,
    tickSpacing: pass.decodedPool.tickSpacing,
    sqrtPriceX64: pass.decodedPool.sqrtPrice.toString(),
    currentTick: pass.decodedPool.tickCurrentIndex,
    liquidityPool: pass.decodedPool.liquidity.toString(),
    feeTierIndex: u16OfSeed(pass.decodedPool.feeTierIndexSeed),
    // Reachable only past the import-time adaptive-fee screen: every pool a
    // snapshot normalizes is fixed-fee (§10.2).
    isFixedFee: true,
    mints: {
      a: mintStateOf(pass.decodedPool.tokenMintA, pass.mints.a),
      b: mintStateOf(pass.decodedPool.tokenMintB, pass.mints.b),
    },
    lowerTick: pass.decodedPosition.tickLowerIndex,
    upperTick: pass.decodedPosition.tickUpperIndex,
  });
  const position = PositionStateSchema.parse({
    mint: target.positionMint,
    positionAccount: pass.positionAccountAddress,
    owner: target.owner,
    lowerTick: pass.decodedPosition.tickLowerIndex,
    upperTick: pass.decodedPosition.tickUpperIndex,
    liquidityL: pass.decodedPosition.liquidity.toString(),
    feeOwedA: pass.decodedPosition.feeOwedA.toString(),
    feeOwedB: pass.decodedPosition.feeOwedB.toString(),
    // Whirlpool position accounts carry no opening timestamp: null blocks
    // original-deposit HODL while current-composition stays evaluable (§6.13).
    openingTimeUtc: null,
  });
  return {
    snapshotId,
    computedAt,
    chainSlot: pass.chainSlot,
    dataAsOf: pass.dataAsOf,
    usdAsOf: computedAt,
    pool,
    position,
    rewards: pass.rewards,
    ticks: pass.ticks,
    feeGrowth: {
      poolGlobalA: pass.decodedPool.feeGrowthGlobalA.toString(),
      poolGlobalB: pass.decodedPool.feeGrowthGlobalB.toString(),
      positionCheckpointA: pass.decodedPosition.feeGrowthCheckpointA.toString(),
      positionCheckpointB: pass.decodedPosition.feeGrowthCheckpointB.toString(),
      rewardLastUpdatedTimestamp: pass.decodedPool.rewardLastUpdatedTimestamp.toString(),
    },
  };
}

/** u16 PDA seed (`feeTierIndexSeed`) decoded little-endian, as import decodes it. */
function u16OfSeed(seed: ReadonlyUint8Array): number {
  return seed[0] | (seed[1] << 8);
}

function mintStateOf(mintAddress: string, parsed: ParsedMint): MintState {
  return MintStateSchema.parse({
    address: mintAddress,
    decimals: parsed.decimals,
    freezeAuthority: parsed.freezeAuthority,
  });
}

/** SPL token account amount (u64 LE at offset 64); a short account is a chain defect. */
function tokenAccountAmount(data: Uint8Array): bigint {
  if (data.length < TOKEN_ACCOUNT_AMOUNT_OFFSET + 8) {
    throw new Error(`token account is ${data.length} bytes, too short for the SPL layout`);
  }
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(
    TOKEN_ACCOUNT_AMOUNT_OFFSET,
    true,
  );
}

/**
 * Decode-only carrier for the SDK account decoders — only `data` (and the
 * program address, for typing) is read; lamports and space are not fetched
 * by the RPC adapter and are never surfaced as chain facts.
 */
function asSdkAccount(accountAddress: Address, account: AccountData): EncodedAccount {
  return {
    address: accountAddress,
    data: account.data,
    executable: false,
    lamports: lamports(BigInt(0)),
    programAddress: address(account.owner),
    space: BigInt(account.data.length),
  };
}
