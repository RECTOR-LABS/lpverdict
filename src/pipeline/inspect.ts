/**
 * Inspection simulation (SPEC-BE §5/§6.14/§11; Task 38): the runtime's single
 * `simulateTransaction`. `runInspection` re-reads the stored snapshot's world,
 * builds the stored verdict's `inspectTarget` instructions with the pinned
 * Whirlpools SDK, simulates them once against the current chain state, and
 * persists the inspect receipt — one inspection per snapshot, the server
 * selects the target, and nothing is ever sent (no broadcast call site
 * exists in this module; Task 40's checker pins it).
 *
 * Stability contract (§5): before simulation the pipeline re-snapshots and
 * requires the re-read to match the stored snapshot — the position state
 * exactly (byte equality at the store's canonical representation; every
 * decoded field), and pool price/liquidity/fee-growth within the §6.15
 * materiality tolerances (`snapshotConsistent`'s exact ratified arithmetic,
 * its byte check vacuous here because the stored payload is the normalized
 * projection, not raw bytes — the position check above is the byte-equality
 * anchor). Every mismatch consumes a bounded attempt; exhaustion returns the
 * terminal `SNAPSHOT_UNSTABLE`, and the internal retryable states stay here.
 *
 * Evidence contract: the simulation's token deltas are parsed from the
 * amount-bearing canonical log lines (`Program log: TOKEN_DELTA <mint>
 * <deltaRaw>` / `Program log: FEE_LAMPORTS <lamports>`); plain program logs
 * carry no amounts, so absence of delta lines is not a contradiction — only
 * a parsed delta disagreeing with the SDK quote (beyond one raw base-unit)
 * discards the candidate receipt and re-snapshots (bounded). The fee is
 * cross-checked against `getFeeForMessage`: disagreement is a chain defect
 * (throw), a null estimate is recorded in the receipt's logs, and a fee that
 * has no source at all is never booked as zero.
 *
 * Action scope (§6.14): EXIT/REBALANCE simulate the full move-out sequence
 * (decrease + collect fees + collect rewards + close); REDUCE simulates the
 * policy-selected fraction without the close. A rebalance's re-deploy half
 * is the ratified quote economics (center grid), not a chain-executable step
 * this runtime may build — opening a position requires inventing a fresh
 * position mint, and the inspection runtime carries no key material.
 */

import {
  address,
  appendTransactionMessageInstructions,
  assertIsBlockhash,
  compileTransactionMessage,
  createNoopSigner,
  createTransactionMessage,
  getBase64Decoder,
  getCompiledTransactionMessageEncoder,
  getProgramDerivedAddress,
  getAddressEncoder,
  getTransactionCodec,
  lamports,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type EncodedAccount,
  type Instruction,
  type TransactionMessageBytes,
} from "@solana/kit";
import { DEFAULT_ADDRESS } from "@orca-so/whirlpools";
import {
  decodeWhirlpool,
  getClosePositionInstruction,
  getCollectFeesInstruction,
  getCollectRewardInstruction,
  getDecreaseLiquidityInstruction,
  getTickArrayAddress,
  type Whirlpool,
} from "@orca-so/whirlpools-client";
import { getTickArrayStartTickIndex, isPositionInRange } from "@orca-so/whirlpools-core";
import { z } from "zod";

import { loadPolicy, policyNumberAsDec } from "@/econ/policy";
import { cmpDec } from "@/econ/units";
import { otherLiquidity, postActionShare } from "@/econ/share";
import { failureWithNext, MODEL_VERSION } from "@/econ/verdict";
import { loadWalletModeConfig } from "@/pipeline/arms";
import { snapshotConsistent, type RawSnapshot } from "@/pipeline/consistency";
import type { Deps } from "@/pipeline/deps";
import { takeSnapshot, type NormalizedSnapshot } from "@/pipeline/snapshot";
import { collectFeesQuote, decreaseLiquidityQuote, type CollectFees, type DecreaseQuote } from "@/providers/orca-quotes";
import { PINNED_WHIRLPOOL_PROGRAM_ID } from "@/providers/program-id";
import type { RpcClient } from "@/providers/rpc";
import { hashScope } from "@/lib/hash";
import { canonicalJson, type JsonValue } from "@/lib/canonical";
import {
  InspectReceiptSchema,
  PoolStateSchema,
  PositionStateSchema,
  VerdictReceiptSchema,
  type Action,
  type InspectReceipt,
  type InspectRejected,
  type TypedFailure,
} from "@/schema/receipt";

