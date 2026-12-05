import { expect, it } from "vitest";
import {
  analyzeAnomalySample,
  MAX_SAMPLE_TRADES,
  type Trade,
} from "@/econ/anomaly";
import type { Dec } from "@/econ/units";

/** Any epoch minute works: candles are keyed by the trade's own minute. */
const MINUTE = 60_000;
const MINUTE_SECONDS = MINUTE * 60;

/**
 * One candle at price 100; the ±0.1% validation band is therefore
 * [99.9, 100.1]. Trades priced "100" validate, trades priced "50" are
 * far outside it.
 */
const CANDLES = new Map([[MINUTE, { low: "100", high: "100" }]]);

const NOTIONAL_PER_TRADE: Record<string, Dec> = {};

/**
 * Build one trade whose out leg is consistent with the implied price
 * (`out = in × price`), so the module's geometric notional reproduces
 * `price × in` exactly. The per-trade B notional is recorded in
 * `NOTIONAL_PER_TRADE` for the price closure.
 */
function trade(id: string, price: Dec, amountInRaw: bigint, anomalous: boolean): Trade {
  NOTIONAL_PER_TRADE[id] = price;
  return {
    tradeId: id,
    inputMint: "mintA",
    amountInRaw,
    amountOutRaw: BigInt(price) * amountInRaw,
    blockTimeUtc: MINUTE_SECONDS,
    anomalous,
  };
}

const priceBperA = (t: Trade): Dec => NOTIONAL_PER_TRADE[t.tradeId];

/** `prices` are per trade; amount BigInt(100) → i.e. 100 raw units — makes notional = price × 100. */
function sampleOf(prices: { price: Dec; amountInRaw: bigint; anomalous?: boolean }[]): Trade[] {
  return prices.map((p, i) => trade(`t${i}`, p.price, p.amountInRaw, p.anomalous ?? false));
}

it("99% valid trades with ≤2% notional mismatch support the anomaly fraction", () => {
  // 99 trades validate (98 × notional 10000 + 1 × notional 5000 = 985000);
  // the single flagged anomalous trade (notional 5000) sits far outside
  // its candle. Total sampled notional 990000 → fraction 5000/990000
  // ≈ 0.00505; |990000 − 1000000| / 1000000 = 1% ≤ 2%.
  const trades = sampleOf([
    ...Array.from({ length: 98 }, () => ({ price: "100", amountInRaw: BigInt(100) })),
    { price: "100", amountInRaw: BigInt(50) },
    { price: "50", amountInRaw: BigInt(100), anomalous: true },
  ]);
  expect(trades.length).toBe(100);

  const result = analyzeAnomalySample(
    trades,
    CANDLES,
    priceBperA,
    "1000000",
    "1000000",
  );

  const fraction = Number(result.fraction);
  expect(Math.abs(fraction - 0.00505) / 0.00505).toBeLessThan(0.001);
  expect(result.tradesValidated).toBe(99);
  expect(result.notionalMismatchPct).toBe("1");
  expect(result.supported).toBe(true);
  expect(result.reasons).toEqual([]);
});

it("5 trades outside their candle drop validity below 99% and unsupported", () => {
  // 95 valid × 10000 + 5 outside × 5000 = 975000; volume pinned to the
  // same 975000 so notional reconciliation is exact and only the
  // validity gate can fail. No anomalous flags → fraction "0".
  const trades = sampleOf([
    ...Array.from({ length: 95 }, () => ({ price: "100", amountInRaw: BigInt(100) })),
    ...Array.from({ length: 5 }, () => ({ price: "50", amountInRaw: BigInt(100) })),
  ]);
  expect(trades.length).toBe(100);

  const result = analyzeAnomalySample(
    trades,
    CANDLES,
    priceBperA,
    "975000",
    "975000",
  );

  expect(result.supported).toBe(false);
  expect(result.tradesValidated).toBe(95);
  expect(result.fraction).toBe("0");
  expect(result.notionalMismatchPct).toBe("0");
  const joined = result.reasons.join(" ");
  expect(joined).toContain("trade_validity_95_of_100");
  expect(joined).toContain("below_99");
});

