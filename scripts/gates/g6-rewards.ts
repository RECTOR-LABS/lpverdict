// Gate G6 (Task 34, SPEC-BE §9.6): reward-state decode and emission sanity on
// the fixed candidate pool — the Whirlpool's `reward_infos` decode succeeds
// (through the §5 snapshot's reward join, Task 26), initialized active
// rewards (`mint ≠ default`, `emissions_per_second_x64 > 0`) are enumerated,
// and for each one the reward mint account (decimals, extension support),
// the reward vault token account (balance for the runway cap) and a
// CoinGecko simple price are fetched, with the measured emission-rate sanity
// recorded — `emissions_per_second × price × seven-day horizon` against the
// pool's principal value, flagged when grossly out of line (a week of
// emissions at or above the pool's own principal is not a real pool: it is a
// mis-scaled decode), never clamped, never worked around.
//
// Uninitialized or zero-emission slots are expected pool state: they
// contribute zero and pass this gate cleanly — a reward-free pool is a clean
// pass recorded as such, never a failure. An unsupported reward-token
// program or an unpriceable active reward is recorded and arms the Task 14
// disclosed-exclusion / `REWARD_VALUATION_UNSUPPORTED` path (ADR-6): the
// per-reward modeling states and the module's `blocked` flag are part of the
// evidence. Reward presence is never a ranking input — the §2 deterministic
// ranking is untouched.
//
// The sanity figure is a decode-level check, computed from the raw chain
// facts (Q64.64 emission rate → human units per second via the pinned
// `q6464ToHuman`, valued through the CoinGecko price surface at the gate
// run's fetch instant and denominated in the pool's quote token B) — it
// deliberately includes every priced active reward, so a wrong x64 scaling
// shows up as a gross ratio whatever the rewards' program support. The
// vault balance is fetched and recorded as the runway fact; the runway cap
// belongs to the engine's `rewardIncomeAt`, not to this rate sanity.
//
// The candidate of record comes from the committed G1 evidence — never
// re-ranked here, never hard-coded. Read-only throughout: no signing, no
// broadcast, no instruction is built.
//
// Importing this module is side-effect free; the gate body runs only when
// the script is executed directly.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  addDec,
  adjustDecimals,
  cmpDec,
  divDec,
  mulDec,
  q6464ToHuman,
  sqrtPriceX64ToPrice,
  type Dec,
} from "../../src/econ/units";
import {
  rewardModelingStates,
  type RewardBlocked,
  type RewardState,
} from "../../src/econ/rewards";
import type { RewardModelingState } from "../../src/schema/receipt";
import { parseMintAccount, unsupportedOf, type ParsedMint } from "../../src/pipeline/import";
import { takeSnapshot } from "../../src/pipeline/snapshot";
import type { NormalizedSnapshotReward } from "../../src/pipeline/snapshot";
import type { PoolState } from "../../src/schema/receipt";
import { CoinGeckoClient } from "../../src/providers/coingecko";
import { RpcClient } from "../../src/providers/rpc";
import type { GateEvidence } from "../../src/schema/gate";
import { candidateOfRecord, resolveNftHolder } from "./g3-orientation";
import { env, runGate } from "./lib";

/** The §9.6 sanity horizon: seven days of emissions at the measured rate. */
const SEVEN_DAY_HORIZON_SECONDS = "604800";

/**
 * "Grossly out of line" (§9.6): seven-day reward value above the pool's own
 * principal value — beyond 5,200% annualized against the capital the
 * rewards are paid into (the flag is strict: a ratio of exactly 1 is not
 * flagged). Real pools sit orders of magnitude below; a ratio here flags a
 * mis-scaled decode for review. The measured ratio is recorded as-is,
 * never clamped to fit.
 */
const REWARD_PRINCIPAL_FLAG_RATIO: Dec = "1";

/** The Whirlpool account carries a fixed 3-slot `reward_infos` array. */
const WHIRLPOOL_REWARD_SLOTS = 3;

const NETWORK = "solana";
const tokenPricePath = (addresses: string[]): string =>
  `onchain/simple/networks/${NETWORK}/token_price/${addresses.join(",")}`;

interface TokenPriceResponse {
  data?: { attributes?: { token_prices?: unknown } };
}

