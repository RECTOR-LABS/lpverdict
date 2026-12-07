/**
 * Deterministic candidate discovery and ranking (SPEC-BE §2, **normative**).
 *
 * Discovery runs before any verdict: rank candidate pools by seven-day
 * volume (ties by pool address lexicographic), then walk the ranked list
 * offering each pool exactly ONE deterministic position (largest passing
 * liquidity, tie by lexicographic position mint). A rejected candidate
 * falls back to the NEXT POOL in the same ranked order with its rejection
 * reason recorded — never a different position within the failed pool —
 * and a walk with no passing candidate is the typed
 * `DISCOVERY_UNSUPPORTED` failure carrying the full rejection trail (the
 * demo's first screen and the receipt's `DiscoveryRecord` both show it,
 * storyboard beat 0:00–0:20). No outcome-based substitution anywhere.
 *
 * The chain/market reads arrive through {@link DiscoveryDeps} so this module
 * stays pure orchestration:
 * - `candidatePools` joins CoinGeckoClient's seven-day onchain pool volumes
 *   (§7.2 budgeted) with chain pool state (`feeTierIndex`, `tickSpacing`,
 *   tracking, caller-decoded class-(i) pool reasons such as
 *   `SPLASH_FULL_RANGE_POOL`);
 * - `positionMints` is the §2.3 discovery mechanism
 *   (`RpcClient.getPositionMintsByWhirlpool`, the memcmp-filter read Gate G4
 *   verifies);
 * - `readPosition` decodes one candidate position into the §2.2 selection
 *   view, running it through the import classifier's screens
 *   (`classifyImportState`) — vault ownership, transferability, range and
 *   the §6.5 active share.
 *
 * Thresholds come from the ratified `config/policy.json`
 * (`minDiscoveryActiveShare`, Task 16) — this module changes no config.
 */

import { loadPolicy } from "@/econ/policy";
import { cmpDec, type Dec } from "@/econ/units";
import type { GateFailure } from "@/econ/verdict";
import type { ImportRejectionReason } from "@/schema/receipt";

/** One candidate position, decoded into the §2.2 selection view. */
export interface DiscoveredPosition {
  positionMint: string;
  positionAccount: string;
  liquidityL: bigint;
  /** The position's share of the pool's active liquidity (§6.5, fraction). */
  activeShare: Dec;
  inRange: boolean;
  /** The position NFT sits in a pool vault or program-controlled account. */
  vaultOwned: boolean;
  transferable: boolean;
  /** Mint extensions the import classifier rejects (NonTransferable excluded — it has its own screen). */
  unsupportedExtensions: string[];
}

/** One ranked pool: eligibility flags plus any class-(i) pool-level reason. */
export interface PoolRanking {
  poolAddress: string;
  /** Seven-day volume in B, CoinGecko-denominated (§2.1). */
  volume7dB: Dec;
  /** The whirlpool's `feeTierIndexSeed` (u16 PDA seed) — equals `tickSpacing` exactly on fixed-fee pools. */
  feeTierIndex: number;
  tickSpacing: number;
  /** CoinGecko tracks this pool (§2.1 tracking present). */
  cgTracked: boolean;
  /** Caller-decoded pool-level class-(i) reason (e.g. `SPLASH_FULL_RANGE_POOL`). */
  rejectedReason?: ImportRejectionReason;
}

/** One recorded rejection: the pool and WHY it was passed over. */
export interface PoolRejection {
  poolAddress: string;
  reason: string;
  /** Position mints whose onchain read failed (closed or raced accounts with no account data). Present only when the pool carried dead reads. */
  failedPositionMints?: string[];
}

/** The discovery outcome: the first fully passing candidate, or the typed failure with the trail. */
export type CandidateSelection =
  | { ok: true; candidate: { pool: PoolRanking; position: DiscoveredPosition }; rejections: PoolRejection[] }
  | { ok: false; failure: GateFailure; rejections: PoolRejection[] };

