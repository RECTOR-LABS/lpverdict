/**
 * Active-liquidity shares (SPEC-BE §6.5). `L_other` is everyone else in the
 * pool: the pool's active liquidity minus the position's own in-range
 * liquidity. Because other LPs' liquidity is invariant under a principal-only
 * rebalance or reduce, the post-action share rebuilds its denominator as
 * `L_other + L'_if_active` — the pre-action pool total is never reused
 * blindly. A position out of range holds no active liquidity, so its share
 * is exactly `"0"`.
 */

import { divDec, type Dec } from "./units";

/** Share scale: six fractional digits, half-up — receipt share precision. */
const SHARE_SCALE = 6;

/**
 * `L_other = L_pool − L_if_active` (§6.5).
 *
 * @throws RangeError when the position's own active liquidity exceeds the
 *   pool's — a caller bug, since the pool's active liquidity includes it.
 */
export function otherLiquidity(poolActiveL: bigint, positionLIfActive: bigint): bigint {
  if (poolActiveL < positionLIfActive) {
    throw new RangeError("pool active liquidity must not fall below the position's own");
  }
  return poolActiveL - positionLIfActive;
}

/**
 * Post-action active share (§6.5): `activeLAfter / (L_other + activeLAfter)`
 * at six fractional digits, half-up; `"0"` whenever the position is out of
 * range, and `"0"` for the degenerate all-zero pool (no denominator, no
 * share to report).
 */
export function postActionShare(activeLAfter: bigint, otherL: bigint, inRange: boolean): Dec {
  if (activeLAfter < BigInt(0) || otherL < BigInt(0)) {
    throw new RangeError("liquidity values must be nonnegative");
  }
  if (!inRange) return "0";
  const total = otherL + activeLAfter;
  if (total === BigInt(0)) return "0";
  return divDec(activeLAfter.toString(), total.toString(), SHARE_SCALE);
}