/** SPL Token classic program and its associated-token derivation program. */
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/* ───────────────────────── stored state (§4/§5) ───────────────────────── */

/** The stored snapshot fields the stability re-read is held against. */
const StoredSnapshotStateSchema = z.object({
  snapshot: z.object({
    snapshotId: z.string(),
    chainSlot: z.number().int(),
    pool: PoolStateSchema,
    position: PositionStateSchema,
    feeGrowth: z.object({
      poolGlobalA: z.string(),
      poolGlobalB: z.string(),
      positionCheckpointA: z.string(),
      positionCheckpointB: z.string(),
      rewardLastUpdatedTimestamp: z.string(),
    }),
  }),
});

type StoredSnapshotState = z.infer<typeof StoredSnapshotStateSchema>;

/* ───────────────────────── the log parser ───────────────────────── */

export interface ParsedSimulation {
  /** The canonical fee line's lamports, or null when the logs carry none. */
  feeLamports: string | null;
  /** Per-mint aggregated raw deltas in first-seen order. */
  tokenDeltas: { mint: string; deltaRaw: string }[];
}

const TOKEN_DELTA_LINE = /^Program log: TOKEN_DELTA (\S+) (-?\d+)$/;
const FEE_LAMPORTS_LINE = /^Program log: FEE_LAMPORTS (\d+)$/;

/**
 * Parses the amount-bearing canonical lines out of simulation output; every
 * other line (program invokes, instructions, success markers) is ignored.
 * Repeated mint lines aggregate; the fee line reads once, first wins.
 */
export function parseSimulateLogs(logs: string[]): ParsedSimulation {
  const deltas = new Map<string, bigint>();
  let feeLamports: string | null = null;
  for (const line of logs) {
    const delta = TOKEN_DELTA_LINE.exec(line);
    if (delta !== null) {
      const [, mint, amount] = delta;
      const previous = deltas.get(mint) ?? BigInt(0);
      deltas.set(mint, previous + BigInt(amount));
      continue;
    }
    const fee = FEE_LAMPORTS_LINE.exec(line);
    if (fee !== null && feeLamports === null) {
      feeLamports = fee[1];
    }
  }
  return {
    feeLamports,
    tokenDeltas: [...deltas.entries()].map(([mint, raw]) => ({ mint, deltaRaw: raw.toString() })),
  };
}

/* ───────────────────────── stability re-read (§5/§6.15) ───────────────────────── */

/**
 * The materiality projection `snapshotConsistent` compares, built from a
 * normalized snapshot. `positionBytes` is fed empty on both sides by this
 * module's callers: the stored payload carries the normalized position, not
 * raw bytes, so the byte check runs vacuously and exact position equality is
 * enforced by `reReadDrift`'s field comparison instead.
 */
function normalizedProjection(
  chainSlot: number,
  snapshot: { pool: NormalizedSnapshot["pool"]; position: NormalizedSnapshot["position"]; feeGrowth: NormalizedSnapshot["feeGrowth"] },
): RawSnapshot {
  return {
    chainSlot,
    positionBytes: new Uint8Array(0),
    positionLiquidity: BigInt(snapshot.position.liquidityL),
    positionLowerTick: snapshot.position.lowerTick,
    positionUpperTick: snapshot.position.upperTick,
    poolCurrentTick: snapshot.pool.currentTick,
    poolLiquidity: BigInt(snapshot.pool.liquidityPool),
    sqrtPriceX64: BigInt(snapshot.pool.sqrtPriceX64),
    feeGrowthGlobalA: BigInt(snapshot.feeGrowth.poolGlobalA),
    feeGrowthGlobalB: BigInt(snapshot.feeGrowth.poolGlobalB),
  };
}

/**
 * The fresh re-read against the stored snapshot: every position field must
 * match exactly, and the pool materiality (price ≤ 10bps, L_other ≤ 2%,
 * fee-growth ≤ 1%) must hold per §6.15. Returns null when stable, else the
 * drift reason that consumed the attempt.
 */