/**
 * The discovery seam: production wiring joins CoinGeckoClient, the RPC
 * adapter's `getPositionMintsByWhirlpool` and the import classifier's decode
 * path; fixture mode supplies the scenario's ranked candidate. Reads are
 * injected so the ranking/selection walk itself is deterministic and
 * testable without network.
 */
export interface DiscoveryDeps {
  /** §2.1 pool listing: eligible Orca pools with volumes and chain state (unranked). */
  candidatePools(): Promise<PoolRanking[]>;
  /** §2.3 discovery mechanism: position mints discoverable in a whirlpool. */
  positionMints(poolAddress: string): Promise<string[]>;
  /**
   * §2.2 selection view of one candidate position (classifier-screened).
   * Resolves `null` only when the position or its mint account is absent
   * onchain (a dead candidate); transport, freshness and decode failures
   * throw.
   */
  readPosition(pool: PoolRanking, positionMint: string): Promise<DiscoveredPosition | null>;
}

/**
 * The program's own adaptive-fee rule (§2.1, `classifyImportState`'s pool
 * cross-check): `is_initialized_with_adaptive_fee_tier()` is
 * `fee_tier_index() != tick_spacing`.
 */
function isAdaptiveFee(pool: PoolRanking): boolean {
  return pool.feeTierIndex !== pool.tickSpacing;
}

/**
 * §2.1 ranking — pure: seven-day volume descending, ties by pool address
 * lexicographic; adaptive-fee and non-tracked pools carry their rejection
 * and sort last (same volume/address order among themselves). Adaptive-fee
 * detection derives `ADAPTIVE_FEE_POOL` here; a caller-supplied
 * `rejectedReason` (e.g. `SPLASH_FULL_RANGE_POOL` from the pool decode) is
 * kept as-is. Non-tracked pools sort last without an enum reason — the
 * receipt's frozen reason enum has no tracking value, so the trail records
 * them as the free string `"not_cg_tracked"` instead.
 */
export function rankPools(pools: PoolRanking[]): PoolRanking[] {
  const annotated = pools.map((pool): PoolRanking =>
    pool.rejectedReason === undefined && isAdaptiveFee(pool)
      ? { ...pool, rejectedReason: "ADAPTIVE_FEE_POOL" }
      : pool,
  );
  return annotated.toSorted((a, b) => {
    // Park rejected pools last: a caller-set class-(i) reason, an adaptive
    // fee, or missing CoinGecko tracking.
    const rejectedA = a.rejectedReason !== undefined || isAdaptiveFee(a) || !a.cgTracked;
    const rejectedB = b.rejectedReason !== undefined || isAdaptiveFee(b) || !b.cgTracked;
    if (rejectedA !== rejectedB) return rejectedA ? 1 : -1;
    const byVolume = cmpDec(b.volume7dB, a.volume7dB);
    if (byVolume !== 0) return byVolume;
    return a.poolAddress < b.poolAddress ? -1 : a.poolAddress > b.poolAddress ? 1 : 0;
  });
}

/**
 * The §2.2 position screens in their fixed order. `selectPosition` requires
 * every screen to pass; when nothing passes, the same table names the
 * failing screen for the honest trail. Reasons are lowercase snake case —
 * the trail's `reason` is a free string (the receipt's enum covers import,
 * not discovery screens).
 */
const POSITION_SCREENS: { reason: string; failed(position: DiscoveredPosition): boolean }[] = [
  { reason: "vault_owned", failed: (p) => p.vaultOwned },
  { reason: "non_transferable", failed: (p) => !p.transferable },
  { reason: "unsupported_token_extension", failed: (p) => p.unsupportedExtensions.length > 0 },
  { reason: "out_of_range", failed: (p) => !p.inRange },
  { reason: "below_min_active_share", failed: (p) => cmpDec(p.activeShare, String(loadPolicy().minDiscoveryActiveShare)) <= 0 },
];

/** Largest liquidity first, ties by lexicographic position mint. */
function bySelectionOrder(a: DiscoveredPosition, b: DiscoveredPosition): number {
  if (a.liquidityL !== b.liquidityL) return a.liquidityL > b.liquidityL ? -1 : 1;
  return a.positionMint < b.positionMint ? -1 : a.positionMint > b.positionMint ? 1 : 0;
}

