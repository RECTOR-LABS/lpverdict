import { expect, it } from "vitest";
import type { Bar } from "@/econ/tir";
import { completeWindows, feeIncomeAt, volumeQuantiles } from "@/econ/volume";

const WINDOW_SECONDS = 7 * 86_400;
const MINUTES_PER_WINDOW = WINDOW_SECONDS / 60;

/**
 * Most recent observed minute of every fixture: minute-aligned but
 * deliberately NOT on a 7-day epoch boundary — the OHLCV loader paginates
 * back from `now` without boundary alignment, so a boundary-aligned
 * fixture would lock in an anchoring the production span never has.
 */
const ANCHOR = 1_752_002_580;

/**
 * Bars for `windowsBack` contiguous windows counted backwards from the
 * anchor: window j covers the minute offsets `[j·MW, (j+1)·MW)` before
 * the anchor and carries `volumes[j]` on its oldest minute. A defect
 * drops one minute entirely (a gap) or flags it missing (loader
 * synthesis); either must invalidate its window.
 */
function spanBars(
  windowsBack: number,
  volumes: string[],
  defects: { window: number; drop?: number; missing?: number }[] = [],
): Bar[] {
  const bars: Bar[] = [];
  for (let j = 0; j < windowsBack; j++) {
    const defect = defects.find((d) => d.window === j);
    for (let m = 0; m < MINUTES_PER_WINDOW; m++) {
      if (defect?.drop === m) continue;
      const volumeB = m === MINUTES_PER_WINDOW - 1 ? (volumes[j] ?? "0") : "0";
      bars.push({
        intervalStartUtc: ANCHOR - (j * MINUTES_PER_WINDOW + m) * 60,
        open: "100",
        high: "100",
        low: "100",
        close: "100",
        volumeB,
        empty: false,
        missing: defect?.missing === m,
      });
    }
  }
  return bars;
}

it("completeWindows returns only complete windows; a missing or absent minute invalidates its window", () => {
  // Six windows back from a non-aligned anchor: four complete with
  // volumes [100, 200, 300, 400] (windows 4, 3, 1, 0 — the four most
  // recent complete ones), one window holding a synthesized missing bar,
  // one window with a bar absent entirely. Both incomplete windows must
  // never appear in the result.
  expect(ANCHOR % WINDOW_SECONDS).not.toBe(0);
  const bars = spanBars(6, ["400", "300", "500", "200", "100", "999"], [
    { window: 2, missing: 5000 },
    { window: 5, drop: 9000 },
  ]);
  const windows = completeWindows(bars);

  expect(windows.length).toBe(4);
  expect(windows.map((w) => w.startUtc)).toEqual([
    ANCHOR + 60 - 5 * WINDOW_SECONDS,
    ANCHOR + 60 - 4 * WINDOW_SECONDS,
    ANCHOR + 60 - 2 * WINDOW_SECONDS,
    ANCHOR + 60 - WINDOW_SECONDS,
  ]);
  for (const window of windows) {
    expect(window.bars.length).toBe(MINUTES_PER_WINDOW);
  }
  expect(windows.map((w) => w.bars[0].volumeB)).toEqual([
    "100",
    "200",
    "300",
    "400",
  ]);
});

it("volumeQuantiles interpolates the sorted window volumes at q25/q50/q75", () => {
  // A contiguous 28-day span that starts mid-window: exactly the four
  // most recent complete windows, whatever the wall-clock anchor is.
  const windows = completeWindows(spanBars(4, ["400", "300", "200", "100"]));
  const quantiles = volumeQuantiles(windows);

  expect(quantiles).toEqual({ q25: "175", q50: "250", q75: "325" });
});

it("volumeQuantiles returns null below completeWindowsMin (4) complete windows", () => {
  const windows = completeWindows(spanBars(3, ["300", "200", "100"]));
  expect(windows.length).toBe(3);
  expect(volumeQuantiles(windows)).toBeNull();
});

it("out-of-range fees: endpoint-ineligible cells project zero swap fees", () => {
  // §10.1 "Out-of-range fees" / §6.7: I_a(P_h) zeroes the whole product —
  // no partial-period accrual after the endpoint leaves the range.
  expect(feeIncomeAt("1000000", "0.000261", "0.02", "0.75", "1", false)).toBe(
    "0",
  );
  expect(feeIncomeAt("1000000", "0.000261", "0.02", "0.75", "1", true)).toBe(
    "3.915",
  );
});
