import { expect, it } from "vitest";
import { classifyIntervals, type Bar } from "@/econ/tir";

/**
 * Ten expected one-minute intervals against position bounds 50/200:
 * 4 inside, 2 outside, 1 straddling the lower bound, 1 empty
 * (forward-filled at the previous close of 110, inside the range,
 * zero volume), 2 missing (synthesized by the loader — OHLC "0" must
 * never leak into their classification).
 */
function bar(
  minute: number,
  ohlc: [string, string, string, string],
  volumeB: string,
  flags: { empty?: boolean; missing?: boolean } = {},
): Bar {
  return {
    intervalStartUtc: 1_700_000_000 + minute * 60,
    open: ohlc[0],
    high: ohlc[1],
    low: ohlc[2],
    close: ohlc[3],
    volumeB,
    empty: flags.empty ?? false,
    missing: flags.missing ?? false,
  };
}

const bars: Bar[] = [
  bar(0, ["90", "120", "80", "110"], "1000"),
  bar(1, ["110", "110", "110", "110"], "0", { empty: true }),
  bar(2, ["70", "90", "60", "75"], "800"),
  bar(3, ["165", "180", "160", "170"], "1200"),
  bar(4, ["60", "75", "55", "65"], "900"),
  bar(5, ["20", "40", "10", "30"], "2000"),
  bar(6, ["220", "300", "220", "260"], "1800"),
  bar(7, ["40", "100", "45", "95"], "1500"),
  bar(8, ["0", "0", "0", "0"], "0", { missing: true }),
  bar(9, ["0", "0", "0", "0"], "0", { missing: true }),
];

it("straddling and missing minutes stay censored", () => {
  const tir = classifyIntervals(bars, 10, "50", "200");

  // 5/10: the 4 inside bars plus the empty one (previous close 110 is
  // inside); the straddling and missing bars are not definitely inside.
  expect(tir.tirMin).toBe("0.5");
  // 8/10: those 5 plus the straddling bar plus both missing bars — all
  // not definitely outside. The pair (0.5, 0.8) is the point of the test:
  // collapsing the straddling bar to 0 or 1 would yield (0.4 or 0.6, 0.8)
  // or (0.5, 0.7), and treating missing bars as outside would yield 0.6.
  expect(tir.tirMax).toBe("0.8");
  // 8/10 returned intervals including the empty one; both missing widen
  // the returnedCoverage shortfall instead of counting as returned.
  expect(tir.returnedCoverage).toBe("0.8");
  // 7/10 with at least one swap: the empty interval is returned pool
  // state, not a trade.
  expect(tir.swapCoverage).toBe("0.7");
  expect(tir.missingCount).toBe(2);
});

it("candidate range intervals reclassify", () => {
  // REBALANCE scenarios re-run classification against the proposed
  // bounds; the same bars must be measured fresh, not reuse the old
  // result. Bar 3 (160–180) flips inside → outside, bar 4 (55–75) and
  // bar 2 (60–90) flip inside → straddling under [70.710678,
  // 141.4213561].
  const tir = classifyIntervals(bars, 10, "70.710678", "141.4213561");

  // 2/10: bar 0 (80–120) and the empty bar (110) only.
  expect(tir.tirMin).toBe("0.2");
  // 7/10: those 2 plus bars 2, 4, 7 (straddling) plus both missing.
  expect(tir.tirMax).toBe("0.7");
  expect(tir.returnedCoverage).toBe("0.8");
  expect(tir.swapCoverage).toBe("0.7");
  expect(tir.missingCount).toBe(2);
});