/**
 * §2.2 position selection — pure: in-range, non-vault, transferable, active
 * share **strictly above** `minDiscoveryActiveShare`; among those, largest
 * liquidity with lexicographic mint tie-break. Vault-owned positions are
 * excluded before ranking (a vault-owned whale never shades the choice).
 * `null` when no position qualifies.
 */
export function selectPosition(positions: DiscoveredPosition[]): DiscoveredPosition | null {
  const passing = positions.filter((p) => POSITION_SCREENS.every((screen) => !screen.failed(p)));
  if (passing.length === 0) return null;
  return passing.toSorted(bySelectionOrder)[0];
}

/**
 * Why a pool whose `selectPosition` came back empty is passed over: walk its
 * positions in selection order (largest liquidity first) and name the first
 * screen the leading position fails. Only called when every position failed
 * some screen, so the walk always names one.
 */
function positionRejectionReason(positions: DiscoveredPosition[]): string {
  for (const position of positions.toSorted(bySelectionOrder)) {
    const screen = POSITION_SCREENS.find((candidate) => candidate.failed(position));
    if (screen !== undefined) return screen.reason;
  }
  throw new RangeError("rejection reason requested for a pool with no failing position");
}

/** The pool-level skip reason for the trail; `null` when the pool is eligible. */
function poolSkipReason(pool: PoolRanking): string | null {
  if (pool.rejectedReason !== undefined) return pool.rejectedReason;
  if (!pool.cgTracked) return "not_cg_tracked";
  return null;
}

/**
 * §2.4/§2.5 — the demo candidate: walk pools in ranked order; the first
 * pool whose deterministic position passes every objective gate wins, with
 * every earlier rejection recorded. Fallback is always the NEXT POOL —
 * never a different position within the failed pool. No passing candidate
 * → `DISCOVERY_UNSUPPORTED` (§8.1 class ii, no verdict) with the full
 * rejection trail.
 */
export async function deterministicCandidate(deps: DiscoveryDeps): Promise<CandidateSelection> {
  const rejections: PoolRejection[] = [];
  for (const pool of rankPools(await deps.candidatePools())) {
    const poolReason = poolSkipReason(pool);
    if (poolReason !== null) {
      rejections.push({ poolAddress: pool.poolAddress, reason: poolReason });
      continue;
    }
    const mints = await deps.positionMints(pool.poolAddress);
    if (mints.length === 0) {
      rejections.push({ poolAddress: pool.poolAddress, reason: "no_positions" });
      continue;
    }
    // Dead onchain accounts (a closed or raced position mint with no account
    // data) are a per-position fact, not a transport failure: they must not
    // reject the whole walk. Survivors proceed; the dead mints join the
    // trail only when this pool is passed over because of them.
    const settled = await Promise.allSettled(mints.map((mint) => deps.readPosition(pool, mint)));
    const positions: DiscoveredPosition[] = [];
    const failedPositionMints: string[] = [];
    for (const [mintIndex, result] of settled.entries()) {
      // Only a dead account is trail data; a transport or decode failure is
      // the typed failure the walk always surfaced — never silently
      // reclassified as a dead read.
      if (result.status === "rejected") throw result.reason;
      if (result.value === null) failedPositionMints.push(mints[mintIndex]);
      else positions.push(result.value);
    }
    if (positions.length === 0) {
      rejections.push({ poolAddress: pool.poolAddress, reason: "position_reads_failed", failedPositionMints });
      continue;
    }
    const position = selectPosition(positions);
    if (position === null) {
      rejections.push({
        poolAddress: pool.poolAddress,
        reason: positionRejectionReason(positions),
        ...(failedPositionMints.length > 0 ? { failedPositionMints } : {}),
      });
      continue;
    }
    return { ok: true, candidate: { pool, position }, rejections };
  }
  return { ok: false, failure: { code: "DISCOVERY_UNSUPPORTED" }, rejections };
}
