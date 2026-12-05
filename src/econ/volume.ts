/**
 * Volume windows, quantiles and scenario fee income (Task 12; SPEC-BE
 * §6.7, §10.1).
 *
 * Core volume scenarios come only from complete, nonoverlapping seven-day
 * UTC windows of minute OHLCV (§6.7): every expected minute must exist —
 * an empty zero-swap interval is a valid zero-volume observation, while a
 * missing interval invalidates its window. Incomplete windows are
 * excluded from quantiles rather than treated as zero volume, and fewer
 * than four complete windows yields no quantiles at all. Scenario fee
 * income is `F_h = I_a(P_h) × V_h^q × f_LP × s_a × t × c`, where endpoint
 * eligibility zeroes the whole product for cells whose scenario price
 * leaves the action's range (§10.1 "Out-of-range fees"): partial-period
 * accrual after leaving the range is not modeled.
 */

import type { Bar } from "@/econ/tir";
import { addDec, cmpDec, divDec, mulDec, subDec, type Dec } from "@/econ/units";

/** One nonoverlapping `windowDays`-day UTC window of minute bars. */
export type Window = { startUtc: number; bars: Bar[] };

/** §6.7/§6.15: below four complete windows there is no robust verdict. */
const completeWindowsMin = 4;

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_DAY = 86_400;

/**
 * Group minute bars into nonoverlapping `windowDays`-day UTC windows and
 * keep only the complete ones: every expected minute of the window must
 * exist exactly once and none of them may be missing.
 *
 * The grid is anchored at the most recent observed minute and laid
 * backwards, so the freshest data forms the most recent window. The
 * OHLCV loaders paginate back from `now` without boundary alignment; an
 * epoch-aligned grid would straddle both ends of such a retention span
 * and lose one complete window — a 28-day span would hold only three
 * complete windows six days out of seven, defeating §6.7's four-window
 * gate. Window starts remain exact UTC boundaries derived from the data,
 * not from the wall clock.
 *
 * A bar whose interval start is not minute-aligned is a loader bug, not
 * data. Duplicate-minute bars collapse in a keyed map and leave the
 * window short of `expectedMinutes`, so they can never pass as complete.
 */
export function completeWindows(bars: Bar[], windowDays: number = 7): Window[] {
  if (!Number.isInteger(windowDays) || windowDays < 1) {
    throw new RangeError(
      `windowDays must be a positive integer, got ${windowDays}`,
    );
  }
  const windowSeconds = windowDays * SECONDS_PER_DAY;
  const expectedMinutes = windowSeconds / SECONDS_PER_MINUTE;

  let anchor: number | undefined;
  for (const bar of bars) {
    const { intervalStartUtc } = bar;
    if (
      !Number.isInteger(intervalStartUtc) ||
      intervalStartUtc % SECONDS_PER_MINUTE !== 0
    ) {
      throw new RangeError(
        `bar intervalStartUtc must be minute-aligned epoch seconds, got ${intervalStartUtc}`,
      );
    }
    if (anchor === undefined || intervalStartUtc > anchor) {
      anchor = intervalStartUtc;
    }
  }
  if (anchor === undefined) return [];

  const byWindow = new Map<number, Map<number, Bar>>();
  for (const bar of bars) {
    const backMinutes = (anchor - bar.intervalStartUtc) / SECONDS_PER_MINUTE;
    const windowIndex = Math.floor(backMinutes / expectedMinutes);
    const startUtc =
      anchor + SECONDS_PER_MINUTE - (windowIndex + 1) * windowSeconds;
    let minutes = byWindow.get(startUtc);
    if (!minutes) {
      minutes = new Map();
      byWindow.set(startUtc, minutes);
    }
    minutes.set(bar.intervalStartUtc, bar);
  }

  const windows: Window[] = [];
  for (const [startUtc, minutes] of byWindow) {
    if (minutes.size !== expectedMinutes) continue;
    let missing = false;
    for (const bar of minutes.values()) {
      if (bar.missing) {
        missing = true;
        break;
      }
    }
    if (missing) continue;
    windows.push({
      startUtc,
      bars: [...minutes.values()].sort(
        (a, b) => a.intervalStartUtc - b.intervalStartUtc,
      ),
    });
  }
  return windows.sort((a, b) => a.startUtc - b.startUtc);
}

/**
 * `V_h^q` at `q ∈ {0.25, 0.50, 0.75}` over the sorted total window
 * volumes, linear interpolation between adjacent order statistics; null
 * when fewer than `completeWindowsMin` complete windows exist (§6.7: show
 * raw observations, never a robust verdict).
 */
export function volumeQuantiles(
  windows: Window[],
): { q25: Dec; q50: Dec; q75: Dec } | null {
  if (windows.length < completeWindowsMin) return null;
  const volumes = windows
    .map((window) =>
      window.bars.reduce<Dec>((sum, bar) => addDec(sum, bar.volumeB), "0"),
    )
    .sort(cmpDec);
  return {
    q25: interpolatedQuantile(volumes, 1, 4),
    q50: interpolatedQuantile(volumes, 1, 2),
    q75: interpolatedQuantile(volumes, 3, 4),
  };
}

/**
 * The `num/den` quantile of a sorted list by linear interpolation: with
 * `h = (n−1) × num/den`, the weighted mix of `sorted[⌊h⌋]` and
 * `sorted[⌈h⌉]`. Exact fixed-point arithmetic — the interpolation weight
 * is a fraction of a small denominator, never a float.
 */
function interpolatedQuantile(sorted: Dec[], num: number, den: number): Dec {
  const hNum = BigInt(sorted.length - 1) * BigInt(num);
  const hDen = BigInt(den);
  const lower = Number(hNum / hDen);
  const rem = hNum % hDen;
  if (rem === BigInt(0)) return sorted[lower];
  const lo = sorted[lower];
  const hi = sorted[lower + 1];
  return addDec(
    lo,
    mulDec(subDec(hi, lo), divDec(rem.toString(), hDen.toString())),
  );
}

/**
 * Scenario fee income `F_h(a,q,t,c,P_h) = I_a × V^q × f_LP × s_a × t × c`
 * (§6.7) in B human units. `I_a` is the endpoint gate: cells whose
 * scenario price lies outside the action's range project zero fees
 * (§10.1 "Out-of-range fees"), so `endpointEligible = false` returns "0"
 * before any multiplication.
 */
export function feeIncomeAt(
  volumeB: Dec,
  fLp: Dec,
  share: Dec,
  tir: Dec,
  coverage: Dec,
  endpointEligible: boolean,
): Dec {
  if (!endpointEligible) return "0";
  return mulDec(mulDec(mulDec(mulDec(volumeB, fLp), share), tir), coverage);
}
