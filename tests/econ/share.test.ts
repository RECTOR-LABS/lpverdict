import { describe, expect, it } from "vitest";
import { otherLiquidity, postActionShare } from "@/econ/share";

describe("post-action liquidity share (SPEC-BE §6.5/§10.1)", () => {
  it("post-action share updates numerator and denominator", () => {
    // Pool active liquidity 1000 with the position's own 100 in range:
    // L_other = 900 and the pre-action share is 100/(900+100) = 0.1.
    expect(otherLiquidity(BigInt(1000), BigInt(100))).toBe(BigInt(900));
    expect(postActionShare(BigInt(100), BigInt(900), true)).toBe("0.1");
    // After a rebalance to L' = 105 the denominator rebuilds: 105/1005.
    expect(postActionShare(BigInt(105), BigInt(900), true)).toBe("0.104478");
    // After a 25% reduce (L = 75): 75/975.
    expect(postActionShare(BigInt(75), BigInt(900), true)).toBe("0.076923");
  });

  it("reports zero whenever the position is out of range, regardless of magnitudes", () => {
    expect(postActionShare(BigInt(10) ** BigInt(18), BigInt(10) ** BigInt(18), false)).toBe("0");
    expect(postActionShare(BigInt(1), BigInt(0), false)).toBe("0");
  });

  it("reports zero for an in-range share with no liquidity at all", () => {
    // Degenerate all-zero pool: no denominator, no share to report.
    expect(postActionShare(BigInt(0), BigInt(0), true)).toBe("0");
  });

  it("rejects a position whose own liquidity exceeds the pool's active liquidity", () => {
    expect(() => otherLiquidity(BigInt(100), BigInt(150))).toThrow(RangeError);
  });
});
