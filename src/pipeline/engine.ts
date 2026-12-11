/**
 * The verdict engine (SPEC-BE §2→§8; Task 37): one `computeVerdict` run
 * assembles discovery (demo) or import (mint), the consistent §5 snapshot,
 * the market data, the four arms, the paired scenario cells, the §6.14
 * verdict and the persisted receipt — every gate failure a typed failure
 * (§8.1 class ii, no verdict), every import rejection a typed rejection
 * (§8.1 class i).
 *
 * Replay contract (§4): the receipt is computed from the snapshot's
 * normalized state, and the snapshot row stores the full evaluation state
 * so `recomputeHashes` re-DERIVES both hashes from the stored payload —
 * never by echoing the stored row. `replayVerdict` validates the stored
 * hashes against the re-derivation and returns the stored receipt.
 *
 * Error contract (the engine's throw-wrapping pin, carried from the T27
 * review): gate failures, rejections and the discovery walk's unsupported
 * outcome are typed §8.1 values; chain-level decode/linkage defects and
 * transport failures THROW (routes map them to 5xx) — nothing is ever
 * patched into a verdict-shaped value.
 */

import {
  address,
  compileTransactionMessage,
  lamports,
  createTransactionMessage,
  assertIsBlockhash,
  getBase64Decoder,
  getCompiledTransactionMessageEncoder,
  setTransactionMessageFeePayer,
  type EncodedAccount,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { decodePosition, decodeWhirlpool, getPositionAddress, type Whirlpool } from "@orca-so/whirlpools-client";
import { isPositionInRange } from "@orca-so/whirlpools-core";
import { z } from "zod";

import { hodlValue, ilAndPct, passiveValue } from "@/econ/baselines";
import { lpFeeFraction, solToB } from "@/econ/fees";
import { loadCaps, p95NearestRank, type Day1Caps } from "@/econ/thresholds";
import { positionAmounts } from "@/econ/position";
import { rewardModelingStates, rewardValuations, type RewardState, type RewardValuation } from "@/econ/rewards";
import {
  addDec,
  adjustDecimals,
  cmpDec,
  divDec,
  decFractionToPercent,
  mulDec,
  priceToSqrtPriceX64,
  sqrtPriceX64ToPrice,
  humanTickPriceOf,
  type Dec,
} from "@/econ/units";
import { buildPairedCells, type IncomeInputs } from "@/econ/scenarios";
import {
  checkThresholds,
  decideVerdict,
  evaluateGateFailures,
  evaluationScope,
  failureWithNext,
  MODEL_VERSION,
  verdictScope,
  type GateFailure,
  type VerdictPolicyInput,
} from "@/econ/verdict";
import { deterministicCandidate, type CandidateSelection, type DiscoveryDeps, type DiscoveredPosition, type PoolRanking } from "@/pipeline/discovery";
import { importPosition, parseMintAccount, parseTokenAccount, REBALANCE_COMPUTE_UNIT_BUDGET, unsupportedOf, type FeePayerPreflight } from "@/pipeline/import";
import { loadMarketData, type MarketData } from "@/pipeline/market";
import {
  buildArmEconomics,
  defaultExcludedComponents,
  lvrStateFor,
  loadLvrModeConfig,
  loadWalletModeConfig,
  perArmReasons,
  policyDecisionFor,
  replaceRemovedRebalance,
  type FeeEstimates,
} from "@/pipeline/arms";

import { takeSnapshot, type NormalizedSnapshot } from "@/pipeline/snapshot";
import { collectFeesQuote, closeQuote } from "@/providers/orca-quotes";
import type { CoinGeckoClient, CoinGeckoQuota } from "@/providers/coingecko";
import type { RpcClient } from "@/providers/rpc";
import type { Deps } from "@/pipeline/deps";
import { hashScope } from "@/lib/hash";
import { canonicalJson, type JsonValue } from "@/lib/canonical";
import {
  BaselinesSchema,
  ScenarioCellSchema,
  VerdictOutcome,
  VerdictReceiptSchema,
  type RewardModelingState,
  type Action,
  type ArmEconomics,
  type DiscoveryRecord,
  type SourceManifest,
  type TypedFailure,
  type VerdictReceipt,
  type VerdictResponse,
} from "@/schema/receipt";
import type { SnapshotStore } from "@/storage/store";

/* ───────────────────────── run input ───────────────────────── */

export interface VerdictRequest {
  /** A pasted position NFT mint (import mode). */
  positionMint?: string;
  /** Run the deterministic demo discovery walk (§2). */
  demo?: boolean;
  /** Assumption overrides — narrow the stress cross-product and enter the hash scope. */
  overrides?: { volumeQ?: "0.25" | "0.50" | "0.75"; costLevel?: "low" | "base" | "high" };
}

/* ───────────────────────── source telemetry (§7.2/§9.3) ───────────────────────── */

/** One recorded provider read, as the manifest groups them. */
export type SourceRead =
  | { kind: "cg"; endpoint: string; params: Record<string, string>; fetchedAtUtc: string }
  | {
      kind: "rpc";
      method: string;
      /** The read's context slot; `null` when the read's result carries no slot. */
      contextSlot: number | null;
      fetchedAtUtc: string;
    }
  | { kind: "quota"; remaining: string | null; fetchedAtUtc: string };

/** The provider surface the engine consumes from the CoinGecko client. */
interface RecordingCg {
  get<T>(endpoint: string, params?: Record<string, string>): Promise<T>;
  paginate<T>(endpoint: string, params?: Record<string, string>, opts?: { maxPages?: number }): Promise<T[]>;
  quota(): Promise<CoinGeckoQuota>;
}

/** Wraps the CoinGecko client so every read is recorded for the manifest. */
function recordingCg(cg: CoinGeckoClient, reads: SourceRead[], nowUtc: () => string): RecordingCg {
  const record = (endpoint: string, params: Record<string, string> | undefined, fetchedAtUtc: string): void => {
    reads.push({ kind: "cg", endpoint, params: params ?? {}, fetchedAtUtc });
  };
  return {
    get: async <T>(endpoint: string, params?: Record<string, string>): Promise<T> => {
      const fetchedAtUtc = nowUtc();
      const value = await cg.get<T>(endpoint, params);
      record(endpoint, params, fetchedAtUtc);
      return value;
    },
    paginate: async <T>(endpoint: string, params?: Record<string, string>, opts?: { maxPages?: number }): Promise<T[]> => {
      const fetchedAtUtc = nowUtc();
      const value = await cg.paginate<T>(endpoint, params, opts);
      record(endpoint, params, fetchedAtUtc);
      return value;
    },
    quota: async (): Promise<CoinGeckoQuota> => {
      const fetchedAtUtc = nowUtc();
      const quota = await cg.quota();
      reads.push({
        kind: "quota",
        remaining: quota.remainingCalls > 0 ? String(quota.remainingCalls) : null,
        fetchedAtUtc,
      });
      return quota;
    },
  };
}

/** The result shape that carries an RPC context slot. */
interface Slotted {
  slot: number;
}

/**
 * The context slot a recorded read reported: the read's own slot when the
 * result shape carries one, `null` for slot-less reads — a fabricated `0`
 * would invent a slot that never existed (never-invent).
 */
function contextSlotOf(result: unknown): number | null {
  if (typeof result === "number") return result;
  if (typeof result === "object" && result !== null && "slot" in result) {
    const slot = (result as Slotted).slot;
    if (typeof slot === "number") return slot;
  }
  return null;
}

/**
 * Wraps the RPC client so every public read is recorded with its context
 * slot for the manifest. The proxy forwards to the client unchanged —
 * internal chunk reads stay inside the client, and the manifest records
 * the logical read, never the transport chunks.
 */
function recordingRpc(rpc: RpcClient, reads: SourceRead[], nowUtc: () => string): RpcClient {
  return new Proxy(rpc, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== "function") return value;
      const call = value as (...args: unknown[]) => unknown;
      if (prop === "assertSlotFresh") {
        return call.bind(target);
      }
      return async (...args: unknown[]): Promise<unknown> => {
        const fetchedAtUtc = nowUtc();
        const result = await call.apply(target, args);
        reads.push({ kind: "rpc", method: String(prop), contextSlot: contextSlotOf(result), fetchedAtUtc });
        return result;
      };
    },
  }) as RpcClient;
}