/** Runtime narrowing for outside-controlled JSON: null unless a plain object. */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** One initialized reward slot classified per §9.6. */
export interface RewardSlotSplit {
  /** Initialized slots with a positive emission rate — enumerated and measured. */
  active: NormalizedSnapshotReward[];
  /** Initialized slots with a zero emission rate — expected state, contribute zero. */
  zeroEmission: NormalizedSnapshotReward[];
  /** Uninitialized slots (default mint) — expected state, contribute zero. */
  uninitializedCount: number;
}

/**
 * Splits the snapshot's joined reward slots. The join carries every slot
 * whose mint is initialized; the Whirlpool layout fixes the array at three
 * slots, so the remainder is the uninitialized count. A longer array is a
 * decode defect, not pool state.
 */
export function splitRewardSlots(rewards: NormalizedSnapshotReward[]): RewardSlotSplit {
  if (rewards.length > WHIRLPOOL_REWARD_SLOTS) {
    throw new Error(
      `reward_infos decoded ${rewards.length} initialized slots, more than the Whirlpool layout's ${WHIRLPOOL_REWARD_SLOTS}`,
    );
  }
  return {
    active: rewards.filter((reward) => BigInt(reward.emissionsPerSecondX64) > BigInt(0)),
    zeroEmission: rewards.filter((reward) => BigInt(reward.emissionsPerSecondX64) === BigInt(0)),
    uninitializedCount: WHIRLPOOL_REWARD_SLOTS - rewards.length,
  };
}

/**
 * The pool's principal value in B: the full-range (virtual) valuation of the
 * pool's in-range liquidity at the current price — `x·P + y` with
 * `x = L·2^64/s`, `y = L·s/2^64` (raw units, the §6.2 Q64.64 algebra). At
 * the mid price `x·P = y`, so the value is `2y`; both legs are evaluated as
 * unrounded quotients at the internal 18-digit scale, mirroring the
 * `positionAmounts` valuation path. This is the sanity denominator — the
 * capital the emissions are paid into — not any position's principal.
 */
export function poolPrincipalValueB(pool: PoolState): Dec {
  const s = BigInt(pool.sqrtPriceX64);
  if (s <= BigInt(0)) {
    throw new RangeError(
      `pool ${pool.address} carries a non-positive sqrtPriceX64 ${pool.sqrtPriceX64}`,
    );
  }
  const liquidity = BigInt(pool.liquidityPool);
  const q64 = BigInt(1) << BigInt(64);
  const decimalsA = pool.mints.a.decimals;
  const decimalsB = pool.mints.b.decimals;
  const price = sqrtPriceX64ToPrice(s, decimalsA, decimalsB);
  const xHuman = divDec(
    (liquidity * q64).toString(),
    (s * BigInt(10) ** BigInt(decimalsA)).toString(),
  );
  const yHuman = divDec(
    (liquidity * s).toString(),
    (q64 * BigInt(10) ** BigInt(decimalsB)).toString(),
  );
  return addDec(mulDec(xHuman, price), yHuman);
}

/** One active reward's raw facts feeding the measured rate sanity. */
export interface SanityRewardEntry {
  mint: string;
  decimals: number;
  emissionsPerSecondX64: bigint;
  /** CoinGecko USD price at the fetch instant; null when absent. */
  priceUsd: Dec | null;
  /** The reward mint is the pool's quote token B (v_R = 1). */
  isQuoteToken: boolean;
}

/**
 * §9.6 measured emission sanity, summed over the rewards a price values:
 * `x64/2^64 → human units/s × price (v_R in B) × 604800`. Rewards without a
 * price contribute nothing here — their absence is recorded per reward and
 * arms the Task 14 exclusion path; when no active reward is priceable the
 * sanity is not measurable and the gate's sanity row fails.
 */
export function sevenDayRewardValueB(entries: SanityRewardEntry[], priceUsdB: Dec): Dec {
  if (cmpDec(priceUsdB, "0") <= 0) {
    throw new RangeError(`priceUsdB must be positive, got ${priceUsdB}`);
  }
  let total: Dec = "0";
  for (const entry of entries) {
    const price = entry.isQuoteToken ? "1" : entry.priceUsd;
    if (price === null) continue;
    const emissionsPerSecond = q6464ToHuman(entry.emissionsPerSecondX64, entry.decimals);
    const vReward = divDec(price, priceUsdB);
    total = addDec(total, mulDec(mulDec(emissionsPerSecond, vReward), SEVEN_DAY_HORIZON_SECONDS));
  }
  return total;
}

