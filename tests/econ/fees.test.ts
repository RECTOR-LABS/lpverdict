import { expect, it } from "vitest";
import {
  currentFeeEqualsOwedAtCurrent,
  feesOwedAtPrice,
  lpFeeFraction,
  solToB,
} from "@/econ/fees";

it("fee distribution: 0.03% pool fee with 13% protocol share yields the documented 87% LP share", () => {
  expect(lpFeeFraction(300, 1300)).toBe("0.000261");
});

it("fee distribution: zero protocol fee passes the full pool fee rate to LPs", () => {
  expect(lpFeeFraction(300, 0)).toBe("0.0003");
});

it("fee-token exposure: base-denominated fees revalue at every scenario price, never only at current", () => {
  expect(feesOwedAtPrice("10", "500", "100")).toBe("1500");
  expect(feesOwedAtPrice("10", "500", "50")).toBe("1000");
});

it("fee-token exposure: the current-fee display equals the claim revalued at the current price", () => {
  expect(currentFeeEqualsOwedAtCurrent("10", "500", "100")).toBe(true);
});

it("solToB converts lamports through both recorded prices", () => {
  expect(solToB(BigInt(5_000_000), "150", "1")).toBe("0.75");
  expect(solToB(BigInt(5000), "150", "1")).toBe("0.00075");
});