/**
 * The §9.3/§10 evidence manifest (SPEC-BE §7.2, §10): endpoints with fetch
 * instants, RPC reads with context slots, quota start/end, attribution —
 * and no secrets, ever (only endpoints, slots and timestamps serialize).
 */
export function buildSourceManifest(reads: SourceRead[]): SourceManifest {
  const endpoints = reads
    .filter((read): read is Extract<SourceRead, { kind: "cg" }> => read.kind === "cg")
    .map((read) => ({
      endpoint: read.endpoint,
      params: read.params,
      fetchedAtUtc: read.fetchedAtUtc,
    }));
  const rpcReads = reads
    .filter((read): read is Extract<SourceRead, { kind: "rpc" }> => read.kind === "rpc")
    .map((read) => ({
      method: read.method,
      contextSlot: read.contextSlot,
      fetchedAtUtc: read.fetchedAtUtc,
    }));
  const quotaReads = reads.filter((read): read is Extract<SourceRead, { kind: "quota" }> => read.kind === "quota");
  return {
    endpoints,
    rpcReads,
    quota: {
      startRemaining: quotaReads[0]?.remaining ?? null,
      endRemaining: quotaReads[quotaReads.length - 1]?.remaining ?? null,
    },
    attribution: { coingecko: true },
  };
}

/* ───────────────────────── stored evaluation state (§4 replay) ───────────────────────── */

/**
 * The snapshots-table payload: the normalized snapshot plus the evaluation
 * state the hashes scope. `recomputeHashes` re-parses the evaluation
 * through the receipt schemas and re-derives both hashes — a corrupted or
 * hand-edited payload fails loudly instead of echoing a stored hash.
 */
export interface StoredEnginePayload {
  snapshot: NormalizedSnapshot;
  evaluation: {
    inputs: VerdictReceipt["inputs"];
    cells: VerdictReceipt["cells"];
    baselines: VerdictReceipt["baselines"];
    modelVersion: VerdictReceipt["modelVersion"];
    outcome: VerdictReceipt["outcome"];
    confidence: VerdictReceipt["confidence"];
    selectedAction: VerdictReceipt["selectedAction"];
  };
}

const StoredEvaluationSchema = z.object({
  inputs: VerdictReceiptSchema.shape.inputs,
  cells: z.array(ScenarioCellSchema),
  baselines: BaselinesSchema,
  modelVersion: z.literal(MODEL_VERSION),
  outcome: VerdictOutcome,
  confidence: z.enum(["robust", "conditional", "not supportable"]),
  selectedAction: z.enum(["WAIT", "REBALANCE", "REDUCE", "EXIT"]),
});

const StoredEnginePayloadSchema = z.object({
  snapshot: z.unknown().optional(),
  evaluation: StoredEvaluationSchema,
});

/**
 * Re-derives `evaluationHash` and `verdictHash` from a stored snapshot
 * payload by recomputing the receipt's scopes from its parsed pieces.
 * Returns null when the payload is not a stored engine payload — never a
 * guessed hash.
 */
export function recomputeHashes(snapshotPayload: string): { evaluationHash: string; verdictHash: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(snapshotPayload);
  } catch {
    return null;
  }
  const candidate = StoredEnginePayloadSchema.safeParse(parsed);
  if (!candidate.success) return null;
  const evaluation = candidate.data.evaluation;
  const receiptShape = evaluation as unknown as VerdictReceipt;
  return {
    evaluationHash: hashScope(evaluationScope(evaluation.inputs, evaluation.cells, evaluation.baselines)),
    verdictHash: hashScope(verdictScope(receiptShape)),
  };
}

/**
 * Stored-receipt replay (§4): returns the stored verdict receipt after
 * validating that the stored hashes re-derive bit-identically from the
 * stored snapshot payload. A missing row or a hash mismatch throws — a
 * replay that cannot prove stability is a loud integrity failure (the
 * route maps it to 5xx), never a silently re-rendered receipt.
 */
export async function replayVerdict(snapshotId: string, deps: Deps): Promise<VerdictReceipt> {
  const stored = await deps.store.getSnapshot(snapshotId);
  if (stored === null) {
    throw new Error(`no snapshot stored for ${snapshotId}`);
  }
  const storedReceipt = await deps.store.getReceipt(snapshotId, "verdict");
  if (storedReceipt === null) {
    throw new Error(`no verdict receipt stored for ${snapshotId}`);
  }
  const rederived = recomputeHashes(stored.payload);
  if (rederived === null) {
    throw new Error(`stored snapshot payload for ${snapshotId} is not re-derivable`);
  }
  const receipt = VerdictReceiptSchema.parse(JSON.parse(storedReceipt.payload));
  if (receipt.evaluationHash !== rederived.evaluationHash || receipt.verdictHash !== rederived.verdictHash) {
    throw new Error(`stored receipt hashes for ${snapshotId} diverge from the re-derived hashes`);
  }
  return receipt;
}

/* ───────────────────────── the run ───────────────────────── */

/** Larger complete-horizon mode budget (§7.2: ≤100 calls including history). */
const RUN_BUDGET_CALLS = 100;
/** §5 freshness (policy.sourceAgeSeconds) the receipt's window states. */
const FRESHNESS_SECONDS = 90;

/**
 * The full §2→§8 pipeline run. Typed failure or rejection responses carry
 * no verdict fields; the receipt class persists snapshot + receipt rows.
 */
