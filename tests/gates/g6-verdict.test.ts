import { describe, expect, it } from "vitest";

import { rewardGateVerdict } from "../../scripts/gates/g6-rewards";

// The G6 verdict rule (SPEC-BE §9.6, fails closed): the pinned states the
// gate must never misjudge — record-and-arm (ADR-6) is ADDITIVE to the
// verdict, so a blocked evaluation (unsupported reward program or an
// unpriceable active reward) fails the gate even when the priced rewards
// alone would look sane, and a reward-free pool passes cleanly.
const REWARD_VALUATION_UNSUPPORTED = "REWARD_VALUATION_UNSUPPORTED";

const base = {
  activeCount: 1,
  pricedActiveCount: 1,
  sevenDayRewardValueB: "1209.6",
  ratio: "0.01",
  flagged: false,
  blocked: null,
};

describe("rewardGateVerdict", () => {
  it("passes a reward-free pool cleanly (no active slots, nothing armed)", () => {
    const verdict = rewardGateVerdict({ ...base, activeCount: 0, pricedActiveCount: 0, sevenDayRewardValueB: "0" });
    expect(verdict).toEqual({ pass: true, reasons: [] });
  });

  it("passes a priced, in-line active reward", () => {
    const verdict = rewardGateVerdict(base);
    expect(verdict).toEqual({ pass: true, reasons: [] });
  });

  it("fails closed on an unsupported reward program even when the reward prices fine", () => {
    const verdict = rewardGateVerdict({ ...base, blocked: REWARD_VALUATION_UNSUPPORTED });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.some((reason) => reason.includes(REWARD_VALUATION_UNSUPPORTED))).toBe(true);
  });

  it("fails closed on an unpriceable active reward", () => {
    const verdict = rewardGateVerdict({
      ...base,
      pricedActiveCount: 0,
      sevenDayRewardValueB: "0",
      blocked: REWARD_VALUATION_UNSUPPORTED,
    });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.some((reason) => reason.includes(REWARD_VALUATION_UNSUPPORTED))).toBe(true);
  });

  it("fails a priced+unpriceable mix: the priced sum cannot carry the blocked reward", () => {
    const verdict = rewardGateVerdict({ ...base, blocked: REWARD_VALUATION_UNSUPPORTED });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.some((reason) => reason.includes("fails closed"))).toBe(true);
  });

  it("fails when no active reward is priceable — the sanity is not measurable", () => {
    const verdict = rewardGateVerdict({ ...base, pricedActiveCount: 0, sevenDayRewardValueB: "0" });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.some((reason) => reason.includes("not measurable"))).toBe(true);
  });

  it("fails when the measured ratio is grossly out of line", () => {
    const verdict = rewardGateVerdict({ ...base, ratio: "30.24", flagged: true });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.some((reason) => reason.includes("flagged"))).toBe(true);
  });

  it("fails when the measured value collapses to zero over priced actives", () => {
    const verdict = rewardGateVerdict({ ...base, sevenDayRewardValueB: "0" });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.some((reason) => reason.includes("collapsed"))).toBe(true);
  });

  it("fails closed with both reasons stacked (flagged AND blocked)", () => {
    const verdict = rewardGateVerdict({
      ...base,
      ratio: "2",
      flagged: true,
      blocked: REWARD_VALUATION_UNSUPPORTED,
    });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons).toHaveLength(2);
  });
});
