/**
 * Emissions reward modeling (Task 14; SPEC-BE §6 "Reward income is
 * modeled, not excluded" (ADR-6), §8.1, §10.1).
 *
 * The Whirlpool account carries a fixed 3-slot `reward_infos` array.
 * Slots whose mint is the default pubkey or whose Q64.64 emission rate
 * is zero are uninitialized/inactive — expected pool state that
 * contributes exactly 0, never a failure. Every initialized active
 * reward is modeled as
 *
 *   R_h = share × tir × coverage × min(r_emis × T_h, bal) × v_R
 *
 * with the runway cap (`min`) applied to the pool-level emission
 * before the LP share — income past the funded vault balance is
 * truncated, never extrapolated. `v_R = priceUSD(reward)/priceUSD(B)`
 * at `usdAsOf`, and `v_R = 1` for a reward minted in the quote token.
 *
 * Fail-closed discipline, scoped to initialized active rewards only:
 * an unsupported reward program or an active reward with no usable
 * price never fabricates income — the reward is excluded with a typed
 * reason and the evaluation is blocked with the typed class-(ii)
 * failure `REWARD_VALUATION_UNSUPPORTED`, never a fee-only verdict
 * presented as complete.
 *
 * Units: this module's income is denominated in B, the receipt
 * numeraire. Per-reward `priceUsd` on the receipt states is therefore
 * the valuation price expressed in B (v_R) — "1" for a quote-token
 * reward; the USD prices themselves are recorded at `usdAsOf` in the
 * snapshot's source manifest.
 */

import {
  addDec,
  adjustDecimals,
  cmpDec,
  divDec,
  mulDec,
  q6464ToHuman,
  type Dec,
} from "@/econ/units";
import {
  RewardModelingStateSchema,
  type RewardModelingState,
} from "@/schema/receipt";

/** Base58 of the 32-byte zero pubkey: an uninitialized reward slot. */
export const DEFAULT_REWARD_MINT = "11111111111111111111111111111111";

/** Typed exclusion reason: the reward token's program is unsupported. */
export const REWARD_PROGRAM_UNSUPPORTED = "REWARD_PROGRAM_UNSUPPORTED";

/** Typed failure code: an active reward cannot be valued. */
export const REWARD_VALUATION_UNSUPPORTED = "REWARD_VALUATION_UNSUPPORTED";

/** One reward slot as joined by the snapshot (Task 26). */
export type RewardState = {
  mint: string;
  decimals: number;
  /** Q64.64 raw base-unit emission rate from the Whirlpool slot. */
  emissionsPerSecondX64: bigint;
  /** Reward vault token account balance in raw base units. */
  vaultBalanceRaw: bigint;
  /** CoinGecko price of the reward mint at `usdAsOf`; null if absent. */
  priceUsd: Dec | null;
  programSupported: boolean;
  /** The reward mint is the pool's quote token B (v_R = 1). */
  isQuoteToken: boolean;
};

/**
 * Per-reward valuation feeding `rewardIncomeAt`. Rates and balances
 * are human token units; `vReward` is the B-denominated valuation
 * price, pinned to "0" for anything that contributes no income so an
 * excluded slot can never leak value into the sum.
 */
export type RewardValuation = {
  mint: string;
  emissionsPerSecond: Dec;
  vaultBalance: Dec;
  vReward: Dec;
  state: "modeled" | "excluded";
  reason?: string;
};

export type RewardBlocked = "REWARD_VALUATION_UNSUPPORTED" | null;

type RewardClass = "inactive" | "unsupported" | "unpriceable" | "modeled";

function classifyReward(reward: RewardState): RewardClass {
  if (
    reward.mint === DEFAULT_REWARD_MINT ||
    reward.emissionsPerSecondX64 === BigInt(0)
  ) {
    return "inactive";
  }
  if (!reward.programSupported) return "unsupported";
  if (reward.priceUsd === null) return "unpriceable";
  return "modeled";
}