export async function computeVerdict(input: VerdictRequest, deps: Deps): Promise<VerdictResponse> {
  // A `rejection-*`/`failure-*` fixture slug serves its bound §8 response
  // directly (Task 46): the pipeline never runs, so the UI's axe sweep can
  // reach the rejection and terminal-failure screens deterministically.
  if (deps.fixtureResponse !== null) {
    return deps.fixtureResponse;
  }
  const reads: SourceRead[] = [];
  const cg = recordingCg(deps.cg, reads, deps.nowUtc);
  const rpc = recordingRpc(deps.rpc, reads, deps.nowUtc);

  // §7.2: the per-run call/page ceiling and the quota telemetry pair.
  deps.cg.startRunBudget(RUN_BUDGET_CALLS);
  await cg.quota();

  // §2: demo discovery or mint import — both converge on one typed path.
  const resolved = await resolveCandidate(input, cg, rpc, deps.nowUtc);
  if (!resolved.ok) return resolved.response;
  const candidate = resolved.candidate;

  const snapshot = await takeSnapshot(
    { rpc, nowUtc: deps.nowUtc },
    { poolAddress: candidate.poolAddress, positionMint: candidate.positionMint, owner: candidate.owner },
  );
  if (!snapshot.ok) {
    return { class: "typed_failure", failure: failureOf(snapshot.failure) };
  }

  const marketResult = await loadMarketData(
    { cg, nowUtc: deps.nowUtc, rewardMints: snapshot.snapshot.rewards.map((reward) => reward.mint) },
    snapshot.snapshot.pool,
    BigInt(snapshot.snapshot.pool.sqrtPriceX64),
  );
  if (!marketResult.ok) {
    return { class: "typed_failure", failure: failureOf(marketResult.failure) };
  }

  // §6.3 rewards: valuations for the cell income; an unpriceable active
  // reward is the typed REWARD_VALUATION_UNSUPPORTED failure (§8.1).
  const priceUsdB = marketResult.data.usdPrices.bUsd;
  const rewardInputs: RewardState[] = snapshot.snapshot.rewards.map((reward) => ({
    mint: reward.mint,
    decimals: reward.decimals,
    emissionsPerSecondX64: BigInt(reward.emissionsPerSecondX64),
    vaultBalanceRaw: BigInt(reward.vaultBalanceRaw),
    priceUsd: marketResult.data.usdPrices.rewardUsds[reward.mint] ?? null,
    programSupported: true,
    isQuoteToken: reward.mint === snapshot.snapshot.pool.mints.b.address,
  }));
  const rewards = rewardValuations(rewardInputs, priceUsdB);
  const rewardStates = rewardModelingStates(rewardInputs, priceUsdB);
  void rewards.blocked;

  // §6.11 fee estimates for the one-off cost model (never fabricated).
  const feeEstimates = await feeEstimatesOf(rpc, candidate.owner, marketResult.data.usdPrices);

  // §6.15 gate rows in table order, then the class-(ii) evidence rows.
  const gateFailure = evaluateGateFailures(
    gateRows(marketResult.data, snapshot.snapshot, rewardStates.blocked, loadCaps()),
  );
  if (gateFailure !== null) {
    return { class: "typed_failure", failure: failureOf(gateFailure) };
  }

  // §6.10 policy + §6.12 arms + per-arm feasibility.
  const policy = policyDecisionFor(snapshot.snapshot, marketResult.data);
  const walletMode = loadWalletModeConfig();
  const lvrMode = loadLvrModeConfig();
  const arms = buildArmEconomics(snapshot.snapshot, marketResult.data, walletMode, lvrMode, feeEstimates);
  const armReasons = perArmReasons(arms, candidate.preflight);
  const liveArms = replaceRemovedRebalance(arms, armReasons);

  // §6.7 cells: the overrides narrow the stress cross-product and enter
  // the hash scope through `inputs.overrides`.
  const cells = pairedCells(
    snapshot.snapshot,
    marketResult.data,
    liveArms,
    rewards.valuations,
    input.overrides ?? null,
  );


  // §6.14: the verdict rule over the paired cells (gate failures never reach here).
  const verdictPolicy: VerdictPolicyInput = {
    warnings: policy.warnings,
    rebalanceBlocked: policy.rebalanceBlocked,
  };
  const decision = decideVerdict({ cells, perArmReasons: armReasons, policy: verdictPolicy, policyExitAllowed: false });

  // §7.2: the run-end quota read lands before the manifest is stamped.
  await cg.quota();
  const receipt = assembleReceipt(
    snapshot.snapshot,
    marketResult.data,
    candidate,
    walletMode.mode,
    input.overrides ?? null,
    policy,
    rewardStates.states,
    liveArms,
    armReasons,
    cells,
    feeEstimates,
    decision,
    buildSourceManifest(reads),
  );

  await persist(deps.store, snapshot.snapshot, receipt);
  return { class: "receipt", receipt };
}

/* ───────────────────────── candidate resolution (§2/§3) ───────────────────────── */

interface ResolvedCandidate {
  poolAddress: string;
  positionMint: string;
  owner: string;
  preflight: FeePayerPreflight;
  discovery: DiscoveryRecord;
}

type CandidateResponse = { ok: true; candidate: ResolvedCandidate } | { ok: false; response: VerdictResponse };

/**
 * Demo runs the §2 discovery walk first and imports the selected
 * candidate; mint mode imports directly. The NFT holder — the position
 * owner and presumed fee payer (DR-1/ADR-7) — comes from the mint's
 * token-large-accounts read: a position NFT has exactly one holder.
 */