/** The measured ratio and its flag: never clamped, recorded as measured. */
export function emissionSanityRow(
  sevenDayValueB: Dec,
  poolPrincipalB: Dec,
): { ratio: Dec; flagged: boolean } {
  if (cmpDec(poolPrincipalB, "0") <= 0) {
    throw new RangeError(
      `pool principal value must be positive for the sanity ratio, got ${poolPrincipalB}`,
    );
  }
  const ratio = divDec(sevenDayValueB, poolPrincipalB);
  return { ratio, flagged: cmpDec(ratio, REWARD_PRINCIPAL_FLAG_RATIO) > 0 };
}

/** One gate verdict decision over the measured facts. */
export interface VerdictInputs {
  activeCount: number;
  /** Active rewards a price values (quote-token rewards count as priced). */
  pricedActiveCount: number;
  sevenDayRewardValueB: Dec;
  ratio: Dec;
  flagged: boolean;
  /** Task 14's REWARD_VALUATION_UNSUPPORTED block, null when nothing armed. */
  blocked: RewardBlocked;
}

/**
 * The gate's verdict rule (§9.6, fails closed):
 * - a reward-free pool passes cleanly (uninitialized/zero slots are expected
 *   pool state);
 * - the measured sanity must hold: nonzero over the priced active rewards
 *   and not grossly out of line (ratio strictly above the flag ratio
 *   fails);
 * - an unsupported reward program or an unpriceable active reward FAILS the
 *   gate — the Task 14 module's `REWARD_VALUATION_UNSUPPORTED` block enters
 *   the verdict, with the typed reason recorded and the ADR-6
 *   disclosed-exclusion path armed. Record-and-arm is additive to the
 *   verdict, never a relaxation: an active reward the economics cannot
 *   value suppresses the pass and forces the re-target trigger.
 */
export function rewardGateVerdict(inputs: VerdictInputs): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (inputs.activeCount > 0) {
    if (cmpDec(inputs.sevenDayRewardValueB, "0") <= 0) {
      reasons.push(
        inputs.pricedActiveCount === 0
          ? "emission sanity not measurable: no active reward has a CoinGecko price"
          : "measured seven-day reward value is zero for active rewards — decode collapsed the emission rate",
      );
    }
    if (inputs.flagged) {
      reasons.push(
        `emission sanity flagged: seven-day reward value / pool principal = ${inputs.ratio} exceeds the flag ratio ${REWARD_PRINCIPAL_FLAG_RATIO}`,
      );
    }
  }
  if (inputs.blocked !== null) {
    reasons.push(
      `gate fails closed: ${inputs.blocked} armed (ADR-6) — an unsupported reward program or an ` +
        "unpriceable active reward cannot pass this gate",
    );
  }
  return { pass: reasons.length === 0, reasons };
}

const meta: Omit<GateEvidence, "verdict" | "measured" | "runAtUtc"> = {
  gate: "g6-rewards",
  passCriterion:
    "On the fixed candidate pool (SPEC-BE §9.6): reward_infos decode succeeds (§5 snapshot reward join); " +
    "initialized active rewards (mint ≠ default, emissions_per_second_x64 > 0) are enumerated and for each " +
    "one the reward mint account (decimals, extension support), the reward vault token account (balance) " +
    "and a CoinGecko simple price are fetched and recorded; the measured emission-rate sanity holds — " +
    "emissions × price × seven-day horizon nonzero over the priced active rewards and not grossly out of " +
    "line with the pool's principal value (ratio ≤ 1; a larger ratio is flagged for review, never " +
    "clamped). The gate FAILS CLOSED on an unsupported reward-token program or an unpriceable active " +
    "reward: the typed failure REWARD_VALUATION_UNSUPPORTED is recorded with its reason and arms the " +
    "disclosed-exclusion path (ADR-6), and the verdict fails — re-target before Day 7. Uninitialized or " +
    "zero-emission slots are expected pool state: a reward-free pool passes cleanly",
  failAction:
    "Re-target before Day 7 — a reward-decode or emission-sanity failure is surfaced to RECTOR with the " +
    "measured ratio; never worked around, never clamped",
  inputs: [
    "evidence/day-1/g1-candidate-<date>.json (candidate of record; never re-ranked here)",
    "SOLANA_RPC_URL + SOLANA_RPC_ALLOWLIST (names only, values never printed)",
    "takeSnapshot §5 loop (Task 26 reward join: reward mints, vaults, decimals, emissions, vault balances at one consistent finalized slot)",
    "getSlot finalized + getMultipleAccountsSameSlot finalized (extension read over the active reward mints)",
    "parseMintAccount + unsupportedOf (Task 3 import decode: extension support per active reward mint)",
    "CoinGecko GET onchain/simple/networks/solana/token_price (quote B + active reward mints, one call)",
    "rewardModelingStates (Task 14: per-reward modeling states, ADR-6 arming)",
    "config/policy.json slotLagMax (freshness of the extension read)",
  ],
};