function reReadDrift(stored: StoredSnapshotState["snapshot"], fresh: NormalizedSnapshot): string | null {
  const p = stored.position;
  const fields: [string, unknown][] = [
    ["mint", p.mint],
    ["positionAccount", p.positionAccount],
    ["owner", p.owner],
    ["lowerTick", p.lowerTick],
    ["upperTick", p.upperTick],
    ["liquidityL", p.liquidityL],
    ["feeOwedA", p.feeOwedA],
    ["feeOwedB", p.feeOwedB],
    ["openingTimeUtc", p.openingTimeUtc],
  ];
  for (const [name, value] of fields) {
    if (fresh.position[name as keyof typeof fresh.position] !== value) {
      return `position_state_changed:${name}`;
    }
  }
  const verdict = snapshotConsistent(
    normalizedProjection(stored.chainSlot, stored),
    normalizedProjection(fresh.chainSlot, fresh),
  );
  return verdict.ok ? null : verdict.reason;
}

/**
 * The smallest ratified fraction that brings the active share back within
 * the §6.10 block threshold (the largest when none suffices) — the exact
 * rule `buildArmEconomics` applies to the REDUCE arm (arms.ts), through the
 * same exported `postActionShare`/`otherLiquidity` helpers (§6.5: six
 * fractional digits, half-up, the zero-total `"0"` guard), so the inspection
 * simulates the same reduction the verdict modeled, bit-identical at the
 * rounding band and on the degenerate all-zero pool. Exported as the parity
 * seam the boundary test asserts against.
 */
export function policyReduceFraction(fresh: NormalizedSnapshot): number {
  const policy = loadPolicy();
  const inRange = isPositionInRange(
    BigInt(fresh.pool.sqrtPriceX64),
    fresh.position.lowerTick,
    fresh.position.upperTick,
  );
  const liquidity = BigInt(fresh.position.liquidityL);
  const positionIfActive = inRange ? liquidity : BigInt(0);
  const otherL = otherLiquidity(BigInt(fresh.pool.liquidityPool), positionIfActive);
  const fractions = policy.reduceFractions;
  const sufficient = fractions.find(
    (fraction) =>
      fraction < 1 &&
      cmpDec(
        postActionShare((liquidity * BigInt(Math.round(fraction * 100))) / BigInt(100), otherL, inRange),
        policyNumberAsDec(policy.maxActiveLiquidityShareBlock),
      ) <= 0,
  );
  return sufficient ?? Math.max(...fractions);
}

/* ───────────────────────── chain reads for instruction metas ───────────────────────── */

/** Decode-only carrier for the SDK decoders — no lamports/space are fetched or surfaced. */
function asSdkAccount(accountAddress: string, account: { data: Uint8Array; owner: string }): EncodedAccount {
  return {
    address: address(accountAddress),
    data: account.data,
    executable: false,
    lamports: lamports(BigInt(0)),
    programAddress: address(account.owner),
    space: BigInt(account.data.length),
  };
}

/** A wallet's associated token account for one mint under the classic program. */
async function associatedTokenAddress(wallet: string, mint: string): Promise<Address> {
  const encoder = getAddressEncoder();
  return (
    await getProgramDerivedAddress({
      seeds: [encoder.encode(address(wallet)), encoder.encode(address(TOKEN_PROGRAM_ID)), encoder.encode(address(mint))],
      programAddress: address(ASSOCIATED_TOKEN_PROGRAM_ID),
    })
  )[0];
}

/**
 * The pool's vault addresses plus its active rewards — chain facts the
 * normalized snapshot deliberately does not carry. One finalized, freshness-
 * checked pool read; addresses are slot-independent, and a missing pool is a
 * chain defect that throws.
 */
async function readPoolVaults(rpc: RpcClient, poolAddress: string): Promise<Whirlpool> {
  const finalized = await rpc.getSlotFinalized();
  const read = await rpc.getMultipleAccountsSameSlot([poolAddress]);
  rpc.assertSlotFresh(finalized, read.slot);
  const data = read.accounts[0];
  if (data === null) {
    throw new Error(`whirlpool ${poolAddress} has no account on chain`);
  }
  return decodeWhirlpool(asSdkAccount(poolAddress, data)).data;
}

