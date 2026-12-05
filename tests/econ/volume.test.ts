import { expect, it } from "vitest";
import type { Bar } from "@/econ/tir";
import { completeWindows, feeIncomeAt, volumeQuantiles } from "@/econ/volume";

const WINDOW_SECONDS = 7 * 86_400;
const MINUTES_PER_WINDOW = WINDOW_SECONDS / 60;

/** One bar of a window: OHLC flat, whole volume carried by minute 0. */
function minuteBar(startUtc: number, minute: number, volumeB: string): Bar {
  const inside = volumeB !== "0" && minute === 0;
  return {
    intervalStartUtc: startUtc + minute * 60,
    open: "100",
    high: "100",
    low: "100",
    close: "100",
    volumeB: inside ? volumeB : "0",
    empty: false,
    missing: false,
  };
}

/** A full window of bars carrying `volumeB`; `withoutMinute` drops a bar. */
function fullWindow(
  startUtc: number,
  volumeB: string,
  withoutMinute?: number,
): Bar[] {
  const bars: Bar[] = [];
  for (let m = 0; m < MINUTES_PER_WINDOW; m++) {
    if (m !== withoutMinute) bars.push(minuteBar(startUtc, m, volumeB));
  }
  return bars;
}

/** A full window where minute `missingAtMinute` was synthesized as missing. */
function windowWithMissingBar(startUtc: number, missingAtMinute: number): Bar[] {
  const bars = fullWindow(startUtc, "500");
  bars[missingAtMinute] = {
    ...bars[missingAtMinute],
    volumeB: "0",
    missing: true,
  };
  return bars;
}

it("completeWindows returns only complete windows; a missing or absent minute invalidates its window", () => {
  // Four complete windows of volumes [100, 200, 300, 400], one window
  // holding a synthesized missing bar, one window with a bar absent
  // entirely — both incomplete windows must never appear in the result.
  const bars = [
    ...fullWindow(10 * WINDOW_SECONDS, "100"),
    ...fullWindow(11 * WINDOW_SECONDS, "200"),
    ...windowWithMissingBar(12 * WINDOW_SECONDS, 5000),
    ...fullWindow(13 * WINDOW_SECONDS, "300"),
    ...fullWindow(14 * WINDOW_SECONDS, "400"),
    ...fullWindow(15 * WINDOW_SECONDS, "999", 9000),
  ];
  const windows = completeWindows(bars);

  expect(windows.length).toBe(4);
  expect(windows.map((w) => w.startUtc)).toEqual([
    10 * WINDOW_SECONDS,
    11 * WINDOW_SECONDS,
    13 * WINDOW_SECONDS,
    14 * WINDOW_SECONDS,
  ]);
  for (const window of windows) {
    expect(window.bars.length).toBe(MINUTES_PER_WINDOW);
  }
  // Window volume [100, 200, 300, 400] in ascending start order.
  expect(windows.map((w) => w.bars[0].volumeB)).toEqual([
    "100",
    "200",
    "300",
    "400",
  ]);
});

it("volumeQuantiles interpolates the sorted window volumes at q25/q50/q75", () => {
  const bars = [
    ...fullWindow(10 * WINDOW_SECONDS, "100"),
    ...fullWindow(11 * WINDOW_SECONDS, "200"),
    ...fullWindow(12 * WINDOW_SECONDS, "300"),
    ...fullWindow(13 * WINDOW_SECONDS, "400"),
  ];
  const quantiles = volumeQuantiles(completeWindows(bars));

  expect(quantiles).toEqual({ q25: "175", q50: "250", q75: "325" });
});

it("volumeQuantiles returns null below completeWindowsMin (4) complete windows", () => {
  const bars = [
    ...fullWindow(10 * WINDOW_SECONDS, "100"),
    ...fullWindow(11 * WINDOW_SECONDS, "200"),
    ...fullWindow(12 * WINDOW_SECONDS, "300"),
  ];
  expect(volumeQuantiles(completeWindows(bars))).toBeNull();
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