/** Everything one live G6 run measured. */
interface G6Facts {
  snapshotId: string;
  chainSlot: number;
  dataAsOfUtc: string;
  usdAsOfUtc: string;
  slots: RewardSlotSplit;
  rewardStates: RewardModelingState[];
  blocked: RewardBlocked;
  sanityEntries: SanityRewardEntry[];
  sevenDayRewardValueB: Dec;
  poolPrincipalValueB: Dec;
  ratio: Dec;
  flagged: boolean;
  priceFetchedAtUtc: string;
  priceMintsRequested: string[];
}

async function verifyRewardDecode(): Promise<GateEvidence> {
  const rpc = RpcClient.fromEnv();
  const cg = new CoinGeckoClient({ apiKey: env("COINGECKO_API_KEY") ?? "" });
  const runAtUtc = new Date().toISOString();
  const candidate = candidateOfRecord();

  // §5 snapshot with the reward join (Task 26): one consistent finalized
  // slot for the pool head, the reward mints and the reward vaults. An
  // exhaustion or a StaleRpc throw surfaces through runGate as fail
  // evidence — never worked around.
  const ownerWallet = await resolveNftHolder(rpc, candidate.positionMint);
  const snapshotResult = await takeSnapshot(
    { rpc },
    {
      poolAddress: candidate.poolAddress,
      positionMint: candidate.positionMint,
      owner: ownerWallet,
    },
  );
  if (!snapshotResult.ok) {
    const detail = {
      candidateOfRecordFile: candidate.evidenceFile,
      candidatePool: candidate.poolAddress,
      candidatePositionMint: candidate.positionMint,
      snapshotFailure: {
        code: snapshotResult.failure.code,
        measured: snapshotResult.failure.measured ?? null,
      },
    };
    return {
      ...meta,
      runAtUtc,
      verdict: "fail",
      measured:
        `reward decode failed: the §5 snapshot did not produce a consistent pass ` +
        `(${snapshotResult.failure.code}: ${snapshotResult.failure.measured ?? "no detail"}) for pool ` +
        `${candidate.poolAddress}; detail: ${JSON.stringify(detail)}`,
    };
  }
  const snapshot = snapshotResult.snapshot;

  const slots = splitRewardSlots(snapshot.rewards);

  // Per-active-reward facts: extension support (Token-2022 TLV via the
  // Task 3 import decode) from a fresh finalized read — the snapshot join
  // keeps decimals and balances but not the raw TLV. Decimals must agree
  // across both reads; a disagreement is a decode defect.
  const parsedByMint = new Map<string, ParsedMint>();
  if (slots.active.length > 0) {
    const finalizedSlot = await rpc.getSlotFinalized();
    const extensionRead = await rpc.getMultipleAccountsSameSlot(
      slots.active.map((reward) => reward.mint),
    );
    rpc.assertSlotFresh(finalizedSlot, extensionRead.slot);
    for (let i = 0; i < slots.active.length; i++) {
      const reward = slots.active[i]!;
      const account = extensionRead.accounts[i];
      if (account === null) {
        throw new Error(`active reward mint ${reward.mint} has no account on chain`);
      }
      const parsed = parseMintAccount(account.data);
      if (parsed.decimals !== reward.decimals) {
        throw new Error(
          `reward mint ${reward.mint} decimals disagree: snapshot join ${reward.decimals}, extension read ${parsed.decimals}`,
        );
      }
      parsedByMint.set(reward.mint, parsed);
    }
  }

  // The §7.2 price surface: one token_price call for quote B plus every
  // active reward mint. Quote B must price (the sanity is B-denominated);
  // an absent reward price is recorded per reward (unpriced = the Task 14
  // unpriceable class), never fabricated.
  let priceUsdB: Dec | null = null;
  const priceFetchedAtUtc = new Date().toISOString();
  const priceMintsRequested = [
    ...new Set([snapshot.pool.mints.b.address, ...slots.active.map((reward) => reward.mint)]),
  ];
  let rewardPrices: Map<string, Dec> = new Map();
  if (slots.active.length > 0) {
    const priceResponse = await cg.get<TokenPriceResponse>(tokenPricePath(priceMintsRequested));
    const tokenPrices = asRecord(asRecord(asRecord(priceResponse.data)?.attributes)?.token_prices);
    if (tokenPrices === null) {
      throw new Error("coingecko token_price response missing data.attributes.token_prices");
    }
    const quotePrice = tokenPrices[snapshot.pool.mints.b.address];
    if (typeof quotePrice !== "string") {
      throw new Error(
        `coingecko token_price returned no price for quote mint ${snapshot.pool.mints.b.address} — emission sanity cannot be denominated`,
      );
    }
    priceUsdB = quotePrice;
    rewardPrices = new Map(
      slots.active.flatMap((reward) => {
        const price = tokenPrices[reward.mint];
        return typeof price === "string" ? [[reward.mint, price] as const] : [];
      }),
    );
  }

  // Task 14 modeling states over the active rewards: the ADR-6 arming —
  // an unsupported program or an unpriceable reward yields an excluded
  // state with its typed reason and the module's
  // REWARD_VALUATION_UNSUPPORTED block, recorded (never a gate pass
  // dressed up as complete economics).
  const sanityEntries: SanityRewardEntry[] = [];
  const rewardStatesInput: RewardState[] = slots.active.map((reward) => {
    const parsed = parsedByMint.get(reward.mint);
    if (parsed === undefined) {
      throw new Error(`active reward ${reward.mint} missing its extension read`);
    }
    const programSupported = unsupportedOf(parsed).length === 0;
    const isQuoteToken = reward.mint === snapshot.pool.mints.b.address;
    const priceUsd = rewardPrices.get(reward.mint) ?? null;
    sanityEntries.push({
      mint: reward.mint,
      decimals: reward.decimals,
      emissionsPerSecondX64: BigInt(reward.emissionsPerSecondX64),
      priceUsd,
      isQuoteToken,
    });
    return {
      mint: reward.mint,
      decimals: reward.decimals,
      emissionsPerSecondX64: BigInt(reward.emissionsPerSecondX64),
      vaultBalanceRaw: BigInt(reward.vaultBalanceRaw),
      priceUsd,
      programSupported,
      isQuoteToken,
    };
  });
  const modeling =
    slots.active.length === 0
      ? { states: [] as RewardModelingState[], blocked: null as RewardBlocked }
      : rewardModelingStates(rewardStatesInput, priceUsdB as Dec);

  // The §9.6 measured sanity. A reward-free pool records the clean pass
  // (zero value, zero ratio, no flag); an active set must measure nonzero
  // and not grossly out of line.
  const sevenDayValueB = sevenDayRewardValueB(sanityEntries, priceUsdB ?? "1");
  const principalB = poolPrincipalValueB(snapshot.pool);
  const sanity = emissionSanityRow(sevenDayValueB, principalB);

  const pricedActive = sanityEntries.filter(
    (entry) => entry.isQuoteToken || entry.priceUsd !== null,
  );
  const verdict = rewardGateVerdict({
    activeCount: slots.active.length,
    pricedActiveCount: pricedActive.length,
    sevenDayRewardValueB: sevenDayValueB,
    ratio: sanity.ratio,
    flagged: sanity.flagged,
    blocked: modeling.blocked,
  });
  const { pass, reasons } = verdict;

  const facts: G6Facts = {
    snapshotId: snapshot.snapshotId,
    chainSlot: snapshot.chainSlot,
    dataAsOfUtc: snapshot.dataAsOf,
    usdAsOfUtc: snapshot.usdAsOf,
    slots,
    rewardStates: modeling.states,
    blocked: modeling.blocked,
    sanityEntries,
    sevenDayRewardValueB: sevenDayValueB,
    poolPrincipalValueB: principalB,
    ratio: sanity.ratio,
    flagged: sanity.flagged,
    priceFetchedAtUtc,
    priceMintsRequested,
  };

  const activeRewardEvidence = slots.active.map((reward) => {
    const parsed = parsedByMint.get(reward.mint);
    const state = facts.rewardStates.find((entry) => entry.mint === reward.mint) ?? null;
    return {
      mint: reward.mint,
      emissionsPerSecond: q6464ToHuman(BigInt(reward.emissionsPerSecondX64), reward.decimals),
      vaultBalance: adjustDecimals(BigInt(reward.vaultBalanceRaw), reward.decimals),
      vaultBalanceRaw: reward.vaultBalanceRaw,
      decimals: reward.decimals,
      extensions: parsed?.extensions ?? [],
      programSupported: (parsed === undefined ? [] : unsupportedOf(parsed)).length === 0,
      unsupportedExtensions: parsed === undefined ? [] : unsupportedOf(parsed),
      isQuoteToken: reward.mint === snapshot.pool.mints.b.address,
      priceAvailable: rewardPrices.has(reward.mint),
      priceUsd: rewardPrices.get(reward.mint) ?? null,
      modelingState: state === null ? null : { state: state.state, reason: state.reason ?? null },
    };
  });

  const detail = {
    candidateOfRecordFile: candidate.evidenceFile,
    candidatePool: candidate.poolAddress,
    candidatePositionMint: candidate.positionMint,
    snapshotId: facts.snapshotId,
    chainSlot: facts.chainSlot,
    dataAsOfUtc: facts.dataAsOfUtc,
    usdAsOfUtc: facts.usdAsOfUtc,
    rewardSlots: {
      total: WHIRLPOOL_REWARD_SLOTS,
      uninitialized: facts.slots.uninitializedCount,
      zeroEmissionMints: facts.slots.zeroEmission.map((reward) => reward.mint),
      activeMints: facts.slots.active.map((reward) => reward.mint),
    },
    activeRewards: activeRewardEvidence,
    rewardModeling: {
      states: facts.rewardStates,
      blocked: facts.blocked,
      arming: facts.blocked === null ? null : "ADR-6 disclosed-exclusion / REWARD_VALUATION_UNSUPPORTED armed",
    },
    // The price surface records an actual call only: with no active
    // rewards no token_price fetch happens (§7.2 budget) and the field
    // stays null — a recorded instant must not imply a fetch that never
    // ran.
    priceSurface:
      facts.slots.active.length === 0
        ? null
        : {
            endpoint: tokenPricePath(facts.priceMintsRequested),
            fetchedAtUtc: facts.priceFetchedAtUtc,
            mintsRequested: facts.priceMintsRequested,
            quoteDenomination: "B (pool quote mint) — reward prices converted at the fetch instant",
          },
    emissionSanity: {
      sevenDayRewardValueB: facts.sevenDayRewardValueB,
      poolPrincipalValueB: facts.poolPrincipalValueB,
      ratio: facts.ratio,
      flagRatio: REWARD_PRINCIPAL_FLAG_RATIO,
      flagged: facts.flagged,
      horizonSeconds: SEVEN_DAY_HORIZON_SECONDS,
    },
    reasons,
  };

  const measured = pass
    ? `reward decode passed on pool ${candidate.poolAddress}: ${facts.slots.uninitializedCount} uninitialized / ` +
      `${facts.slots.zeroEmission.length} zero-emission / ${facts.slots.active.length} active reward slot(s); ` +
      (facts.slots.active.length === 0
        ? "reward-free pool — clean pass per §9.6 (uninitialized/zero slots are expected pool state)"
        : `active rewards measured: seven-day emission value ${sevenDayValueB} B against pool principal ` +
          `${principalB} B (ratio ${sanity.ratio}${sanity.flagged ? ", FLAGGED" : ", within the flag ratio"}); ` +
          `runway balances fetched; extension support parsed; ${rewardPrices.size}/${facts.slots.active.length} active reward(s) priced`) +
      `; detail: ${JSON.stringify(detail)}`
    : `reward decode failed on pool ${candidate.poolAddress}: ${reasons.join("; ")}; ` +
      `detail: ${JSON.stringify(detail)}`;

  return { ...meta, runAtUtc, verdict: pass ? "pass" : "fail", measured };
}

const INVOKED_DIRECTLY = (() => {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (INVOKED_DIRECTLY) {
  const verdict = await runGate(meta, verifyRewardDecode);
  console.log(`g6-rewards: ${verdict}`);
  if (verdict === "fail") {
    process.exitCode = 1;
  }
}