async function resolveCandidate(
  input: VerdictRequest,
  cg: RecordingCg,
  rpc: RpcClient,
  nowUtc: () => string,
): Promise<CandidateResponse> {
  const walletMode = loadWalletModeConfig();
  let selection: Extract<CandidateSelection, { ok: true }> | null = null;
  let mint: string;
  if (input.demo === true) {
    // Same response-ceiling race as the dead-mint fallback below: a deep walk
    // (multi-hour class at a paced free-tier key) cannot beat the route's 60 s
    // maxDuration, and the landing hands /run?demo=1 here whenever the
    // demo-candidate chip is unavailable — the judge would ride the same
    // unbounded walk straight into the platform kill and a transport error.
    // The race lands the honest typed failure BEFORE the kill; the losing
    // walk detaches inside raceDiscoveryWalk and dies with the instance.
    const walked = await raceDiscoveryWalk(deterministicCandidate(discoveryDeps(cg, rpc, nowUtc)), BURN_PROOF_WALK_CEILING_MS);
    if (walked === null || !walked.ok) {
      return { ok: false, response: { class: "typed_failure", failure: failureOf(walked === null ? { code: "DISCOVERY_UNSUPPORTED" } : walked.failure) } };
    }
    selection = walked;
    mint = walked.candidate.position.positionMint;
  } else if (typeof input.positionMint === "string" && input.positionMint !== "") {
    mint = input.positionMint;
  } else {
    throw new Error("computeVerdict requires positionMint or demo");
  }

  let owner: string;
  try {
    owner = await nftHolder(rpc, mint);
  } catch (error) {
    // Close-burn guard (62392de-adjacent) + burn-proof fallback (RECTOR-nodded,
    // leg 9): the holder read is the FIRST per-position read on the import
    // path. A position mint burned between discovery/selection and this read
    // surfaces here as a missing holder — a live-data fact (the close-burn
    // race), not a transport failure. Instead of spending the pipeline run on
    // a dead candidate, re-select in-request via the same 60s-bounded demo
    // discovery walk the demo-candidate route runs: the run self-heals onto a
    // fresh live candidate. Candidate drift between the advertised and the
    // judged candidate is waived of record (the chip staleness-label waiver).
    // Anything but a dead mint rethrows loud; a re-selected candidate that
    // burns inside the re-read window still lands as the typed discovery
    // failure — honest, never a 500.
    if (!isDeadMintHolderError(error)) {
      throw error;
    }
    const rewalked = await raceDiscoveryWalk(deterministicCandidate(discoveryDeps(cg, rpc, nowUtc)), BURN_PROOF_WALK_CEILING_MS);
    if (rewalked === null || !rewalked.ok) {
      // null = the deep-walk class raced out (production reality for the
      // multi-hour attempt shape); the typed failure reaches the page before
      // the maxDuration kill instead of a transport error.
      return { ok: false, response: { class: "typed_failure", failure: failureOf(rewalked === null ? { code: "DISCOVERY_UNSUPPORTED" } : rewalked.failure) } };
    }
    selection = rewalked;
    mint = rewalked.candidate.position.positionMint;
    try {
      owner = await nftHolder(rpc, mint);
    } catch (retryError) {
      if (!isDeadMintHolderError(retryError)) {
        throw retryError;
      }
      return { ok: false, response: { class: "typed_failure", failure: failureOf({ code: "DISCOVERY_UNSUPPORTED" }) } };
    }
  }
  const imported = await importPosition(mint, { rpc, ownerWallet: owner });
  if (!imported.ok) {
    return { ok: false, response: { class: "rejection", reason: imported.reason } };
  }
  const normalized = imported.position;
  const discovery: DiscoveryRecord =
    selection !== null
      ? discoveryRecord(selection, walletMode.mode)
      : {
          ranked: [],
          rejections: [],
          selected: {
            poolAddress: normalized.pool.address,
            positionMint: normalized.position.mint,
            activeShare: activeShareOf(normalized.position.liquidityL, normalized.pool),
          },
          walletMode: walletMode.mode,
        };
  return {
    ok: true,
    candidate: {
      poolAddress: normalized.pool.address,
      positionMint: normalized.position.mint,
      owner: normalized.position.owner,
      preflight: normalized.preflight,
      discovery,
    },
  };
}

/**
 * The §2 production read adapters over the CoinGecko + RPC clients.
 * Exported for GET /api/demo-candidate, which composes it with
 * `deterministicCandidate` exactly as `resolveCandidate` does — the raw
 * CoinGecko client satisfies the recording wrapper's structural surface.
 */
export function discoveryDeps(cg: RecordingCg, rpc: RpcClient, nowUtc: () => string): DiscoveryDeps {
  return {
    candidatePools: async (): Promise<PoolRanking[]> => {
      const entries: { poolAddress: string; h24: number }[] = [];
      for (let page = 1; page <= 2; page++) {
        const pageData = await cg.get<CgPoolListPage>("onchain/networks/solana/dexes/orca/pools", {
          page: String(page),
        });
        const parsed = poolEntriesOf(pageData);
        if (parsed.length === 0) break;
        entries.push(...parsed);
      }
      const top = entries
        .toSorted((a, b) => (a.h24 !== b.h24 ? b.h24 - a.h24 : a.poolAddress < b.poolAddress ? -1 : 1))
        .slice(0, MAX_CANDIDATE_POOLS);
      const rankings: PoolRanking[] = [];
      for (const entry of top) {
        const finalized = await rpc.getSlotFinalized();
        const read = await rpc.getMultipleAccountsSameSlot([entry.poolAddress]);
        rpc.assertSlotFresh(finalized, read.slot);
        const account = read.accounts[0];
        if (account === null) {
          throw new Error(`listed pool ${entry.poolAddress} has no account on chain`);
        }
        const decoded = decodeWhirlpool(sdkAccount(entry.poolAddress, account)).data;
        rankings.push({
          poolAddress: entry.poolAddress,
          volume7dB: await sevenDayVolumeOf(cg, entry.poolAddress, nowUtc),
          feeTierIndex: decoded.feeTierIndexSeed[0] | (decoded.feeTierIndexSeed[1] << 8),
          tickSpacing: decoded.tickSpacing,
          cgTracked: true,
        });
      }
      return rankings;
    },
    positionMints: async (poolAddress: string) => rpc.getPositionMintsByWhirlpool(poolAddress),
    readPosition: async (pool: PoolRanking, positionMint: string): Promise<DiscoveredPosition | null> => {
      const positionAccount = (await getPositionAddress(address(positionMint)))[0];
      const finalized = await rpc.getSlotFinalized();
      const read = await rpc.getMultipleAccountsSameSlot([positionAccount, positionMint]);
      rpc.assertSlotFresh(finalized, read.slot);
      const positionData = read.accounts[0];
      const mintData = read.accounts[1];
      // A closed or raced position has no account data onchain — a dead
      // candidate, not a transport failure: null, and discovery records the
      // mint in its trail. Transport, freshness and decode failures stay
      // loud.
      if (positionData === null) {
        return null;
      }
      if (mintData === null) {
        return null;
      }
      const position = decodePosition(sdkAccount(positionAccount, positionData)).data;
      if (position.whirlpool !== pool.poolAddress) {
        throw new Error(`candidate position ${positionMint} points at ${position.whirlpool}, not ${pool.poolAddress}`);
      }
      const poolRead = await rpc.getMultipleAccountsSameSlot([pool.poolAddress]);
      const poolAccountData = poolRead.accounts[0];
      if (poolAccountData === null) {
        throw new Error(`candidate pool ${pool.poolAddress} has no account on chain`);
      }
      const decodedPool: Whirlpool = decodeWhirlpool(sdkAccount(pool.poolAddress, poolAccountData)).data;
      const inRange =
        decodedPool.tickCurrentIndex >= position.tickLowerIndex &&
        decodedPool.tickCurrentIndex <= position.tickUpperIndex;
      const mintParsed = parseMintAccount(mintData.data);
      const transferable = !mintParsed.extensions.includes("NonTransferable");
      // The import classifier rejects mints carrying extensions outside the
      // supported registry (NonTransferable has its own screen) — screening
      // here keeps the walk's selection coherent with what a run can import.
      const unsupportedExtensions = unsupportedOf(mintParsed).filter((name) => name !== "NonTransferable");
      let vaultHeld = false;
      try {
        vaultHeld = (
          await Promise.all([
            rpc.getTokenAccountsByOwner(decodedPool.tokenVaultA, positionMint),
            rpc.getTokenAccountsByOwner(decodedPool.tokenVaultB, positionMint),
          ])
        ).some((accounts) => accounts.length > 0);
      } catch (err) {
        // The mint was read live a few calls above (:580); if it was burned in
        // the seconds before the vault query landed (position closed mid-walk),
        // the RPC answers -32602 "could not find mint". That is a raced/dead
        // candidate, not a transport failure: null, like the closed-position
        // guards above. Every other error stays loud.
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("-32602") && msg.toLowerCase().includes("could not find mint")) {
          return null;
        }
        throw err;
      }
      return {
        positionMint,
        positionAccount,
        liquidityL: position.liquidity,
        activeShare: inRange ? divDec(position.liquidity.toString(), decodedPool.liquidity.toString()) : "0",
        inRange,
        vaultOwned: vaultHeld,
        transferable,
        unsupportedExtensions,
      };
    },
  };
}