/* ───────────────────────── the action's instructions ───────────────────────── */

/**
 * Builds the target action's Whirlpools instructions from the fresh
 * consistent snapshot: decrease (+ collect fees + active rewards; + close
 * for the full-move actions). The authority is a no-op signer over the
 * position owner — the inspection never signs (§11).
 */
async function buildActionInstructions(
  action: Action,
  fresh: NormalizedSnapshot,
  pool: Whirlpool,
  owner: string,
): Promise<Instruction[]> {
  const authority = createNoopSigner(address(owner));
  const poolAddress = fresh.pool.address;
  const positionAddress = fresh.position.positionAccount;
  const tickSpacing = fresh.pool.tickSpacing;
  const tickArrayLower = (
    await getTickArrayAddress(
      address(poolAddress),
      getTickArrayStartTickIndex(fresh.position.lowerTick, tickSpacing),
      address(PINNED_WHIRLPOOL_PROGRAM_ID),
    )
  )[0];
  const tickArrayUpper = (
    await getTickArrayAddress(
      address(poolAddress),
      getTickArrayStartTickIndex(fresh.position.upperTick, tickSpacing),
      address(PINNED_WHIRLPOOL_PROGRAM_ID),
    )
  )[0];

  const quoteDeps = { snapshot: fresh };
  const fraction = action === "REDUCE" ? policyReduceFraction(fresh) : 1;
  const decrease = decreaseLiquidityQuote(quoteDeps, fresh, fraction);
  const slippageToleranceBps = BigInt(loadPolicy().slippageToleranceBps);
  const minAfterSlippage = (amount: bigint): bigint => (amount * (BigInt(10_000) - slippageToleranceBps)) / BigInt(10_000);

  const positionTokenAccount = await associatedTokenAddress(owner, fresh.position.mint);
  const tokenOwnerAccountA = await associatedTokenAddress(owner, fresh.pool.mints.a.address);
  const tokenOwnerAccountB = await associatedTokenAddress(owner, fresh.pool.mints.b.address);

  const instructions: Instruction[] = [
    getDecreaseLiquidityInstruction({
      whirlpool: address(poolAddress),
      positionAuthority: authority,
      position: address(positionAddress),
      positionTokenAccount: address(positionTokenAccount),
      tokenOwnerAccountA: address(tokenOwnerAccountA),
      tokenOwnerAccountB: address(tokenOwnerAccountB),
      tokenVaultA: pool.tokenVaultA,
      tokenVaultB: pool.tokenVaultB,
      tickArrayLower,
      tickArrayUpper,
      liquidityAmount: (BigInt(fresh.position.liquidityL) * BigInt(Math.round(fraction * 100))) / BigInt(100),
      tokenMinA: minAfterSlippage(decrease.withdrawnA),
      tokenMinB: minAfterSlippage(decrease.withdrawnB),
    }),
    getCollectFeesInstruction({
      whirlpool: address(poolAddress),
      positionAuthority: authority,
      position: address(positionAddress),
      positionTokenAccount: address(positionTokenAccount),
      tokenOwnerAccountA: address(tokenOwnerAccountA),
      tokenOwnerAccountB: address(tokenOwnerAccountB),
      tokenVaultA: pool.tokenVaultA,
      tokenVaultB: pool.tokenVaultB,
    }),
  ];
  for (const [rewardIndex, reward] of pool.rewardInfos.entries()) {
    if (reward.mint === DEFAULT_ADDRESS) continue;
    instructions.push(
      getCollectRewardInstruction({
        whirlpool: address(poolAddress),
        positionAuthority: authority,
        position: address(positionAddress),
        positionTokenAccount: address(positionTokenAccount),
        rewardOwnerAccount: await associatedTokenAddress(owner, reward.mint),
        rewardVault: reward.vault,
        rewardIndex,
      }),
    );
  }
  if (action === "EXIT" || action === "REBALANCE") {
    instructions.push(
      getClosePositionInstruction({
        positionAuthority: authority,
        receiver: address(owner),
        position: address(positionAddress),
        positionMint: address(fresh.position.mint),
        positionTokenAccount: address(positionTokenAccount),
      }),
    );
  }
  return instructions;
}

