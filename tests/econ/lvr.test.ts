import { expect, it } from "vitest";
import { positionAmounts } from "@/econ/position";
import { adjustDecimals, priceToSqrtPriceX64, sqrtPriceX64ToPrice, subDec } from "@/econ/units";
import {
  breakEvenVolume,
  dVLpDp,
  finalValue,
  lvrCoverageGate,
  lvrRateBPerSecond,
  realizedDailyVariance,
} from "@/econ/lvr";
import type { Bar } from "@/econ/tir";

const Q64 = BigInt(1) << BigInt(64);
// Task 9 fixture: 6/6 decimals, L = 10^12 raw, P0 = 100 (s = 10 × 2^64).
const Lraw = BigInt(10) ** BigInt(12);
const s0 = BigInt(10) * Q64;
// Human liquidity of the fixture at the module's fixed-point scale
// (raw granules ÷ 10^6 for the 6/6 pair, × 10^DEC_SCALE).
const lambdaFixed = BigInt(10) ** BigInt(24);
const sigmaDay2 = 0.0004; // 2% daily volatility

/** Signed relative difference of `a` against reference `ref`. */
function rel(a: number, ref: number): number {
  return Math.abs(a - ref) / Math.abs(ref);
}

/** Minute bar at `minute` offset from a UTC midnight grid start. */
function bar(gridStartUtc: number, minute: number, withSwaps: boolean): Bar {
  return {
    intervalStartUtc: gridStartUtc + minute * 60,
    open: "100",
    high: "101",
    low: "99",
    close: "100",
    volumeB: withSwaps ? "1000" : "0",
    empty: !withSwaps,
    missing: false,
  };
}

/** A contiguous grid of `minutes` one-minute bars, the first `active` with swaps. */
function grid(minutes: number, active: number): Bar[] {
  // UTC midnight grid start: minute offsets map cleanly onto UTC days.
  const start = Date.UTC(2026, 11, 1) / 1000;
  const bars: Bar[] = [];
  for (let i = 0; i < minutes; i++) bars.push(bar(start, i, i < active));
  return bars;
}

it("constant-product special case: the in-range rate reduces to σ²V/8", () => {
  // Bounds from the Task 9 fixture scaled to the full range (sL = 1,
  // sU = 2^127): at P0 the position is effectively constant-product,
  // so §6.9's σ²L√P/4 must match σ²V/8 within 1e-12 relative.
  const fullLower = BigInt(1);
  const fullUpper = BigInt(1) << BigInt(127);
  const vLpB = positionAmounts(Lraw, s0, fullLower, fullUpper, 6, 6).vLpB;
  const rate = lvrRateBPerSecond(sigmaDay2, lambdaFixed, "100");
  const reference = (sigmaDay2 * Number(vLpB)) / 8;
  expect(rel(Number(rate), reference)).toBeLessThan(1e-12);
});

it("zero volatility produces a zero rate", () => {
  expect(lvrRateBPerSecond(0, lambdaFixed, "100")).toBe("0");
});

it("out-of-range positions produce a zero instantaneous rate (dx/dP = 0)", () => {
  // §6.9: out of range, dx/dP = 0, so the instantaneous in-range LVR
  // rate is zero. The caller owns the range gate and feeds the rate
  // kernel the position's variance-bearing scale: above the upper
  // bound the A inventory is zero (dVLpDp = 0), below the lower bound
  // it is frozen — positionAmounts holds amountARaw constant across
  // sub-range prices, so dx/dP = 0 and the substitution is 0.
  const sL = priceToSqrtPriceX64("50", 6, 6);
  const sU = priceToSqrtPriceX64("200", 6, 6);
  expect(dVLpDp(lambdaFixed, BigInt(1) << BigInt(128), sL, sU)).toBe("0");
  const at40 = positionAmounts(Lraw, priceToSqrtPriceX64("40", 6, 6), sL, sU, 6, 6);
  const at30 = positionAmounts(Lraw, priceToSqrtPriceX64("30", 6, 6), sL, sU, 6, 6);
  expect(at40.amountARaw).toBe(at30.amountARaw);
  expect(lvrRateBPerSecond(sigmaDay2, BigInt(0), "40")).toBe("0");
});