/** The receipt's DiscoveryRecord from a §2 selection: ranked order + the rejection trail. */
function discoveryRecord(
  selection: Extract<CandidateSelection, { ok: true }>,
  walletMode: DiscoveryRecord["walletMode"],
): DiscoveryRecord {
  // The walk is lazy: only the selected pool's ranking row is known with
  // its full facts, so `ranked` names it; earlier skips live in `rejections`.
  const ranked = [
    {
      poolAddress: selection.candidate.pool.poolAddress,
      volume7dB: selection.candidate.pool.volume7dB,
    },
  ];
  return {
    ranked,
    // §8.2 freeze: the receipt's trail is the frozen {poolAddress, reason}
    // shape. The walk's richer trail (dead-read mints) stays at the API
    // layer only — the minted hashes must cover exactly the bytes that
    // persist, or replay re-derivation diverges from them.
    rejections: selection.rejections.map(({ poolAddress, reason }) => ({ poolAddress, reason })),
    selected: {
      poolAddress: selection.candidate.pool.poolAddress,
      positionMint: selection.candidate.position.positionMint,
      activeShare: selection.candidate.position.activeShare,
    },
    walletMode,
  };
}

/** The close-burn signature: the position mint's holder read came back
 * empty — the mint was burned between selection and this read (the holder
 * read is the first per-position read on the import path). */
function isDeadMintHolderError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return message.includes("has no holder with a balance") || (message.includes("holder account") && message.includes("not found"));
}

/**
 * The burn-proof fallback's in-request re-selection races this ceiling. A
 * deep discovery walk (the multi-hour class: all 12 pools at a paced free-tier
 * key, no pacing envs on production) cannot complete inside the route's 60 s
 * maxDuration — so the fallback heals only FAST walks (the §2 early-exit on
 * the first fully-passing pool) and otherwise lands the typed discovery
 * failure BEFORE the platform kill, keeping the response honest either way.
 * The losing walk detaches with a caught rejection: the request completes,
 * the instance is reaped, and the abandoned walk dies with it — never an
 * unhandled rejection, never an unbounded hang. Exported for the race test.
 */
export const BURN_PROOF_WALK_CEILING_MS = 40_000;

export async function raceDiscoveryWalk<T>(walked: Promise<T>, ceilingMs: number): Promise<T | null> {
  const { promise, resolve } = Promise.withResolvers<T | null>();
  const timer = setTimeout(() => resolve(null), ceilingMs);
  try {
    return await Promise.race([walked, promise]);
  } finally {
    clearTimeout(timer);
    walked.catch(() => {});
  }
}

/**
 * The position NFT's holder: exactly one token account holds a position
 * NFT. The read is the owner-of-record for the demo path (presumed fee
 * payer, DR-1) and the import ownership screen's wallet.
 */
async function nftHolder(rpc: RpcClient, positionMint: string): Promise<string> {
  const largest = await rpc.getTokenLargestAccounts(positionMint);
  const holder = largest.find((entry) => entry.amount >= BigInt(1));
  if (holder === undefined) {
    throw new Error(`position NFT ${positionMint} has no holder with a balance`);
  }
  // The largest-holder read names the TOKEN ACCOUNT; the custody screen and
  // the presumed-fee-payer record need the WALLET that account belongs to —
  // importPosition derives the wallet's associated token account from it.
  const read = await rpc.getMultipleAccountsSameSlot([holder.address]);
  const accountData = read.accounts[0];
  if (accountData === null) {
    throw new Error(`position NFT ${positionMint} holder account ${holder.address} not found`);
  }
  return parseTokenAccount(accountData.data).owner;
}

/* ───────────────────────── CoinGecko shapes (§2.1 ranking) ───────────────────────── */

interface CgPoolListPage {
  data?: unknown;
}

const MAX_CANDIDATE_POOLS = 12;
const DAY_SECONDS = 86_400;
const VOLUME_WINDOW_DAYS = 7;

function poolEntriesOf(page: CgPoolListPage): { poolAddress: string; h24: number }[] {
  const rows = page.data;
  if (!Array.isArray(rows)) return [];
  const entries: { poolAddress: string; h24: number }[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const attributes = (row as Record<string, unknown>).attributes;
    if (typeof attributes !== "object" || attributes === null) continue;
    const record = attributes as Record<string, unknown>;
    const poolAddress = record.address;
    if (typeof poolAddress !== "string" || poolAddress === "") continue;
    const volume = record.volume_usd;
    let h24 = 0;
    if (typeof volume === "object" && volume !== null && "h24" in volume) {
      const raw = (volume as Record<string, unknown>).h24;
      const parsed = typeof raw === "string" ? Number(raw) : typeof raw === "number" ? raw : NaN;
      if (Number.isFinite(parsed) && parsed >= 0) h24 = parsed;
    }
    entries.push({ poolAddress, h24 });
  }
  return entries;
}

/**
 * Seven completed UTC days' volume from a daily-candle page (§2.1 ranking
 * input). The window anchors to the run clock (`deps.nowUtc`), never the
 * wall clock, so fixture discovery ordering is deterministic regardless of
 * the wall date the run executes on.
 */