function requireNonNegativeInt(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${value}`);
  }
  return value;
}

const REASON_BY_CLASS: Partial<Record<RewardClass, string>> = {
  unsupported: REWARD_PROGRAM_UNSUPPORTED,
  unpriceable: REWARD_VALUATION_UNSUPPORTED,
};

/**
 * Decode and value every reward slot once. Inactive slots decode
 * normally, contribute nothing (`vReward: "0"`) and are normal
 * `modeled` state; active rewards that cannot be valued are excluded
 * with their typed reason and block the evaluation. `priceUsdB` must
 * be positive — it is the receipt numeraire every non-quote reward is
 * converted through.
 */
export function rewardValuations(
  rewards: RewardState[],
  priceUsdB: Dec,
): { valuations: RewardValuation[]; blocked: RewardBlocked } {
  if (cmpDec(priceUsdB, "0") <= 0) {
    throw new RangeError(`priceUsdB must be positive, got ${priceUsdB}`);
  }

  let blocked = false;
  const valuations = rewards.map((reward) => {
    requireNonNegativeInt("decimals", reward.decimals);
    if (reward.priceUsd !== null && cmpDec(reward.priceUsd, "0") < 0) {
      throw new RangeError(
        `priceUsd must not be negative for ${reward.mint}, got ${reward.priceUsd}`,
      );
    }

    const emissionsPerSecond = q6464ToHuman(
      reward.emissionsPerSecondX64,
      reward.decimals,
    );
    const vaultBalance = adjustDecimals(
      reward.vaultBalanceRaw,
      reward.decimals,
    );
    const cls = classifyReward(reward);
    const reason = REASON_BY_CLASS[cls];
    if (reason !== undefined) blocked = true;

    const vReward =
      cls === "modeled"
        ? reward.isQuoteToken
          ? "1"
          : divDec(reward.priceUsd as Dec, priceUsdB)
        : "0";

    return {
      mint: reward.mint,
      emissionsPerSecond,
      vaultBalance,
      vReward,
      state: cls === "modeled" || cls === "inactive" ? "modeled" : "excluded",
      ...(reason === undefined ? {} : { reason }),
    } satisfies RewardValuation;
  });

  return {
    valuations,
    blocked: blocked ? REWARD_VALUATION_UNSUPPORTED : null,
  };
}

/**
 * Per-reward modeling states for the receipt (Task 5 schema). The
 * stored `priceUsd` is the valuation price in receipt numeraire B
 * (v_R, see module header); `vaultBalanceRaw` stays the raw base-unit
 * integer as fetched.
 */
export function rewardModelingStates(
  rewards: RewardState[],
  priceUsdB: Dec,
): { states: RewardModelingState[]; blocked: RewardBlocked } {
  const { valuations, blocked } = rewardValuations(rewards, priceUsdB);
  const states = valuations.map((valuation, i) => {
    return RewardModelingStateSchema.parse({
      mint: valuation.mint,
      emissionsPerSecond: valuation.emissionsPerSecond,
      vaultBalanceRaw: rewards[i].vaultBalanceRaw.toString(),
      priceUsd:
        classifyReward(rewards[i]) === "modeled" ? valuation.vReward : null,
      state: valuation.state,
      // Canonical discipline (§4): the reason key exists only when there is
      // one — an explicit-undefined key would canonicalize to `null` and
      // fail re-validation against the schema on replay (T37/44 seam).
      ...(valuation.reason !== undefined && { reason: valuation.reason }),
    });
  });
  return { states, blocked };
}

/**
 * Reward income over one horizon for one scenario cell:
 * `R_h = Σ share × tir × coverage × min(r_emis × T_h, bal) × v_R`.
 * The runway cap is applied to the pool-level emission before the LP
 * share; an endpoint-outside scenario projects zero income of any
 * kind; excluded rewards contribute "0" and disclose their typed
 * reasons in `excludedReasons` (one entry per excluded reward, input
 * order).
 */
export function rewardIncomeAt(
  states: RewardValuation[],
  share: Dec,
  tir: Dec,
  coverage: Dec,
  endpointEligible: boolean,
  horizonSeconds: number,
): { totalB: Dec; perRewardB: Dec[]; excludedReasons: string[] } {
  requireNonNegativeInt("horizonSeconds", horizonSeconds);
  const excludedReasons: string[] = [];
  for (const valuation of states) {
    if (valuation.state === "excluded" && valuation.reason !== undefined) {
      excludedReasons.push(valuation.reason);
    }
  }

  if (!endpointEligible) {
    return { totalB: "0", perRewardB: states.map(() => "0"), excludedReasons };
  }

  const horizon = String(horizonSeconds);
  let totalB: Dec = "0";
  const perRewardB = states.map((valuation) => {
    const poolEmission = mulDec(valuation.emissionsPerSecond, horizon);
    const capped =
      cmpDec(poolEmission, valuation.vaultBalance) < 0
        ? poolEmission
        : valuation.vaultBalance;
    const income = mulDec(
      mulDec(mulDec(mulDec(capped, share), tir), coverage),
      valuation.vReward,
    );
    totalB = addDec(totalB, income);
    return income;
  });
  return { totalB, perRewardB, excludedReasons };
}
