import { expect, it } from "vitest";
import {
  DEFAULT_REWARD_MINT,
  REWARD_PROGRAM_UNSUPPORTED,
  REWARD_VALUATION_UNSUPPORTED,
  rewardIncomeAt,
  rewardModelingStates,
  rewardValuations,
  type RewardState,
} from "@/econ/rewards";
import { RewardModelingStateSchema } from "@/schema/receipt";

/**
 * §10.1 reward rows (SPEC-BE §6 "Reward income is modeled, not
 * excluded", ADR-6). Fixture: one active reward emitting exactly 1
 * human token per second (decimals 6 → 10^6 raw × 2^64 Q64.64), a
 * seven-day horizon (604800s) and a vault balance of 300000000000 raw
 * (=300000 human) — the funded runway caps pool-level emission at
 * 300000 < 604800 before the LP share is applied.
 */
const TOKEN_PER_SECOND_X64 = BigInt(10) ** BigInt(6) << BigInt(64);
const SEVEN_DAYS = 604800;

function activeReward(overrides: Partial<RewardState> = {}): RewardState {
  return {
    mint: "ReWardM1nt11111111111111111111111111111111111",
    decimals: 6,
    emissionsPerSecondX64: TOKEN_PER_SECOND_X64,
    vaultBalanceRaw: BigInt("300000000000"),
    priceUsd: "0.5",
    programSupported: true,
    isQuoteToken: false,
    ...overrides,
  };
}

it("known answer: one active reward earns exactly 2250 B", () => {
  const { valuations } = rewardValuations([activeReward()], "1");

  const { totalB, perRewardB, excludedReasons } = rewardIncomeAt(
    valuations,
    "0.02",
    "0.75",
    "1",
    true,
    SEVEN_DAYS,
  );

  // 300000 capped tokens × 0.02 share × 0.75 TIR × 1 coverage × 0.5 v_R.
  expect(totalB).toBe("2250");
  expect(perRewardB).toEqual(["2250"]);
  expect(excludedReasons).toEqual([]);

  // The emission rate is decoded through q6464ToHuman into human units
  // per second, and the receipt states validate against the Task 5
  // schema.
  const { states } = rewardModelingStates([activeReward()], "1");
  expect(states[0].emissionsPerSecond).toBe("1");
  expect(states[0].vaultBalanceRaw).toBe("300000000000");
  expect(RewardModelingStateSchema.parse(states[0])).toEqual(states[0]);
});

it("doubling the share doubles reward income (pro-rata)", () => {
  const { valuations } = rewardValuations([activeReward()], "1");

  const doubled = rewardIncomeAt(
    valuations,
    "0.04",
    "0.75",
    "1",
    true,
    SEVEN_DAYS,
  );

  expect(doubled.totalB).toBe("4500");
});

it("zero-emission and uninitialized slots are normal modeled state", () => {
  const rewards = [
    activeReward(),
    activeReward({ mint: "ZeroEm1ss1111111111111111111111111111111111", emissionsPerSecondX64: BigInt(0) }),
    activeReward({ mint: DEFAULT_REWARD_MINT }),
  ];

  const { states, blocked } = rewardModelingStates(rewards, "1");
  expect(blocked).toBeNull();
  expect(states.map((s) => s.state)).toEqual(["modeled", "modeled", "modeled"]);

  const { valuations } = rewardValuations(rewards, "1");
  const income = rewardIncomeAt(valuations, "0.02", "0.75", "1", true, SEVEN_DAYS);
  expect(income.perRewardB).toEqual(["2250", "0", "0"]);
  expect(income.totalB).toBe("2250");
  expect(income.excludedReasons).toEqual([]);
});

it("runway cap truncates pool emission at the vault balance", () => {
  const { valuations } = rewardValuations([activeReward()], "1");
  const capped = rewardIncomeAt(valuations, "0.02", "0.75", "1", true, SEVEN_DAYS);

  // Uncapped pool emission would be 604800 tokens worth 4536 B at the
  // same factors; the 300000-token funded runway holds income at 2250 B.
  expect(capped.totalB).toBe("2250");
  expect(capped.totalB).not.toBe("4536");

  // A vault funded past the horizon removes the cap: the full 604800
  // tokens flow through → 604800 × 0.015 × 0.5 = 4536 B.
  const funded = rewardValuations(
    [activeReward({ vaultBalanceRaw: BigInt("700000000000") })],
    "1",
  ).valuations;
  expect(rewardIncomeAt(funded, "0.02", "0.75", "1", true, SEVEN_DAYS).totalB).toBe(
    "4536",
  );
});

it("an active reward without a usable price blocks valuation", () => {
  const { states, blocked } = rewardModelingStates(
    [activeReward({ priceUsd: null })],
    "1",
  );

  expect(blocked).toBe(REWARD_VALUATION_UNSUPPORTED);
  expect(states[0].state).toBe("excluded");
  expect(states[0].reason).toBe(REWARD_VALUATION_UNSUPPORTED);
  expect(states[0].priceUsd).toBeNull();

  const { valuations } = rewardValuations(
    [activeReward({ priceUsd: null })],
    "1",
  );
  const income = rewardIncomeAt(valuations, "0.02", "0.75", "1", true, SEVEN_DAYS);
  expect(income.totalB).toBe("0");
  expect(income.excludedReasons).toEqual([REWARD_VALUATION_UNSUPPORTED]);
});

it("an unsupported reward program is a disclosed exclusion", () => {
  const { states, blocked } = rewardModelingStates(
    [activeReward({ programSupported: false })],
    "1",
  );

  expect(states[0].state).toBe("excluded");
  expect(states[0].reason).toBe(REWARD_PROGRAM_UNSUPPORTED);
  expect(blocked).toBe(REWARD_VALUATION_UNSUPPORTED);

  const { valuations } = rewardValuations(
    [activeReward({ programSupported: false })],
    "1",
  );
  const income = rewardIncomeAt(valuations, "0.02", "0.75", "1", true, SEVEN_DAYS);
  expect(income.totalB).toBe("0");
  expect(income.perRewardB).toEqual(["0"]);
  expect(income.excludedReasons).toEqual([REWARD_PROGRAM_UNSUPPORTED]);
});

it("endpoint-outside scenarios project zero reward income", () => {
  const { valuations } = rewardValuations([activeReward()], "1");

  const income = rewardIncomeAt(
    valuations,
    "0.02",
    "0.75",
    "1",
    false,
    SEVEN_DAYS,
  );

  expect(income.totalB).toBe("0");
  expect(income.perRewardB).toEqual(["0"]);
});

it("a quote-token reward values at v_R = 1 without a conversion", () => {
  // B trades at 3 USD here: a naive priceUsd/priceUsdB conversion would
  // divide 2.75/3; the quote-token rule must bypass it entirely.
  const rewards = [
    activeReward({ isQuoteToken: true, priceUsd: "2.75", vaultBalanceRaw: BigInt("10000000000000") }),
  ];

  const { states } = rewardModelingStates(rewards, "3");
  expect(states[0].priceUsd).toBe("1");
  expect(states[0].state).toBe("modeled");

  const { valuations } = rewardValuations(rewards, "3");
  const income = rewardIncomeAt(valuations, "0.02", "0.75", "1", true, SEVEN_DAYS);

  // min(604800 × 1 token/s, 10000000 human) = 604800 tokens,
  // × 0.02 × 0.75 × v_R 1 = 9072 B.
  expect(income.totalB).toBe("9072");
});