it("a 25000-trade sample is capped at 3000 and unsupported via page_cap", () => {
  // All 3000 retained trades validate and reconcile exactly; support is
  // denied purely because the sample was capped (§6.7: at most 3000).
  const trades = sampleOf(
    Array.from({ length: 25_000 }, () => ({ price: "100", amountInRaw: BigInt(1) })),
  );

  const result = analyzeAnomalySample(
    trades,
    CANDLES,
    priceBperA,
    "300000",
    "300000",
  );

  expect(trades.length).toBeGreaterThan(MAX_SAMPLE_TRADES);
  expect(result.tradesValidated).toBe(3000);
  expect(result.fraction).toBe("0");
  expect(result.notionalMismatchPct).toBe("0");
  expect(result.supported).toBe(false);
  expect(result.reasons).toContain("page_cap");
});

it("a notional mismatch of exactly 2% stays supported", () => {
  // 96 × 10000 + 4 × 5000 = 980000 vs volume 1000000 → exactly 2%,
  // inside the ≤2% reconciliation gate; all trades validate.
  const trades = sampleOf([
    ...Array.from({ length: 96 }, () => ({ price: "100", amountInRaw: BigInt(100) })),
    ...Array.from({ length: 4 }, () => ({ price: "100", amountInRaw: BigInt(50) })),
  ]);
  expect(trades.length).toBe(100);

  const result = analyzeAnomalySample(
    trades,
    CANDLES,
    priceBperA,
    "1000000",
    "1000000",
  );

  expect(result.notionalMismatchPct).toBe("2");
  expect(result.supported).toBe(true);
  expect(result.reasons).toEqual([]);
});

it("a trade whose minute has no candle cannot validate and fails support", () => {
  const trades = [
    trade("t0", "100", BigInt(100), false),
    { ...trade("t1", "100", BigInt(100), false), blockTimeUtc: MINUTE_SECONDS + 60_000 },
  ];

  const result = analyzeAnomalySample(
    trades,
    CANDLES,
    priceBperA,
    "20000",
    "20000",
  );

  expect(result.supported).toBe(false);
  expect(result.reasons).toContain("missing_candle");
});

it("an input-A and an input-B trade of equal true B notional weigh equally", () => {
  // SOL/USDC-shaped pool (dA = 9, dB = 6): a price of `x/y × 10^3` in
  // human B per human A. Both trades carry the same B leg (1000 raw =
  // 0.001 B), so their true B notional is identical even though their
  // raw prices differ (100 vs 200). The module's notional must be
  // direction-agnostic: identical per-trade weight, hence fraction
  // exactly "0.5" when exactly one of the pair is flagged anomalous.
  const mintA = "So11111111111111111111111111111111111111112";
  const mintB = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const inputA: Trade = {
    tradeId: "dirA",
    inputMint: mintA,
    amountInRaw: BigInt(10),
    amountOutRaw: BigInt(1000),
    blockTimeUtc: MINUTE_SECONDS,
    anomalous: false,
  };
  const inputB: Trade = {
    tradeId: "dirB",
    inputMint: mintB,
    amountInRaw: BigInt(1000),
    amountOutRaw: BigInt(5),
    blockTimeUtc: MINUTE_SECONDS + 60,
    anomalous: false,
  };
  // G3 prices: input A → (1000/10) × 10^3; input B → (1000/5) × 10^3.
  const legs: Record<string, Dec> = { dirA: "100000", dirB: "200000" };
  const legPrice = (t: Trade): Dec => legs[t.tradeId];
  const candles = new Map([
    [MINUTE, { low: "100000", high: "100000" }],
    [MINUTE + 1, { low: "200000", high: "200000" }],
  ]);
  // Volumes are dummies here (the geometric scale is ~31622 per trade,
  // so reconciliation intentionally fails); fraction is scale-exact
  // regardless of support.
  const DUMMY_VOLUME = "1000000000";

  const soloA = analyzeAnomalySample([inputA], candles, legPrice, DUMMY_VOLUME, DUMMY_VOLUME);
  const soloB = analyzeAnomalySample([inputB], candles, legPrice, DUMMY_VOLUME, DUMMY_VOLUME);
  expect(soloA.notionalMismatchPct).toBe(soloB.notionalMismatchPct);
  expect(soloA.tradesValidated).toBe(1);
  expect(soloB.tradesValidated).toBe(1);

  const both = analyzeAnomalySample(
    [inputA, { ...inputB, anomalous: true }],
    candles,
    legPrice,
    DUMMY_VOLUME,
    DUMMY_VOLUME,
  );
  expect(both.tradesValidated).toBe(2);
  expect(both.fraction).toBe("0.5");
});
