import fc from "fast-check";
import { priceToSqrtPrice, sqrtPriceToPrice } from "@orca-so/whirlpools-core";
import { expect, it } from "vitest";
import {
  addDec,
  adjustDecimals,
  cmpDec,
  divDec,
  mulDec,
  priceToSqrtPriceX64,
  priceToTickIndex,
  q6464ToHuman,
  sqrtPriceX64ToPrice,
  subDec,
  tickIndexToPrice,
} from "@/econ/units";

it("normalizes 6-, 8- and 9-decimal fixtures of 1234.5 to the identical human Dec", () => {
  const human = [
    adjustDecimals(BigInt(1234500000), 6),
    adjustDecimals(BigInt(123450000000), 8),
    adjustDecimals(BigInt(1234500000000), 9),
  ];
  expect(human).toEqual(["1234.5", "1234.5", "1234.5"]);
});

it("round-trips P = 100 through priceToSqrtPriceX64 and back", () => {
  const s = priceToSqrtPriceX64("100", 6, 6);
  expect(sqrtPriceX64ToPrice(s, 6, 6)).toBe("100");
});

it("priceToSqrtPriceX64 agrees with whirlpools-core on an exact-square price", () => {
  expect(priceToSqrtPriceX64("100", 6, 6)).toBe(priceToSqrtPrice(100, 6, 6));
});

it("priceToTickIndex('100') floors to 46054", () => {
  // ln(100)/ln(1.0001) = 46054.0044 → floor.
  expect(priceToTickIndex("100")).toBe(46054);
});

it("priceToTickIndex floors exactly on tick boundaries", () => {
  expect(priceToTickIndex("1")).toBe(0);
  expect(priceToTickIndex("1.0001")).toBe(1);
  // ln(0.9999)/ln(1.0001) = −1.00006 → floor −2: tick −1 (price
  // 0.9999000099990001…) sits above 0.9999, so 0.9999 belongs to tick −2.
  expect(priceToTickIndex("0.9999")).toBe(-2);
});

it("tickIndexToPrice renders known ticks", () => {
  expect(tickIndexToPrice(0)).toBe("1");
  expect(tickIndexToPrice(1)).toBe("1.0001");
  expect(tickIndexToPrice(-1)).toBe("0.9999000099990001");
});

it("tickIndexToPrice(priceToTickIndex(P)) lands within 1bp of P", () => {
  const p = "100";
  const back = tickIndexToPrice(priceToTickIndex(p));
  const gap = divDec(subDec(back, p), p); // signed relative difference
  expect(Number(gap)).toBeLessThan(0.0001);
  expect(Number(gap)).toBeGreaterThan(-0.0001);
});

it("sqrtPriceX64ToPrice matches @orca-so/whirlpools-core for the same input", () => {
  const inputs = [
    priceToSqrtPriceX64("100", 6, 6),
    priceToSqrtPrice(123.456, 6, 8),
    priceToSqrtPrice(0.5, 9, 6),
    BigInt(9223372036854775808), // 2^63 → price 0.25 at equal decimals
  ];
  for (const s of inputs) {
    const mine = Number(sqrtPriceX64ToPrice(s, 6, 8));
    const core = sqrtPriceToPrice(s, 6, 8);
    expect(Math.abs(mine - core) / core).toBeLessThan(1e-15);
  }
});

it("divDec('1','3') at the default 18 scale emits 18 threes", () => {
  expect(divDec("1", "3")).toBe("0.333333333333333333");
});

it("divDec rounds half-up at the requested scale", () => {
  expect(divDec("2", "3", 2)).toBe("0.67");
  expect(divDec("1", "3", 2)).toBe("0.33");
  expect(divDec("5", "2", 0)).toBe("3"); // 2.5 → 3 (half away from zero)
});

it("addDec, subDec and mulDec produce exact known answers", () => {
  expect(addDec("1234.5", "0.000000000000000001")).toBe("1234.500000000000000001");
  expect(subDec("1", "2.5")).toBe("-1.5");
  expect(mulDec("1234.5", "2")).toBe("2469");
  expect(mulDec("-3", "-0.25")).toBe("0.75");
  expect(mulDec("5857864.376269", "1")).toBe("5857864.376269");
});

it("cmpDec orders magnitudes and signs", () => {
  expect(cmpDec("1", "1")).toBe(0);
  expect(cmpDec("0.999999999999999999", "1")).toBe(-1);
  expect(cmpDec("1.000000000000000001", "1")).toBe(1);
  expect(cmpDec("-2", "3")).toBe(-1);
  expect(cmpDec("-3", "-2")).toBe(-1);
  expect(cmpDec("0", "-0.000000000000000001")).toBe(1);
});

it("q6464ToHuman converts Q64.64 raw fixed point to human units", () => {
  const Q64 = BigInt(1) << BigInt(64);
  expect(q6464ToHuman(Q64, 6)).toBe("0.000001"); // one raw unit
  expect(q6464ToHuman(BigInt(1000000) * Q64, 6)).toBe("1"); // one human token
  expect(q6464ToHuman(Q64 + (Q64 >> BigInt(1)), 6)).toBe("0.0000015"); // 1.5 raw units
  expect(q6464ToHuman(Q64 >> BigInt(1), 0)).toBe("0.5");
});

it("rejects division by zero and malformed Dec strings", () => {
  expect(() => divDec("1", "0")).toThrow(/division by zero/);
  expect(() => addDec("1e3", "1")).toThrow(TypeError);
  expect(() => addDec("abc", "1")).toThrow(TypeError);
  expect(() => addDec("", "1")).toThrow(TypeError);
  expect(() => addDec("1.2.3", "1")).toThrow(TypeError);
});

it("rejects nonpositive prices and negative decimals", () => {
  expect(() => priceToTickIndex("0")).toThrow(RangeError);
  expect(() => priceToTickIndex("-1")).toThrow(RangeError);
  expect(() => adjustDecimals(BigInt(1), -1)).toThrow(RangeError);
  expect(() => divDec("1", "2", -1)).toThrow(RangeError);
});

it("property: add/sub are exact inverses and commute", () => {
  const dec = fc
    .bigInt({ min: -(BigInt(10) ** BigInt(21)), max: BigInt(10) ** BigInt(21) })
    .map((scaled) => adjustDecimals(scaled, 18));
  fc.assert(
    fc.property(dec, dec, (a, b) => {
      expect(cmpDec(subDec(addDec(a, b), b), a)).toBe(0);
      expect(cmpDec(addDec(a, b), addDec(b, a))).toBe(0);
    }),
  );
});

it("property: adjustDecimals preserves raw-unit order", () => {
  fc.assert(
    fc.property(
      fc.bigInt({ min: BigInt(0), max: BigInt(10) ** BigInt(24) }),
      fc.bigInt({ min: BigInt(0), max: BigInt(10) ** BigInt(24) }),
      fc.integer({ min: 0, max: 18 }),
      (raw1, raw2, decimals) => {
        const c = cmpDec(adjustDecimals(raw1, decimals), adjustDecimals(raw2, decimals));
        expect(c).toBe(raw1 === raw2 ? 0 : raw1 < raw2 ? -1 : 1);
      },
    ),
  );
});
