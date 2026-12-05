/**
 * LVR / adverse-selection diagnostic (SPEC-BE §6.9, ADR-11 row 7,
 * §10.1). A stretch diagnostic, never part of verdict math.
 *
 * Under the diffusion approximation an in-range CLMM position loses
 * `LVR_rate = (σ_day² × P² / 2) × |dx/dP| = σ² × Λ × √P / 4` per
 * second, with `Λ` the position's human-unit liquidity. Out of range
 * `dx/dP = 0`, so the instantaneous in-range rate is zero — there are
 * no swap fees either. For a constant-product position the formula
 * reduces to `σ²V/8`. The rate is a model-based instantaneous figure,
 * not observed toxic flow, and it is never subtracted from LP value:
 * the price-path valuation already embodies the cost of trading at
 * stale prices.
 *
 * Unit conventions for this module:
 * - Liquidity arguments are the position's human-unit liquidity `Λ`
 *   held as a raw fixed-point bigint at `DEC_SCALE`
 *   (`Λ × 10^DEC_SCALE`). A caller holding on-chain raw granules
 *   converts with `Λ = L_raw / 10^((decimalsA+decimalsB)/2)` — the
 *   same geometric-mean conversion the anomaly sampler uses, exact via
 *   an integer square root for odd decimal sums.
 * - `dVLpDp` square-root-price arguments are Q64.64 values referenced
 *   to the human price (`√P_human × 2^64`); they coincide with the
 *   on-chain values when both tokens share decimals, and callers with
 *   unequal decimals pre-scale by `10^((decimalsB−decimalsA)/2)`.
 */

import type { Bar } from "@/econ/tir";
import { loadPolicy, policyNumberAsDec } from "@/econ/policy";
import { adjustDecimals, cmpDec, DEC_SCALE, divDec, mulDec, sqrtDec, type Dec } from "@/econ/units";

const Q64 = BigInt(1) << BigInt(64);
const MINUTES_PER_DAY = 1440;

export type LvrGate = { enabled: boolean; reason?: string };

/**
 * Realized daily variance `σ_day²` from interval log returns (§6.9).
 * The input is one log return per one-minute bar over the coverage
 * window; the second moment `Σr²/n` (realized-variance convention, no
 * mean removal — the squared mean is negligible at minute scale) is
 * scaled by the minutes per day under the i.i.d. diffusion model.
 * Returns `null` when the returns are absent or carry a non-finite
 * value — a corrupted sample suppresses the diagnostic instead of
 * feeding it garbage.
 */
export function realizedDailyVariance(logReturns: number[]): number | null {
  if (logReturns.length === 0) return null;
  let sumSquares = 0;
  for (const r of logReturns) {
    if (!Number.isFinite(r)) return null;
    sumSquares += r * r;
  }
  return (sumSquares / logReturns.length) * MINUTES_PER_DAY;
}

/**
 * Render a finite nonnegative variance as a canonical `Dec` at the
 * internal scale — the one float-to-Dec crossing in the module, kept
 * here so no exponent-notation float can reach a hashed value.
 */
function sigmaToDec(sigmaDay2: number): Dec {
  if (!Number.isFinite(sigmaDay2) || sigmaDay2 < 0) {
    throw new RangeError(`sigmaDay2 must be a finite nonnegative number, got ${sigmaDay2}`);
  }
  return sigmaDay2.toFixed(DEC_SCALE);
}

/**
 * Instantaneous LVR rate for an in-range position, in human B per
 * second (§6.9): `σ_day² × Λ × √P / 4`. `L` is the human-unit
 * liquidity at the module's fixed-point scale (see the module doc);
 * `σ_day²` arrives as a number from `realizedDailyVariance` and is
 * quantized to the internal scale before any `Dec` arithmetic, so the
 * result is a canonical decimal, never a float. Constant-product
 * positions reduce to `σ²V/8`. The caller gates on range state: out of
 * range `dx/dP = 0` and the rate substitution is zero.
 */
export function lvrRateBPerSecond(sigmaDay2: number, L: bigint, P: Dec): Dec {
  if (L < BigInt(0)) throw new RangeError("liquidity must be nonnegative");
  const rate = mulDec(sigmaToDec(sigmaDay2), mulDec(adjustDecimals(L, DEC_SCALE), sqrtDec(P)));
  return divDec(rate, "4");
}

