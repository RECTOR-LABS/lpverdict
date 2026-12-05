/**
 * Interval-censored time-in-range (Task 11; SPEC-BE §6.6, §10.1).
 *
 * A one-minute bar pins the pool price path only at its extremes, so
 * price-in-range per interval is an interval, not a point: entirely
 * inside → 1, entirely outside → 0, straddling a bound → [0,1]. A
 * missing interval (not returned even with include_empty_intervals=true)
 * stays censored too — it widens uncertainty instead of being skipped or
 * counted as zero. An empty zero-swap interval is valid pool state: it
 * classifies normally on its forward-filled OHLC, counts as returned,
 * contributes zero volume and never counts as swap coverage.
 */

import { cmpDec, divDec, type Dec } from "@/econ/units";

/** One expected one-minute OHLCV interval of pool price and volume. */
export type Bar = {
  /** Interval open time, epoch seconds, UTC. */
  intervalStartUtc: number;
  open: Dec;
  high: Dec;
  low: Dec;
  close: Dec;
  /** Swap volume in the pool's quote token (B); "0" for empty/missing. */
  volumeB: Dec;
  /** Returned by the API as a forward-filled zero-swap interval. */
  empty: boolean;
  /** Not returned at all; synthesized by the loader to fill the grid. */
  missing: boolean;
};

/** Censored time-in-range and coverage counts over one expected grid. */
export type TirSummary = {
  tirMin: Dec;
  tirMax: Dec;
  returnedCoverage: Dec;
  swapCoverage: Dec;
  missingCount: number;
};

/** `count / n` as a canonical `Dec`. */
function ratio(count: number, n: number): Dec {
  return divDec(String(count), String(n));
}

/**
 * Classify each expected one-minute interval against the range
 * `[pLower, pUpper]` and aggregate (§6.6): `TIR_min =
 * count(definitely inside)/n`, `TIR_max = count(not definitely
 * outside)/n` with `n = expectedMinutes`; missing bars widen (toward
 * `TIR_max`, never `TIR_min`) and count toward the `returnedCoverage`
 * shortfall. The straddling case stays an interval `[0,1]` — high/low
 * alone cannot decide whether the path crossed a bound, so it is
 * reflected only in the min/max gap, never as a point estimate.
 */
export function classifyIntervals(
  bars: Bar[],
  expectedMinutes: number,
  pLower: Dec,
  pUpper: Dec,
): TirSummary {
  if (!Number.isInteger(expectedMinutes) || expectedMinutes < 1) {
    throw new RangeError(
      `expectedMinutes must be a positive integer, got ${expectedMinutes}`,
    );
  }
  if (cmpDec(pLower, pUpper) > 0) {
    throw new RangeError(`pLower must not exceed pUpper, got ${pLower} > ${pUpper}`);
  }

  let definitelyInside = 0;
  let notDefinitelyOutside = 0;
  let returned = 0;
  let withSwaps = 0;
  let missingCount = 0;

  for (const bar of bars) {
    if (bar.missing) {
      missingCount++;
      notDefinitelyOutside++;
      continue;
    }
    returned++;
    if (!bar.empty) withSwaps++;
    if (cmpDec(bar.low, pLower) >= 0 && cmpDec(bar.high, pUpper) <= 0) {
      definitelyInside++;
      notDefinitelyOutside++;
    } else if (cmpDec(bar.high, pLower) >= 0 && cmpDec(bar.low, pUpper) <= 0) {
      notDefinitelyOutside++;
    }
  }

  return {
    tirMin: ratio(definitelyInside, expectedMinutes),
    tirMax: ratio(notDefinitelyOutside, expectedMinutes),
    returnedCoverage: ratio(returned, expectedMinutes),
    swapCoverage: ratio(withSwaps, expectedMinutes),
    missingCount,
  };
}