async function sevenDayVolumeOf(cg: RecordingCg, poolAddress: string, nowUtc: () => string): Promise<Dec> {
  const nowSec = Math.floor(Date.parse(nowUtc()) / 1000);
  const boundary = Math.floor(nowSec / DAY_SECONDS) * DAY_SECONDS;
  const page = await cg.get<CgOhlcvDayPage>(`onchain/networks/solana/pools/${poolAddress}/ohlcv/day`, {
    aggregate: "1",
    before_timestamp: String(boundary),
    currency: "usd",
    include_empty_intervals: "true",
    limit: "8",
  });
  const rows = page.data?.attributes?.ohlcv_list;
  if (!Array.isArray(rows)) return "0";
  let volume: Dec = "0";
  const seen = new Set<number>();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const open = Number(row[0]);
    const candleVolume = Number(row[5]);
    if (!Number.isFinite(open) || !Number.isFinite(candleVolume) || candleVolume < 0) continue;
    const completed = open + DAY_SECONDS <= nowSec;
    const inWindow = open >= boundary - VOLUME_WINDOW_DAYS * DAY_SECONDS;
    if (!completed || !inWindow || seen.has(open)) continue;
    seen.add(open);
    volume = addDec(volume, String(candleVolume));
  }
  return volume;
}

interface CgOhlcvDayPage {
  data?: { attributes?: { ohlcv_list?: unknown } };
}

/* ───────────────────────── fee estimates (§6.11) ───────────────────────── */

/**
 * The §6.11 fee estimates: the RPC's own fee quote for a single-signature
 * message (the rebalance's network fee — Solana's base fee is per
 * signature) plus the p50/p95 priority samples converted at the rebalance
 * compute budget. An unusable quote stays null — the cost model books zero
 * and the disclosure list says so; nothing is fabricated.
 */
async function feeEstimatesOf(rpc: RpcClient, owner: string, usdPrices: MarketData["usdPrices"]): Promise<FeeEstimates> {
  const blockhash = await rpc.getLatestBlockhash();
  let networkFeeLamports: bigint | null = null;
  if (blockhash !== null) {
    const blockhashBranded = blockhash.blockhash;
    assertIsBlockhash(blockhashBranded);
    const message = setTransactionMessageLifetimeUsingBlockhash(
      { blockhash: blockhashBranded, lastValidBlockHeight: blockhash.lastValidBlockHeight },
      setTransactionMessageFeePayer(address(owner), createTransactionMessage({ version: 0 })),
    );
    const messageBase64 = getBase64Decoder().decode(
      getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(message)),
    );
    const fee = await rpc.getFeeForMessage(messageBase64);
    networkFeeLamports = fee?.lamports ?? null;
  }
  const samples = (await rpc.getRecentPrioritizationFees()).map((fee) => fee.microLamportsPerCu);
  const lamportsToB = (lamports: bigint): Dec => solToB(lamports, usdPrices.solUsd, usdPrices.bUsd);
  const priorityToB = (microLamportsPerCu: number): Dec =>
    lamportsToB((BigInt(microLamportsPerCu) * BigInt(REBALANCE_COMPUTE_UNIT_BUDGET)) / BigInt(1_000_000));
  return {
    networkFeeLamports,
    priorityFeeP50B: samples.length === 0 ? "0" : priorityToB(p50NearestRank(samples)),
    priorityFeeP95B: samples.length === 0 ? "0" : priorityToB(p95NearestRank(samples)),
  };
}

/** Nearest-rank p50 (mirrors the thresholds module's p95 rule). */
function p50NearestRank(values: number[]): number {
  if (values.length === 0) throw new RangeError("p50 needs a non-empty sample");
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(0.5 * sorted.length) - 1];
}

/* ───────────────────────── §6.15 gate rows ───────────────────────── */

function gateRows(
  market: MarketData,
  snapshot: NormalizedSnapshot,
  rewardBlocked: string | null,
  caps: Day1Caps,
): GateFailure[] {
  const returned = market.bars.filter((bar) => !bar.missing);
  const swapped = returned.filter((bar) => !bar.empty && bar.volumeB !== "0");
  const currentPrice = sqrtPriceX64ToPrice(
    BigInt(snapshot.pool.sqrtPriceX64),
    snapshot.pool.mints.a.decimals,
    snapshot.pool.mints.b.decimals,
  );
  const newestClose = returned[returned.length - 1]?.close ?? "0";
  const priceGapBps = Math.abs(Math.log(Number(newestClose) / Number(currentPrice))) * 10_000;
  const rows = checkThresholds({
    returnedCoverage: divDec(String(returned.length), String(market.bars.length)),
    swapCoverage: divDec(String(swapped.length), String(market.bars.length)),
    completeWindows: market.completeWindows.length,
    lagSeconds: market.lagSeconds,
    caps,
    priceGapBps: priceGapBps.toFixed(12),
    tauBps: market.tauBps,
  });
  if (!market.anomaly.supported) {
    rows.push({
      code: "ANOMALY_UNSUPPORTED",
      measured: market.anomaly.reasons.join(",") || "unsupported_sample",
    });
  }
  if (rewardBlocked !== null) {
    rows.push({ code: rewardBlocked as GateFailure["code"] });
  }
  return rows;
}

/* ───────────────────────── cells (§6.7) ───────────────────────── */

function pairedCells(
  snapshot: NormalizedSnapshot,
  market: MarketData,
  arms: Record<Action, ArmEconomics>,
  rewards: RewardValuation[],
  overrides: VerdictRequest["overrides"] | null,
): VerdictReceipt["cells"] {
  const decimalsA = snapshot.pool.mints.a.decimals;
  const decimalsB = snapshot.pool.mints.b.decimals;
  const P0 = sqrtPriceX64ToPrice(BigInt(snapshot.pool.sqrtPriceX64), decimalsA, decimalsB);
  const lower = humanTickPriceOf(snapshot.position.lowerTick, decimalsA, decimalsB);
  const upper = humanTickPriceOf(snapshot.position.upperTick, decimalsA, decimalsB);
  const rebalanceBounds =
    arms.REBALANCE.candidate !== undefined
      ? { lower: arms.REBALANCE.bounds.lower, upper: arms.REBALANCE.bounds.upper }
      : { lower, upper };

  const core = corePriceSetOf(P0, lower, upper, market.low7, market.high7);
  const stress = stressPriceSetOf(core, rebalanceBounds, { lower, upper }, market.bars);

  // §6.3 fee pair (raw → human), revalued at every cell price.
  const feeQuote = collectFeesQuote({ snapshot }, snapshot);
  const feesOwed = {
    a: adjustDecimals(feeQuote.feeOwedA, decimalsA),
    b: adjustDecimals(feeQuote.feeOwedB, decimalsB),
  };

  const income: IncomeInputs = {
    volumeQuantiles: market.quantiles,
    lpFeeFraction: lpFeeFraction(snapshot.pool.feeRateHundredthsBp, snapshot.pool.protocolFeeRateBp),
    rewards,
    anomalyFraction:
      market.anomaly.supported && market.anomaly.fraction !== null ? market.anomaly.fraction : null,
  };

  const all = buildPairedCells({
    arms,
    corePrices: core,
    stressPrices: stress,
    feesOwed,
    topUp: null,
    horizonDays: market.horizonDays,
    seriesCounts: seriesCountsOf(market.bars, { lower, upper }),
    income,
  });

  // Assumption overrides narrow the STRESS cross-product; the core tuple
  // keeps its pinned levels so the dominance rule always sees a core set.
  const volumeQ = overrides?.volumeQ;
  const costLevel = overrides?.costLevel;
  if (volumeQ === undefined && costLevel === undefined) return all;
  return all.filter(
    (cell) =>
      cell.core ||
      ((volumeQ === undefined || cell.volumeQ === volumeQ) &&
        (costLevel === undefined || cell.costLevel === costLevel)),
  );
}

