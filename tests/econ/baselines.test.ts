import { describe, expect, it } from "vitest";
import { addDec, divDec, mulDec, sqrtDec } from "@/econ/units";
import { hodlScope, hodlValue, ilAndPct, passiveValue } from "@/econ/baselines";

describe("Constant-product IL", () => {
  // §6.8: IL(P) = V_LP(P) − V_HODL(P), IL_pct = IL / V_HODL. The §10.1
  // row drives both values through the constant-product composition
  // ratio 2√r/(1+r) at r = P/P0, so ilPct must reproduce 2√r/(1+r) − 1.
  const vHodl = "1000000";

  const cases: [string, string][] = [
    ["0.25", "-0.2"],
    ["0.5", "-0.057191"],
    ["2", "-0.057191"],
    ["4", "-0.2"],
  ];

  for (const [r, expected] of cases) {
    it(`ilPct at r = ${r} matches 2√r/(1+r) − 1`, () => {
      const composition = divDec(mulDec("2", sqrtDec(r)), addDec("1", r));
      const vLp = mulDec(vHodl, composition);
      const { il, ilPct } = ilAndPct(vLp, vHodl);
      // 6-decimal tolerance against the closed form, pinned at that
      // precision by the §10.1 row's expected strings.
      expect(Math.abs(Number(ilPct) - (Number(composition) - 1))).toBeLessThan(5e-7);
      expect(divDec(ilPct, "1", 6)).toBe(expected);
      // The absolute divergence stays consistent with the percentage.
      expect(Math.abs(Number(il) - (Number(vLp) - Number(vHodl)))).toBeLessThan(
        1e-9 * Number(vHodl),
      );
    });
  }

  it("is zero at r = 1", () => {
    const { il, ilPct } = ilAndPct(vHodl, vHodl);
    expect(il).toBe("0");
    expect(ilPct).toBe("0");
  });
});

describe("Passive baseline", () => {
  // §6.8: V_passive(P) = V0 × √(P/P0), shown before fees, rewards and
  // costs, and equal to V0 at P0.
  it("equals V0 at P0", () => {
    expect(passiveValue("1000", "100", "100")).toBe("1000");
  });

  it("scales with the square root of the price ratio", () => {
    expect(passiveValue("1000", "400", "100")).toBe("2000");
  });
});

describe("Current-composition HODL", () => {
  // §6.8: V_HODL(P) = x0P + y0.
  it("values the held inventory at the scenario price", () => {
    expect(hodlValue("10", "500", "100")).toBe("1500");
  });
});

describe("Opening-time boundary", () => {
  // §10.1: unknown opening time permits current-composition scenarios
  // but blocks original-deposit HODL. Only the boolean is the kernel's
  // output; the exclusion note is carried by Task 37's excludedComponents.
  it("blocks original-deposit HODL when the opening time is unknown", () => {
    expect(hodlScope(null).depositHodlAllowed).toBe(false);
  });

  it("permits HODL when the opening time is known", () => {
    expect(hodlScope(1_765_000_000).depositHodlAllowed).toBe(true);
  });
});
