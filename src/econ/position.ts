/**
 * CLMM position token amounts and principal value (SPEC-BE §6.2).
 *
 * Pure kernel math over Q64.64 square-root prices: given position liquidity
 * `L` (raw units), the current square-root price and the position bounds, it
 * returns the two token amounts and the LP principal value in B.
 *
 * Every quotient is evaluated once in exact integer arithmetic and rounded
 * only at the boundary it feeds (§6.1: display rounding occurs last) — the
 * valuation keeps 18 fractional digits while the raw granules round to
 * whole base units.
 */

import {
  addDec,
  divDec,
  mulDec,
  sqrtPriceX64ToPrice,
  type Dec,
} from "./units";

const Q64 = BigInt(1) << BigInt(64);

export interface PositionAmounts {
  /** Token A inventory in raw base units. */
  amountARaw: bigint;
  /** Token B inventory in raw base units. */
  amountBRaw: bigint;
  /** LP principal value `x·P + y` in human B units. */
  vLpB: Dec;
}

/**
 * Token amounts and principal value for a CLMM position (SPEC-BE §6.2).
 *
 * `s`, `sL`, `sU` are Q64.64 square-root prices (current, lower bound,
 * upper bound); the current price is clamped into the bounds before any
 * arithmetic, so at/below `P_lower` the position is all A and at/above
 * `P_upper` all B.
 *
 * @throws RangeError on nonpositive square-root prices, unordered bounds,
 *   negative liquidity or negative decimal counts.
 */
export function positionAmounts(
  L: bigint,
  s: bigint,
  sL: bigint,
  sU: bigint,
  decimalsA: number,
  decimalsB: number,
): PositionAmounts {
  if (s <= BigInt(0)) throw new RangeError("sqrt price must be positive");
  if (sL <= BigInt(0)) throw new RangeError("lower sqrt bound must be positive");
  if (sU <= BigInt(0)) throw new RangeError("upper sqrt bound must be positive");
  if (sL > sU) throw new RangeError("bounds out of order: sL must not exceed sU");
  if (L < BigInt(0)) throw new RangeError("liquidity must be nonnegative");
  if (!Number.isInteger(decimalsA) || decimalsA < 0) {
    throw new RangeError("decimalsA must be a nonnegative integer");
  }
  if (!Number.isInteger(decimalsB) || decimalsB < 0) {
    throw new RangeError("decimalsB must be a nonnegative integer");
  }

  const sc = s < sL ? sL : s > sU ? sU : s;

  // Exact quotients (SPEC-BE §6.2, evaluated in Q64.64 integer algebra):
  //   x = L×(1/s_c − 1/sU) = 2^64·L·(sU − s_c)/(s_c·sU)  [raw A units]
  //   y = L×(s_c − sL)     = L·(s_c − sL)/2^64           [raw B units]
  const xNum = Q64 * L * (sU - sc);
  const xDen = sc * sU;
  const yNum = L * (sc - sL);
  const yDen = Q64;

  // Raw granules: the exact quotients rounded half-up to whole base units.
  const amountARaw = BigInt(divDec(xNum.toString(), xDen.toString(), 0));
  const amountBRaw = BigInt(divDec(yNum.toString(), yDen.toString(), 0));

  // Valuation: the same unrounded quotients at the internal 18-digit scale,
  // so no granule rounding leaks into the principal value.
  const xHuman = divDec(xNum.toString(), (xDen * BigInt(10) ** BigInt(decimalsA)).toString());
  const yHuman = divDec(yNum.toString(), (yDen * BigInt(10) ** BigInt(decimalsB)).toString());
  const price = sqrtPriceX64ToPrice(sc, decimalsA, decimalsB);
  const vLpB = addDec(mulDec(xHuman, price), yHuman);

  return { amountARaw, amountBRaw, vLpB };
}