/** §6.7 core price set: P0, bounds, ±5/15/30%, seven-day extremes. */
function corePriceSetOf(P0: Dec, lower: Dec, upper: Dec, low7: Dec, high7: Dec): Dec[] {
  const offsets = ["0.70", "0.85", "0.95", "1.05", "1.15", "1.30"];
  return dedupeSorted([
    P0,
    lower,
    upper,
    low7,
    high7,
    ...offsets.map((offset) => mulDec(P0, offset)),
  ]);
}

/**
 * §6.7 stress price set: the core superset plus candidate and current
 * bounds with just-outside points, plus the grid's full-span extremes
 * (the 30-day extremes whenever the grid spans past seven days).
 */
function stressPriceSetOf(
  core: Dec[],
  candidate: { lower: Dec; upper: Dec },
  current: { lower: Dec; upper: Dec },
  bars: MarketData["bars"],
): Dec[] {
  const around = (bound: { lower: Dec; upper: Dec }): Dec[] => [
    bound.lower,
    bound.upper,
    mulDec(bound.lower, "0.999"),
    mulDec(bound.lower, "1.001"),
    mulDec(bound.upper, "0.999"),
    mulDec(bound.upper, "1.001"),
  ];
  let lowAll: Dec | null = null;
  let highAll: Dec | null = null;
  for (const bar of bars) {
    if (bar.missing) continue;
    if (lowAll === null || cmpDec(bar.low, lowAll) < 0) lowAll = bar.low;
    if (highAll === null || cmpDec(bar.high, highAll) > 0) highAll = bar.high;
  }
  const extremes = lowAll !== null && highAll !== null ? [lowAll, highAll] : [];
  return dedupeSorted([...core, ...around(candidate), ...around(current), ...extremes]);
}

/** §6.6 series classification against the current bounds. */
function seriesCountsOf(
  bars: MarketData["bars"],
  bounds: { lower: Dec; upper: Dec },
): { inside: number; outside: number; straddling: number; missing: number } {
  const counts = { inside: 0, outside: 0, straddling: 0, missing: 0 };
  for (const bar of bars) {
    if (bar.missing) {
      counts.missing += 1;
    } else if (cmpDec(bar.low, bounds.lower) >= 0 && cmpDec(bar.high, bounds.upper) <= 0) {
      counts.inside += 1;
    } else if (cmpDec(bar.high, bounds.lower) >= 0 && cmpDec(bar.low, bounds.upper) <= 0) {
      counts.straddling += 1;
    } else {
      counts.outside += 1;
    }
  }
  return counts;
}

function dedupeSorted(prices: Dec[]): Dec[] {
  const unique: Dec[] = [];
  for (const price of prices.sort(cmpDec)) {
    if (unique.length === 0 || cmpDec(unique[unique.length - 1], price) !== 0) {
      unique.push(price);
    }
  }
  return unique;
}

/* ───────────────────────── receipt assembly (§3/§4) ───────────────────────── */

interface PolicyState {
  warnings: VerdictReceipt["warnings"];
  rebalanceBlocked: boolean;
  s0: Dec;
  exposure: { aPct: Dec | "UNKNOWN"; bPct: Dec | "UNKNOWN" };
}

