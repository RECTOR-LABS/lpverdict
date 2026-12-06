import { describe, expect, it } from "vitest";
import { analyzeAnomalySample, type Trade } from "../../src/econ/anomaly";
import { cmpDec, mulDec, sqrtDec, addDec, type Dec } from "../../src/econ/units";
import { priceBperA } from "../../src/pipeline/market";
import {
  mintDecimalsMap,
  orientationMismatch,
  reconcileSample,
  type ReconciliationInputs,
} from "../../scripts/gates/g3-orientation";

// Synthetic SOL/USDC-shaped pair in canonical A<B order: 1 A = 150 B, both
// legs raw base units — the G3 §7.1 mapping pair.
const MINT_A = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MINT_B = "So11111111111111111111111111111111111111112";
const DECIMALS_A = 6;
const DECIMALS_B = 9;
const MINTS = {
  a: { address: MINT_A, decimals: DECIMALS_A, freezeAuthority: null },
  b: { address: MINT_B, decimals: DECIMALS_B, freezeAuthority: null },
};
const CANDLE_MINUTE = 1_440; // 1970-01-02T00:00Z
const CANDLE = { low: "149", high: "151" };
/** 1 A in, 150 B out (raw): priceBperA = 150e9/1e6 × 10^(6−9) = 150 exactly. */
const UNIT_A = BigInt(1_000_000);
const UNIT_B = BigInt(150_000_000_000);

const inputATrade: Trade = {
  tradeId: "t-in-A",
  inputMint: MINT_A,
  amountInRaw: UNIT_A,
  amountOutRaw: UNIT_B,
  blockTimeUtc: CANDLE_MINUTE * 60 + 30, // head trade minute
  anomalous: false,
};
const inputBTrade: Trade = {
  tradeId: "t-in-B",
  inputMint: MINT_B,
  amountInRaw: UNIT_B,
  amountOutRaw: UNIT_A,
  blockTimeUtc: CANDLE_MINUTE * 60 + 30, // head trade minute, mirrored legs
  anomalous: false,
};

const priceOf = (t: Trade): Dec => priceBperA(t, DECIMALS_A, DECIMALS_B, MINT_A);

/** Task 13's notional convention: √(price × in × out) at the Dec scale. */
function notionalOf(t: Trade): Dec {
  return sqrtDec(mulDec(mulDec(priceOf(t), t.amountInRaw.toString()), t.amountOutRaw.toString()));
}

/** The compared sub-window: the sample's own minute span — loadMarketData
 * bounds its sample to the fully covered minutes before exposing it. */
const COMPARED_WINDOW = {
  startUtc: new Date(CANDLE_MINUTE * 60_000).toISOString(),
  endUtc: new Date((CANDLE_MINUTE + 2) * 60_000).toISOString(),
};

function reconciliationInputs(sample: Trade[], sampledWindowVolumeB?: Dec): ReconciliationInputs {
  const sampledNotional = sample.reduce((acc, t) => addDec(acc, notionalOf(t)), "0");
  return {
    orientation: { baseMint: MINT_A, quoteMint: MINT_B, decimalsA: DECIMALS_A, decimalsB: DECIMALS_B },
    sample,
    candleByMinute: new Map([
      [CANDLE_MINUTE, CANDLE],
      [CANDLE_MINUTE + 1, CANDLE],
      [CANDLE_MINUTE + 2, CANDLE],
    ]),
    priceBperA: priceOf,
    ohlcvVolumeB: sampledNotional,
    sampledWindowVolumeB: sampledWindowVolumeB ?? sampledNotional,
  };
}

describe("priceBperA both input directions (Task 27's helper)", () => {
  it("prices a mid-candle trade identically whether the pair traded A→B or B→A", () => {
    const fromInputA = priceBperA(inputATrade, DECIMALS_A, DECIMALS_B, MINT_A);
    const fromInputB = priceBperA(inputBTrade, DECIMALS_A, DECIMALS_B, MINT_A);
    // (toRawB/fromRawA) × 10^(decimalsA−decimalsB) = (fromRawB/toRawA) × 10^(decimalsA−decimalsB)
    expect(fromInputA).toBe("150");
    expect(fromInputB).toBe(fromInputA);
  });

  it("validates both directions inside the candle's ±0.1% band through Task 13", () => {
    const candleByMinute = new Map([
      [CANDLE_MINUTE, CANDLE],
      [CANDLE_MINUTE + 1, CANDLE],
      [CANDLE_MINUTE + 2, CANDLE],
    ]);
    const result = analyzeAnomalySample(
      [inputATrade, inputBTrade],
      candleByMinute,
      priceOf,
      "1000000000000",
      "1000000000000",
    );
    expect(result.tradesValidated).toBe(2);
  });
});

describe("mintDecimalsMap (§7.1)", () => {
  it("maps the pool's A then B mints to their decimals, keyed by address", () => {
    expect(mintDecimalsMap(MINTS)).toEqual({ [MINT_A]: DECIMALS_A, [MINT_B]: DECIMALS_B });
  });
});