/**
 * The expected raw deltas the simulated evidence must not contradict: the
 * decrease quote plus the SDK-refreshed fees per side. Reward collections
 * add unmodeled mints, which the comparison deliberately ignores (absence
 * of evidence is not contradiction; extra mints are additive, unmodeled).
 */
function expectedDeltas(
  decrease: DecreaseQuote,
  fees: CollectFees,
  mints: { a: string; b: string },
): { mint: string; raw: bigint }[] {
  return [
    { mint: mints.a, raw: decrease.withdrawnA + fees.feeOwedA },
    { mint: mints.b, raw: decrease.withdrawnB + fees.feeOwedB },
  ];
}

/** A parsed delta contradicting the quote beyond one raw base-unit is drift evidence. */
function simulatedDeltasContradict(
  expected: { mint: string; raw: bigint }[],
  parsed: ParsedSimulation,
): string | null {
  for (const side of expected) {
    const line = parsed.tokenDeltas.find((delta) => delta.mint === side.mint);
    if (line === undefined) continue;
    const simulated = BigInt(line.deltaRaw);
    const difference = simulated > side.raw ? simulated - side.raw : side.raw - simulated;
    if (difference > BigInt(1)) {
      return `simulated_delta_mismatch:${side.mint}`;
    }
  }
  return null;
}

/* ───────────────────────── the run ───────────────────────── */

/**
 * The single inspection of one snapshot (Task 38): rejected when already
 * run, rejected when the advisory action disagrees with the stored verdict's
 * `inspectTarget`, else the bounded re-read/simulate loop above — receipt or
 * typed failure, never a recommendation, and the stored verdict untouched.
 */
