import { expect, it } from "vitest";
import {
  addDec,
  adjustDecimals,
  divDec,
  mulDec,
  priceToSqrtPriceX64,
  sqrtPriceX64ToPrice,
  subDec,
} from "@/econ/units";
import { positionAmounts } from "@/econ/position";

const Q64 = BigInt(1) << BigInt(64);
const L = BigInt(10) ** BigInt(12);
// Fixture: 6/6 decimals, P0 = "100" → s = 10×2^64, bounds 50/200.
const s0 = priceToSqrtPriceX64("100", 6, 6);
const sLower = priceToSqrtPriceX64("50", 6, 6);
const sUpper = priceToSqrtPriceX64("200", 6, 6);

/** Signed relative difference of `a` against reference `ref`. */
function rel(a: string, ref: string): number {
  return Math.abs(Number(subDec(a, ref))) / Math.abs(Number(ref));
}

it("CLMM center/boundary amounts: balanced at center, single-token at and beyond the bounds", () => {
  expect(s0).toBe(BigInt(10) * Q64); // exact square: no floor drift in the fixture

  const center = positionAmounts(L, s0, sLower, sUpper, 6, 6);
  expect(center.amountARaw > BigInt(0)).toBe(true);
  expect(center.amountBRaw > BigInt(0)).toBe(true);
  expect(rel(center.vLpB, "5857864.376269")).toBeLessThan(1e-12);

  // Symmetry at the geometric center (P0 = √(50×200)): the A side valued at
  // P0 equals the B side. Exact string equality is unattainable — x and y
  // are independent roundings of irrational-derived quotients, and
  // round(P·x) ≠ P·round(x) at every fixed scale — so the identity is
  // asserted at the precision the interface exposes (raw granules).
  const xHuman = adjustDecimals(center.amountARaw, 6);
  const yHuman = adjustDecimals(center.amountBRaw, 6);
  expect(rel(mulDec(xHuman, "100"), yHuman)).toBeLessThan(1e-10);
  // The same identity at valuation precision, where the quotient path keeps
  // 18 fractional digits: at the center vLpB = 2·y, so vLpB/200 plays x and
  // vLpB/2 plays y, and x·P still reconstructs y.
  expect(rel(mulDec(divDec(center.vLpB, "200"), "100"), divDec(center.vLpB, "2"))).toBeLessThan(1e-12);

  const atLower = positionAmounts(L, sLower, sLower, sUpper, 6, 6);
  expect(atLower.amountBRaw).toBe(BigInt(0));
  expect(atLower.amountARaw > BigInt(0)).toBe(true);

  const atUpper = positionAmounts(L, sUpper, sLower, sUpper, 6, 6);
  expect(atUpper.amountARaw).toBe(BigInt(0));
  expect(atUpper.amountBRaw > BigInt(0)).toBe(true);

  // Outside the range the position stays single-token, pinned to the
  // nearest bound's composition.
  const below = positionAmounts(L, priceToSqrtPriceX64("40", 6, 6), sLower, sUpper, 6, 6);
  expect(below.amountBRaw).toBe(BigInt(0));
  expect(below.amountARaw).toBe(atLower.amountARaw);

  const above = positionAmounts(L, priceToSqrtPriceX64("250", 6, 6), sLower, sUpper, 6, 6);
  expect(above.amountARaw).toBe(BigInt(0));
  expect(above.amountBRaw).toBe(atUpper.amountBRaw);
});

it("Liquidity scaling: doubling L doubles amounts, never price or IL percentage", () => {
  const center = positionAmounts(L, s0, sLower, sUpper, 6, 6);
  const doubled = positionAmounts(BigInt(2) * L, s0, sLower, sUpper, 6, 6);

  // The exact quotients double exactly; integer rounding of the raw
  // granules (frac(x) = 0.345, frac(y) = 0.525) does not commute with ×2,
  // so the granules may differ by one unit after doubling.
  for (const [twice, once] of [
    [doubled.amountARaw, center.amountARaw],
    [doubled.amountBRaw, center.amountBRaw],
  ] as const) {
    const gap = twice - BigInt(2) * once;
    expect(gap < BigInt(0) ? -gap : gap).toBeLessThanOrEqual(BigInt(1));
  }
  expect(rel(doubled.vLpB, mulDec(center.vLpB, "2"))).toBeLessThan(1e-12);

  // §6.2 boundary identity: per-unit prices are scale-free.
  expect(sqrtPriceX64ToPrice(s0, 6, 6)).toBe("100");
  expect(rel(divDec(doubled.vLpB, "2000000"), divDec(center.vLpB, "1000000"))).toBeLessThan(1e-12);

  // An IL percentage measured from the same composition change is
  // scale-free: revalue at P = 80 against the center composition held.
  const ilPct = (l: bigint, rawA: bigint, rawB: bigint): string => {
    const at80 = positionAmounts(l, priceToSqrtPriceX64("80", 6, 6), sLower, sUpper, 6, 6);
    const hold = addDec(mulDec(adjustDecimals(rawA, 6), "80"), adjustDecimals(rawB, 6));
    return divDec(subDec(at80.vLpB, hold), hold);
  };
  const ilOnce = ilPct(L, center.amountARaw, center.amountBRaw);
  const ilTwice = ilPct((BigInt(2) * L), doubled.amountARaw, doubled.amountBRaw);
  expect(Number(ilOnce)).toBeLessThan(0); // sanity: IL at P = 80 is a loss
  expect(rel(ilTwice, ilOnce)).toBeLessThan(1e-8);
});
