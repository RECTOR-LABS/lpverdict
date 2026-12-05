/**
 * Baselines and divergence loss (SPEC-BE §6.8, §10.1).
 *
 * The two comparators every scenario cell is measured against: HODL of
 * the current composition and the constant-product passive-LP baseline.
 * All inputs and outputs are human-unit `Dec` values; the arithmetic is
 * the shared fixed-point path in `@/econ/units` — no float enters a
 * hashed value.
 */

import { addDec, divDec, mulDec, sqrtDec, subDec, type Dec } from "@/econ/units";

/**
 * Current-composition HODL at the scenario price (§6.8):
 * `V_HODL(P) = x0·P + y0`, with the opening inventory `x0, y0` in
 * human units.
 */
export function hodlValue(x0: Dec, y0: Dec, P: Dec): Dec {
  return addDec(mulDec(x0, P), y0);
}

/**
 * Divergence loss against HODL at the scenario price (§6.8):
 * `IL = V_LP − V_HODL` and `IL_pct = IL / V_HODL`. Negative IL means
 * underperformance versus holding — not necessarily an absolute loss
 * from the original deposit.
 */
export function ilAndPct(
  vLp: Dec,
  vHodl: Dec,
): { il: Dec; ilPct: Dec } {
  const il = subDec(vLp, vHodl);
  return { il, ilPct: divDec(il, vHodl) };
}

/**
 * Passive-LP baseline (§6.8): a constant-product full-range position
 * initialized with the same principal value `V0` split 50/50 at `P0`,
 * `V_passive(P) = V0 × √(P/P0)` — shown before fees, rewards and costs,
 * and equal to `V0` at `P0`.
 */
export function passiveValue(v0: Dec, P: Dec, P0: Dec): Dec {
  return mulDec(v0, sqrtDec(divDec(P, P0)));
}

/**
 * Opening-time boundary for HODL claims (§6.8, §10.1): a known
 * opening time permits every HODL comparison; an unknown one (`null`)
 * blocks original-deposit HODL and actual-history claims while
 * current-composition scenarios stay evaluated. Whether the note is
 * carried on the receipt is the arms builder's concern (Task 37's
 * `excludedComponents`), not this kernel's.
 */
export function hodlScope(openingTimeUtc: number | null): { depositHodlAllowed: boolean } {
  return { depositHodlAllowed: openingTimeUtc !== null };
}
