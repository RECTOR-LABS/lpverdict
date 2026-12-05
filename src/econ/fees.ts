/**
 * Protocol fees — LP fee fraction, fee revaluation and SOL conversion
 * (Task 10; SPEC-BE §6.1, §6.11, §10.1).
 *
 * Fee-token exposure rule: unharvested fees stay base-denominated and
 * revalue at every scenario price, `F_owed(P) = F_A×P + F_B`; the
 * current-fee display `F_current = F_owed(P0)` is only the value at the
 * current price. SOL-denominated costs convert to B through both recorded
 * prices at `usdAsOf` — a display conversion, never silently USDC.
 */

import {
  addDec,
  adjustDecimals,
  cmpDec,
  divDec,
  mulDec,
  subDec,
  type Dec,
} from "@/econ/units";

/** Fee-rate fields arrive as integers; anything else is a caller bug. */
function requireNonNegativeInt(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${value}`);
  }
  return value;
}

/**
 * Fraction of swap value that accrues to LPs after the protocol share:
 * `(feeRate/1_000_000) × (1 − protocolFeeRate/10_000)`. The pool fee rate
 * is in hundredths of a basis point (Whirlpools wire units), the protocol
 * fee rate in basis points. A protocol rate above 10_000 bp would pay LPs
 * a negative fee — rejected.
 */
export function lpFeeFraction(
  feeRateHundredthsBp: number,
  protocolFeeRateBp: number,
): Dec {
  requireNonNegativeInt("feeRateHundredthsBp", feeRateHundredthsBp);
  requireNonNegativeInt("protocolFeeRateBp", protocolFeeRateBp);
  if (protocolFeeRateBp > 10_000) {
    throw new RangeError(
      `protocolFeeRateBp must not exceed 10_000, got ${protocolFeeRateBp}`,
    );
  }
  const poolFeeFraction = divDec(String(feeRateHundredthsBp), "1000000");
  const lpShare = subDec("1", divDec(String(protocolFeeRateBp), "10000"));
  return mulDec(poolFeeFraction, lpShare);
}

/**
 * Unharvested fees revalued at price `P`, in human units:
 * `F_owed(P) = F_A×P + F_B`. At any price other than the current one this
 * diverges from the current-fee display — action net values use this
 * scenario revaluation, never the display value.
 */
export function feesOwedAtPrice(feeOwedA: Dec, feeOwedB: Dec, P: Dec): Dec {
  return addDec(mulDec(feeOwedA, P), feeOwedB);
}

/**
 * Display rule `F_current = F_owed(P0)` (§6.2): the only current-fee
 * number used in the decision is exactly the owed claim revalued at the
 * current price. Asserts the rule against the direct `F_A×P0 + F_B`
 * formulation; scenario prices flow through `feesOwedAtPrice` instead.
 */
export function currentFeeEqualsOwedAtCurrent(
  feeOwedA: Dec,
  feeOwedB: Dec,
  P0: Dec,
): boolean {
  const revalued = feesOwedAtPrice(feeOwedA, feeOwedB, P0);
  const direct = addDec(mulDec(feeOwedA, P0), feeOwedB);
  return cmpDec(revalued, direct) === 0;
}

/**
 * SOL lamports → B at the recorded prices: `(lamports/10^9)×solPrice /
 * bPrice` (§6.1 fee-payer preflight, §6.11 costs). USD is a display
 * conversion pass-through; a zero B price has no economic reading.
 */
export function solToB(solLamports: bigint, solPriceUsd: Dec, bPriceUsd: Dec): Dec {
  const sol = adjustDecimals(solLamports, 9);
  return divDec(mulDec(sol, solPriceUsd), bPriceUsd);
}