/**
 * Analytic `dV_LP/dP` in human B per human price — the finite-
 * difference reference for the §10.1 derivative check. In range the
 * derivative is the A inventory `Λ(1/√P − 1/√P_upper)`; below the
 * lower bound the inventory is frozen at its lower-bound composition,
 * so the value is linear in `P` with that composition as slope; above
 * the upper bound the position is pure B and the derivative is zero.
 */
export function dVLpDp(L: bigint, s: bigint, sL: bigint, sU: bigint): Dec {
  if (s <= BigInt(0) || sL <= BigInt(0) || sU <= BigInt(0)) {
    throw new RangeError("square-root prices must be positive");
  }
  if (sL > sU) throw new RangeError("bounds out of order: sL must not exceed sU");
  if (L < BigInt(0)) throw new RangeError("liquidity must be nonnegative");
  if (s >= sU) return "0";
  const sc = s < sL ? sL : s;
  // dV/dP = Λ · 2^64 · (sU − s_c)/(s_c·sU), evaluated once at the
  // internal scale from the fixed-point liquidity.
  return mulDec(
    adjustDecimals(L, DEC_SCALE),
    divDec((Q64 * (sU - sc)).toString(), (sc * sU).toString()),
  );
}

/**
 * Scenario break-even pool volume (§6.9): `V_be = LVR_rate /
 * (f_LP × s0 × t × c)`, compared against historical volume scenarios
 * and labeled meaningless by the caller when the denominator vanishes —
 * here: `null` when any denominator factor is `0`.
 */
export function breakEvenVolume(
  lvrRate: Dec,
  fLp: Dec,
  s0: Dec,
  tir: Dec,
  coverage: Dec,
): Dec | null {
  let denominator = fLp;
  for (const factor of [s0, tir, coverage]) {
    if (cmpDec(factor, "0") === 0) return null;
    denominator = mulDec(denominator, factor);
  }
  if (cmpDec(denominator, "0") === 0) return null;
  return divDec(lvrRate, denominator);
}

/**
 * The scenario cell's final value: the price-path LP valuation
 * unchanged, whatever the diagnostic says (§6.9 no-double-count
 * guarantee — LVR is never subtracted from LP value again).
 */
export function finalValue(pathValue: Dec, lvr: Dec | null): Dec {
  void lvr;
  return pathValue;
}

/**
 * Coverage gate for the LVR diagnostic (§6.9, ADR-11 row 7): enabled
 * iff swap coverage over the bars' span is at least the ratified
 * `swapCoverageLvrMin` **and** at least `lvrMinUtcDays` distinct UTC
 * days carry swap data (both from `config/policy.json`). `bars` is
 * the window's expected one-minute grid as the loader produces it —
 * missing minutes are synthesized bars with `missing: true`. Coverage
 * runs over the grid's own span, so a pool younger than seven days is
 * judged on the history it has; whether that history is long enough
 * for a verdict at all is §6.15's `INSUFFICIENT_HISTORY` concern, not
 * this gate's. Suppression is the typed, silent-diagnostic-off path —
 * the reason text is for the receipt's `lvrGate`, never a verdict.
 */
export function lvrCoverageGate(bars: Bar[]): LvrGate {
  const policy = loadPolicy();
  if (bars.length === 0) {
    return { enabled: false, reason: "no swap-minute bars in the evaluation window" };
  }
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  let withSwaps = 0;
  const utcDays = new Set<number>();
  for (const bar of bars) {
    first = Math.min(first, bar.intervalStartUtc);
    last = Math.max(last, bar.intervalStartUtc);
    if (!bar.missing && !bar.empty) {
      withSwaps++;
      utcDays.add(Math.floor(bar.intervalStartUtc / 86400));
    }
  }
  const expectedMinutes = (last - first) / 60 + 1;
  const swapCoverage = divDec(String(withSwaps), String(expectedMinutes));
  const swapCoverageLvrMin = policyNumberAsDec(policy.swapCoverageLvrMin);
  if (cmpDec(swapCoverage, swapCoverageLvrMin) < 0) {
    return {
      enabled: false,
      reason: `swap coverage ${swapCoverage} over ${expectedMinutes} expected minutes is below the ${swapCoverageLvrMin} LVR minimum`,
    };
  }
  if (utcDays.size < policy.lvrMinUtcDays) {
    return {
      enabled: false,
      reason: `${utcDays.size} UTC days with swap data are below the ${policy.lvrMinUtcDays}-day LVR minimum`,
    };
  }
  return { enabled: true };
}