export async function runInspection(
  snapshotId: string,
  requestedAction: Action | null,
  deps: Deps,
): Promise<InspectReceipt | TypedFailure | InspectRejected> {
  if (await deps.store.hasReceipt(snapshotId, "inspect")) {
    return { code: "INSPECT_ALREADY_RUN", snapshotId };
  }
  const storedRow = await deps.store.getSnapshot(snapshotId);
  if (storedRow === null) {
    throw new Error(`no snapshot stored for ${snapshotId}`);
  }
  const verdictRow = await deps.store.getReceipt(snapshotId, "verdict");
  if (verdictRow === null) {
    throw new Error(`no verdict receipt stored for ${snapshotId}`);
  }
  const verdict = VerdictReceiptSchema.parse(JSON.parse(verdictRow.payload));
  const stored = StoredSnapshotStateSchema.parse(JSON.parse(storedRow.payload)).snapshot;
  const target = verdict.inspectTarget;
  if (requestedAction !== null && requestedAction !== target) {
    return { code: "INSPECT_TARGET_MISMATCH", snapshotId, expected: target };
  }

  // ADR-7/DR-1: the NFT owner is the presumed fee payer. The alternative
  // wallet mode implies a funded signing wallet — out of scope (DR-2).
  const walletMode = loadWalletModeConfig().mode;
  if (walletMode !== "third_party_owner_as_fee_payer") {
    throw new Error(`inspection requires the owner-as-fee-payer wallet mode (ADR-7), configured mode is ${walletMode}`);
  }

  const policy = loadPolicy();
  const reReadTarget = {
    poolAddress: stored.pool.address,
    positionMint: stored.position.mint,
    owner: stored.position.owner,
  };
  const startedMs = Date.now();
  const windowMs = policy.snapshotWindowSeconds * 1000;
  let fresh: NormalizedSnapshot | null = null;
  let lastState = "no_stable_re-read";
  let attempts = 0;

  while (attempts < policy.snapshotMaxAttempts) {
    if (Date.now() - startedMs >= windowMs) {
      lastState = "window_exhausted";
      break;
    }
    attempts += 1;

    const attempt = await takeSnapshot({ rpc: deps.rpc, nowUtc: deps.nowUtc }, reReadTarget);
    if (!attempt.ok) {
      // §5's own loop exhausted: surface its instability with the §5.2 `next` sentence.
      return failureWithNext(attempt.failure.code, attempt.failure.measured, attempt.failure.threshold);
    }
    const drift = reReadDrift(stored, attempt.snapshot);
    if (drift !== null) {
      lastState = drift;
      continue;
    }
    fresh = attempt.snapshot;

    const pool = await readPoolVaults(deps.rpc, reReadTarget.poolAddress);
    const owner = fresh.position.owner;
    const instructions = await buildActionInstructions(target, fresh, pool, owner);

    const blockhash = await deps.rpc.getLatestBlockhash();
    if (blockhash === null) {
      throw new Error("no blockhash lifetime available for the inspection simulation");
    }
    const lifetime = blockhash.blockhash;
    assertIsBlockhash(lifetime);
    const message = setTransactionMessageLifetimeUsingBlockhash(
      { blockhash: lifetime, lastValidBlockHeight: blockhash.lastValidBlockHeight },
      setTransactionMessageFeePayer(address(owner), createTransactionMessage({ version: 0 })),
    );
    const compiled = appendTransactionMessageInstructions(instructions, message);
    const messageBytes = getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(compiled));

    // The fee cross-check reads the compiled message; the simulation reads
    // the unsigned transaction wire (§11: sigVerify=false at the client).
    const estimate = await deps.rpc.getFeeForMessage(getBase64Decoder().decode(messageBytes));
    // Unsigned wire: one null signature slot for the fee payer — the runtime
    // skips verification (sigVerify=false) and replaces the lifetime.
    const signatures: Record<Address, null> = { [address(owner)]: null };
    const txBase64 = getBase64Decoder().decode(
      getTransactionCodec().encode({ messageBytes: messageBytes as TransactionMessageBytes, signatures }),
    );
    const simulation = await deps.rpc.simulateTransaction(txBase64);
    const parsed = parseSimulateLogs(simulation.logs);

    const logs = [...simulation.logs];
    let feeLamports: string;
    if (parsed.feeLamports !== null && estimate !== null) {
      if (BigInt(parsed.feeLamports) !== estimate.lamports) {
        throw new Error(
          `fee cross-check failed: simulation logs report ${parsed.feeLamports} lamports, getFeeForMessage estimates ${estimate.lamports}`,
        );
      }
      feeLamports = parsed.feeLamports;
    } else if (parsed.feeLamports !== null) {
      feeLamports = parsed.feeLamports;
      logs.push("[inspect] fee estimate unavailable (getFeeForMessage returned null); fee booked from simulation logs");
    } else if (estimate !== null) {
      feeLamports = estimate.lamports.toString();
    } else {
      throw new Error(
        "fee unavailable: simulation logs carry no fee line and getFeeForMessage returned null — refusing to book a fabricated zero",
      );
    }

    const fees = collectFeesQuote({ snapshot: fresh }, fresh);
    const fraction = target === "REDUCE" ? policyReduceFraction(fresh) : 1;
    const decrease = decreaseLiquidityQuote({ snapshot: fresh }, fresh, fraction);
    const contradiction = simulatedDeltasContradict(
      expectedDeltas(decrease, fees, { a: fresh.pool.mints.a.address, b: fresh.pool.mints.b.address }),
      parsed,
    );
    if (contradiction !== null) {
      // The candidate receipt is discarded; the loop re-snapshots (bounded).
      fresh = null;
      lastState = contradiction;
      continue;
    }

    const receiptFields = {
      snapshotId,
      action: target,
      slot: fresh.chainSlot,
      logs,
      unitsConsumed: simulation.unitsConsumed,
      feeLamports,
      tokenDeltas: parsed.tokenDeltas,
    };
    const inspectReceiptHash = hashScope({ ...receiptFields, modelVersion: MODEL_VERSION });
    const receipt = InspectReceiptSchema.parse({ ...receiptFields, inspectReceiptHash });
    await deps.store.putReceipt(
      snapshotId,
      "inspect",
      inspectReceiptHash,
      canonicalJson(receipt as unknown as JsonValue),
    );
    return receipt;
  }

  return failureWithNext(
    "SNAPSHOT_UNSTABLE",
    `${lastState} after ${attempts} attempt(s) within ${policy.snapshotWindowSeconds}s window`,
  );
}