it("finite-difference check: the numeric derivative agrees with dVLpDp", () => {
  const delta = s0 >> BigInt(40); // relative perturbation ~ 9e-13
  const fullLower = BigInt(1);
  const fullUpper = BigInt(1) << BigInt(127);

  // Full range: dV/dP = x, the constant-product A inventory.
  const vPlus = positionAmounts(Lraw, s0 + delta, fullLower, fullUpper, 6, 6).vLpB;
  const vMinus = positionAmounts(Lraw, s0 - delta, fullLower, fullUpper, 6, 6).vLpB;
  const pPlus = sqrtPriceX64ToPrice(s0 + delta, 6, 6);
  const pMinus = sqrtPriceX64ToPrice(s0 - delta, 6, 6);
  const numeric = Number(subDec(vPlus, vMinus)) / Number(subDec(pPlus, pMinus));
  const analytic = Number(dVLpDp(lambdaFixed, s0, fullLower, fullUpper));
  expect(rel(numeric, analytic)).toBeLessThan(1e-6);

  // Bounded position inside its range: same derivative branch through
  // the Task 9 fixture bounds 50/200.
  const sL = priceToSqrtPriceX64("50", 6, 6);
  const sU = priceToSqrtPriceX64("200", 6, 6);
  const bPlus = positionAmounts(Lraw, s0 + delta, sL, sU, 6, 6).vLpB;
  const bMinus = positionAmounts(Lraw, s0 - delta, sL, sU, 6, 6).vLpB;
  const boundedNumeric = Number(subDec(bPlus, bMinus)) / Number(subDec(pPlus, pMinus));
  const boundedAnalytic = Number(dVLpDp(lambdaFixed, s0, sL, sU));
  expect(rel(boundedNumeric, boundedAnalytic)).toBeLessThan(1e-6);

  // Below the range the true value function is linear in P with the
  // frozen A inventory as slope: dV/dP = x(P_lower). The numeric FD is
  // not available here — positionAmounts pins its valuation to the
  // clamped bound (§6.2) — so the slope is checked against the frozen
  // composition directly.
  const sBelow = priceToSqrtPriceX64("40", 6, 6);
  const atLower = positionAmounts(Lraw, sL, sL, sU, 6, 6);
  const belowAnalytic = Number(dVLpDp(lambdaFixed, sBelow, sL, sU));
  // amountARaw carries Task 9's ±1-raw-unit granule rounding (half a
  // unit on x_raw ≈ 7×10^7 granules ≈ 7e-9 relative), so the identity
  // holds at granule, not valuation, precision.
  expect(rel(belowAnalytic, Number(adjustDecimals(atLower.amountARaw, 6)))).toBeLessThan(1e-9);
});

it("final value is the path value, LVR never subtracted", () => {
  expect(finalValue("5857.86", "123.45")).toBe("5857.86");
  expect(finalValue("5857.86", null)).toBe("5857.86");
});

it("break-even volume divides the rate by the scenario denominator", () => {
  // f_LP × s0 × t × c = 0.1 × 50 × 0.5 × 1 = 2.5.
  expect(breakEvenVolume("1000", "0.1", "50", "0.5", "1")).toBe("400");
});

it("break-even volume is null when a denominator factor is zero", () => {
  expect(breakEvenVolume("1000", "0", "50", "0.5", "1")).toBeNull();
  expect(breakEvenVolume("1000", "0.1", "0", "0.5", "1")).toBeNull();
  expect(breakEvenVolume("1000", "0.1", "50", "0", "1")).toBeNull();
  expect(breakEvenVolume("1000", "0.1", "50", "0.5", "0")).toBeNull();
});

it("realized daily variance scales the per-minute second moment to a day", () => {
  // |r| = 1e-5 every minute: Σr²/n × 1440 = 1.44e-7.
  const returns: number[] = [];
  for (let i = 0; i < 1440; i++) returns.push(i % 2 === 0 ? 1e-5 : -1e-5);
  const variance = realizedDailyVariance(returns);
  expect(variance).not.toBeNull();
  expect(rel(variance as number, 1.44e-7)).toBeLessThan(1e-12);
});

it("realized daily variance is null without usable returns", () => {
  expect(realizedDailyVariance([])).toBeNull();
  expect(realizedDailyVariance([0.001, Number.NaN, -0.002])).toBeNull();
});

it("enables the LVR diagnostic at sufficient swap coverage and UTC days", () => {
  // Seven-day window for a five-day-old pool: 7200 expected minutes,
  // 85% with swaps spanning five distinct UTC days.
  const gate = lvrCoverageGate(grid(7 * 1440 - 2 * 1440, Math.round(0.85 * 5 * 1440)));
  expect(gate.enabled).toBe(true);
});

it("suppresses the diagnostic when swap coverage is below the minimum", () => {
  const gate = lvrCoverageGate(grid(5 * 1440, Math.round(0.75 * 5 * 1440)));
  expect(gate.enabled).toBe(false);
  expect(gate.reason).toBeDefined();
});

it("suppresses the diagnostic when fewer than three UTC days have swap data", () => {
  // Coverage 1.0 over a two-day span — the day gate still blocks.
  const gate = lvrCoverageGate(grid(2 * 1440, 2 * 1440));
  expect(gate.enabled).toBe(false);
  expect(gate.reason).toBeDefined();
});

it("suppresses the diagnostic without any bars", () => {
  const gate = lvrCoverageGate([]);
  expect(gate.enabled).toBe(false);
  expect(gate.reason).toBeDefined();
});