describe("orientationMismatch (§7.1, by address and decimals — never symbol)", () => {
  it("accepts the matching orientation", () => {
    expect(orientationMismatch(MINTS, { baseMint: MINT_A, quoteMint: MINT_B, decimalsA: 6, decimalsB: 9 })).toBeNull();
  });

  it("rejects a swapped base/quote even when symbols would agree", () => {
    expect(orientationMismatch(MINTS, { baseMint: MINT_B, quoteMint: MINT_A, decimalsA: 9, decimalsB: 6 })).toBe(
      "base_mint",
    );
  });

  it("rejects a decimals mismatch on either leg", () => {
    expect(orientationMismatch(MINTS, { baseMint: MINT_A, quoteMint: MINT_B, decimalsA: 8, decimalsB: 9 })).toBe(
      "decimals_a",
    );
    expect(orientationMismatch(MINTS, { baseMint: MINT_A, quoteMint: MINT_B, decimalsA: 6, decimalsB: 6 })).toBe(
      "decimals_b",
    );
  });
});

describe("reconcileSample (§9.3 re-derivation through Task 13)", () => {
  it("passes a fully valid sample spanning three minutes identically from either input direction", () => {
    const late = (t: Trade): Trade => ({ ...t, blockTimeUtc: (CANDLE_MINUTE + 2) * 60 + 30 });
    const fromA = reconcileSample(reconciliationInputs([inputATrade, late(inputATrade)]), MINTS);
    const fromB = reconcileSample(reconciliationInputs([inputBTrade, late(inputBTrade)]), MINTS);
    expect(fromA).toEqual({
      orientationMatchesPool: true,
      tradeValidityPct: "100",
      notionalMismatchPct: "0",
      sampledWindow: COMPARED_WINDOW,
      withinGates: true,
      reasons: [],
    });
    expect(fromB).toEqual(fromA);
  });

  it("passes at exactly the 99% validity floor", () => {
    const sample = Array.from({ length: 100 }, (_, i) =>
      i < 99
        ? { ...inputATrade, tradeId: `t${i}`, blockTimeUtc: (CANDLE_MINUTE + (i % 3)) * 60 + 30 }
        : { ...inputATrade, tradeId: `t${i}`, blockTimeUtc: (CANDLE_MINUTE + (i % 3)) * 60 + 30, amountOutRaw: BigInt(200_000_000_000) },
    );
    const result = reconcileSample(reconciliationInputs(sample), MINTS);
    expect(result.tradeValidityPct).toBe("99");
    expect(result.withinGates).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("fails closed below the 99% validity gate and names Task 13's reason", () => {
    const sample = Array.from({ length: 100 }, (_, i) =>
      i < 98
        ? { ...inputATrade, tradeId: `t${i}`, blockTimeUtc: (CANDLE_MINUTE + (i % 3)) * 60 + 30 }
        : { ...inputATrade, tradeId: `t${i}`, blockTimeUtc: (CANDLE_MINUTE + (i % 3)) * 60 + 30, amountOutRaw: BigInt(200_000_000_000) },
    );
    const result = reconcileSample(reconciliationInputs(sample), MINTS);
    expect(result.tradeValidityPct).toBe("98");
    expect(result.withinGates).toBe(false);
    expect(result.reasons).toContain("trade_validity_98_of_100_below_99pct");
    expect(result.reasons).toContain("trade_validity_below_99pct");
  });

  it("fails closed above the 2% notional-mismatch gate, byte-identical to Task 13's figure", () => {
    const sample = [inputATrade, inputBTrade];
    const sampledNotional = sample.reduce((acc, t) => addDec(acc, notionalOf(t)), "0");
    const inputs = reconciliationInputs(sample, mulDec(sampledNotional, "1.021"));
    const result = reconcileSample(inputs, MINTS);
    const direct = analyzeAnomalySample(
      inputs.sample,
      inputs.candleByMinute,
      inputs.priceBperA,
      inputs.ohlcvVolumeB,
      inputs.sampledWindowVolumeB,
    );
    expect(result.notionalMismatchPct).toBe(direct.notionalMismatchPct);
    expect(cmpDec(result.notionalMismatchPct, "2")).toBe(1);
    expect(result.withinGates).toBe(false);
  });

  it("fails closed on an empty sample with no window and no validity figure", () => {
    const result = reconcileSample(reconciliationInputs([]), MINTS);
    expect(result.tradeValidityPct).toBeNull();
    expect(result.sampledWindow).toBeNull();
    expect(result.withinGates).toBe(false);
    expect(result.reasons).toContain("empty_sample");
  });

  it("fails closed when the MarketData orientation disagrees with the pool mints", () => {
    const inputs = { ...reconciliationInputs([inputATrade]), orientation: { baseMint: MINT_B, quoteMint: MINT_A, decimalsA: 9, decimalsB: 6 } };
    const result = reconcileSample(inputs, MINTS);
    expect(result.orientationMatchesPool).toBe(false);
    expect(result.withinGates).toBe(false);
    expect(result.reasons).toContain("orientation_base_mint");
  });
});