function assembleReceipt(
  snapshot: NormalizedSnapshot,
  market: MarketData,
  candidate: ResolvedCandidate,
  walletMode: DiscoveryRecord["walletMode"],
  overrides: VerdictRequest["overrides"] | null,
  policy: PolicyState,
  rewardStates: RewardModelingState[],
  arms: Record<Action, ArmEconomics>,
  armReasons: ReturnType<typeof perArmReasons>,
  cells: VerdictReceipt["cells"],
  feeEstimates: FeeEstimates,
  decision: ReturnType<typeof decideVerdict>,
  manifest: SourceManifest,
): VerdictReceipt {
  const decimalsA = snapshot.pool.mints.a.decimals;
  const decimalsB = snapshot.pool.mints.b.decimals;
  const sqrtPrice = BigInt(snapshot.pool.sqrtPriceX64);
  const P0 = sqrtPriceX64ToPrice(sqrtPrice, decimalsA, decimalsB);
  const amounts = positionAmounts(
    BigInt(snapshot.position.liquidityL),
    sqrtPrice,
    priceToSqrtPriceX64(humanTickPriceOf(snapshot.position.lowerTick, decimalsA, decimalsB), decimalsA, decimalsB),
    priceToSqrtPriceX64(humanTickPriceOf(snapshot.position.upperTick, decimalsA, decimalsB), decimalsA, decimalsB),
    decimalsA,
    decimalsB,
  );
  const amountAHuman = adjustDecimals(amounts.amountARaw, decimalsA);
  const amountBHuman = adjustDecimals(amounts.amountBRaw, decimalsB);
  const feeQuote = collectFeesQuote({ snapshot }, snapshot);
  const feesOwed = {
    a: adjustDecimals(feeQuote.feeOwedA, decimalsA),
    b: adjustDecimals(feeQuote.feeOwedB, decimalsB),
  };
  const feesOwedCurrent = addDec(mulDec(feesOwed.a, P0), feesOwed.b);
  const principalValueB = amounts.vLpB;
  const totalValueB = addDec(principalValueB, feesOwedCurrent);
  const inRange = isPositionInRange(sqrtPrice, snapshot.position.lowerTick, snapshot.position.upperTick);
  const inventory = closeQuote({ snapshot }, snapshot);
  const baselines = {
    hodlValue: hodlValue(amountAHuman, amountBHuman, P0),
    passiveValue: passiveValue(principalValueB, P0, P0),
    ilPct: ilAndPct(principalValueB, hodlValue(amountAHuman, amountBHuman, P0)).ilPct,
    depositHodlAllowed: hodlScopeOf(snapshot.position.openingTimeUtc),
  };
  const lvr = lvrStateFor(loadLvrModeConfig(), market, snapshot);
  const excludedComponents = defaultExcludedComponents({
    openingTimeUtc: snapshot.position.openingTimeUtc,
    rewardStates,
    preflight: candidate.preflight,
    networkFeeKnown: feeEstimates.networkFeeLamports !== null,
  });
  const bounds = {
    lower: humanTickPriceOf(snapshot.position.lowerTick, decimalsA, decimalsB),
    upper: humanTickPriceOf(snapshot.position.upperTick, decimalsA, decimalsB),
  };
  const priceSeries = market.bars.map((bar) => ({
    tsUtc: bar.intervalStartUtc,
    close: bar.missing ? null : bar.close,
    status: barClassOf(bar, bounds),
  }));
  const seriesCounts = seriesCountsOf(market.bars, bounds);

  const draft: VerdictReceipt = {
    snapshotId: snapshot.snapshotId,
    computedAt: snapshot.computedAt,
    chainSlot: snapshot.chainSlot,
    dataAsOf: snapshot.dataAsOf,
    usdAsOf: snapshot.usdAsOf,
    freshUntilUtc: new Date(Date.parse(snapshot.computedAt) + FRESHNESS_SECONDS * 1000).toISOString(),
    modelVersion: MODEL_VERSION,
    inputs: {
      position: snapshot.position,
      pool: snapshot.pool,
      discovery: candidate.discovery,
      overrides: overrides ?? null,
    },
    manifest,
    current: {
      amountA: amountAHuman,
      amountB: amountBHuman,
      priceP0: P0,
      lowerBound: bounds.lower,
      upperBound: bounds.upper,
      inRange,
      feesOwedCurrent,
      principalValueB,
      totalValueB,
      // §6.10 unit basis: the policy comparison is fraction-vs-fraction and
      // stays that way; shares and exposures are emitted PERCENT-form at
      // this export boundary (exact ×100 via Dec), never in the comparison
      // or the client.
      activeShare: decFractionToPercent(policy.s0),
      exposureAPct: policy.exposure.aPct === "UNKNOWN" ? "UNKNOWN" : decFractionToPercent(policy.exposure.aPct),
      exposureBPct: policy.exposure.bPct === "UNKNOWN" ? "UNKNOWN" : decFractionToPercent(policy.exposure.bPct),
      inventory: {
        closeQuoteA: inventory.quoteA.toString(),
        closeQuoteB: inventory.quoteB.toString(),
      },
      declaredTopUp: null,
      warnings: policy.warnings,
      rewardStates,
    },
    baselines,
    lvr,
    cells,
    arms: stampWarnings(arms, policy.warnings),
    perArmReasons: armReasons,
    warnings: policy.warnings,
    excludedComponents,
    selectedAction: decision.selectedAction,
    inspectTarget: decision.inspectTarget,
    outcome: decision.outcome,
    confidence: decision.confidence,
    failingCells: decision.failingCells,
    priceSeries,
    seriesCounts,
    coverageDays: market.coverageDays,
    anomaly: {
      fraction: market.anomaly.fraction,
      tradesValidated: market.anomaly.tradesValidated,
      notionalMismatchPct: market.anomaly.notionalMismatchPct,
      supported: market.anomaly.supported,
      reasons: market.anomaly.reasons,
    },
    tokenRisk: market.tokenRisk,
    horizonDays: market.horizonDays,
    horizonDisclosure: market.horizonDisclosure,
    evaluationHash: "",
    verdictHash: "",
  };

  // §4: the evaluation scope first, then the verdict scope over the same
  // inputs — inspect fields excluded by construction.
  const withEvaluation = { ...draft, evaluationHash: hashScope(evaluationScope(draft.inputs, cells, baselines)) };
  const withVerdict = { ...withEvaluation, verdictHash: hashScope(verdictScope(withEvaluation)) };
  return VerdictReceiptSchema.parse(withVerdict);
}

function hodlScopeOf(openingTimeUtc: number | null): boolean {
  // §6.8 boundary: a known opening time permits deposit-HODL comparisons.
  return openingTimeUtc !== null;
}

/**
 * Receipt-export boundary for the per-arm economics: the internal arms
 * carry FRACTION-form `activeShareAfter` (the §6.7 income math consumes the
 * fraction); the receipt's copy is the exact percent form (§6.10 unit
 * basis), stamped here together with the policy warnings.
 */
function stampWarnings(arms: Record<Action, ArmEconomics>, warnings: VerdictReceipt["warnings"]): Record<Action, ArmEconomics> {
  return Object.fromEntries(
    Object.entries(arms).map(([action, arm]) => [
      action,
      { ...arm, warnings, activeShareAfter: decFractionToPercent(arm.activeShareAfter) },
    ]),
  ) as Record<Action, ArmEconomics>;
}

function barClassOf(
  bar: MarketData["bars"][number],
  bounds: { lower: Dec; upper: Dec },
): "inside" | "outside" | "straddling" | "missing" {
  if (bar.missing) return "missing";
  if (cmpDec(bar.low, bounds.lower) >= 0 && cmpDec(bar.high, bounds.upper) <= 0) return "inside";
  if (cmpDec(bar.high, bounds.lower) >= 0 && cmpDec(bar.low, bounds.upper) <= 0) return "straddling";
  return "outside";
}

async function persist(store: SnapshotStore, snapshot: NormalizedSnapshot, receipt: VerdictReceipt): Promise<void> {
  const payload: StoredEnginePayload = {
    snapshot,
    evaluation: {
      inputs: receipt.inputs,
      cells: receipt.cells,
      baselines: receipt.baselines,
      modelVersion: receipt.modelVersion,
      outcome: receipt.outcome,
      confidence: receipt.confidence,
      selectedAction: receipt.selectedAction,
    },
  };
  await store.putSnapshot({
    snapshotId: snapshot.snapshotId,
    computedAt: snapshot.computedAt,
    chainSlot: snapshot.chainSlot,
    payload: canonicalJson(payload as unknown as JsonValue),
  });
  await store.putReceipt(
    snapshot.snapshotId,
    "verdict",
    receipt.verdictHash,
    canonicalJson(receipt as unknown as JsonValue),
  );
}

/* ───────────────────────── small helpers ───────────────────────── */

/** Typed failure with the §5.2 per-code `next` sentence (verdict module owns the map). */
function failureOf(failure: GateFailure): TypedFailure {
  return failureWithNext(failure.code, failure.measured, failure.threshold);
}

function activeShareOf(liquidityL: string, pool: VerdictReceipt["inputs"]["pool"]): Dec {
  if (!isPositionInRange(BigInt(pool.sqrtPriceX64), pool.lowerTick, pool.upperTick)) return "0";
  return divDec(liquidityL, pool.liquidityPool);
}

/** Decode-only carrier for the SDK decoders — no lamports/space are fetched or surfaced. */
function sdkAccount(accountAddress: string, account: { data: Uint8Array; owner: string }): EncodedAccount {
  return {
    address: address(accountAddress),
    data: account.data,
    executable: false,
    lamports: lamports(BigInt(0)),
    programAddress: address(account.owner),
    space: BigInt(account.data.length),
  };
}
