/**
 * Bounded anomaly sampling (Task 13; SPEC-BE §6.7, §7.3, §10.1).
 *
 * The most-recent-complete-24h anomalous trade sample (at most 10 pages /
 * 3,000 trades) is accepted only when it can carry the anomaly fraction:
 * ≥99% of sampled trades must price within their candle's low/high ±0.1%,
 * and the sampled notional must reconcile within 2% of the OHLCV volume
 * over the **actual sampled sub-window** (first to last complete minute
 * containing sampled trades), never the full 24h. When a check holds,
 * `fraction` (anomalous-notional share of the sampled notional) feeds the
 * caller's sensitivity range `[V_ohlc × (1 − fraction), V_ohlc]` — never
 * an exact subtraction. Caps or failed checks return `supported: false`
 * with typed reasons; the caller maps that to `ANOMALY_UNSUPPORTED`.
 *
 * Per-trade B notional convention: `priceBperA(t) × t.amountInRaw` with
 * the raw amount read as a fixed-unit quantity. Task 27's G3 price
 * (`(toRawB/fromRawA) × 10^(decimalsA−decimalsB)`) makes this the trade's
 * B value in one consistent scale across both input directions; the
 * caller must pass `sampledWindowVolumeB` (and `ohlcvVolumeB`) in that
 * same convention, since ratios — fraction and mismatch — are invariant
 * to the common scale but the reconciliation is not.
 */

import { addDec, cmpDec, divDec, mulDec, subDec, type Dec } from "@/econ/units";

/** §6.7: at most 10 pages / 3,000 trades per UTC-day-cached sample. */
export const MAX_SAMPLE_TRADES = 3000;

/** §6.7 candle-range tolerance: ±0.1% around the candle's low/high. */
const RANGE_TOLERANCE = "0.001";

const HUNDRED = "100";
const VALIDITY_MIN_PCT = "99";
const MISMATCH_MAX_PCT = "2";

/** One anomalous-sample trade as shaped by the trade provider. */
export type Trade = {
  tradeId: string;
  inputMint: string;
  amountInRaw: bigint;
  amountOutRaw: bigint;
  blockTimeUtc: number;
  anomalous: boolean;
};

export type AnomalyResult = {
  /** Anomalous notional / sampled notional; null only when nothing sampled. */
  fraction: Dec | null;
  /** Sampled trades that validated within their candle's ±0.1% band. */
  tradesValidated: number;
  /** |sampled notional − sub-window OHLCV volume| as % of that volume. */
  notionalMismatchPct: Dec;
  /** False on cap, unverifiable trades, validity or reconciliation failure. */
  supported: boolean;
  /** Typed reason tokens; empty exactly when supported. */
  reasons: string[];
};

/** Per-trade B notional under the module's fixed-unit convention. */
function notionalB(t: Trade, priceBperA: (t: Trade) => Dec): Dec {
  return mulDec(priceBperA(t), t.amountInRaw.toString());
}

/**
 * Validate the capped sample and derive the anomaly fraction it can
 * support. Every reason token in the result is fail-closed: `supported`
 * is true only when the sample is uncapped, fully candle-verifiable,
 * ≥99% valid, and reconciled within 2% of the sub-window volume.
 */
export function analyzeAnomalySample(
  trades: Trade[],
  candleByMinute: Map<number, { low: Dec; high: Dec }>,
  priceBperA: (t: Trade) => Dec,
  ohlcvVolumeB: Dec,
  sampledWindowVolumeB: Dec,
): AnomalyResult {
  const reasons: string[] = [];

  const sample =
    trades.length > MAX_SAMPLE_TRADES
      ? (reasons.push("page_cap"), trades.slice(0, MAX_SAMPLE_TRADES))
      : trades;

  if (sample.length === 0) {
    reasons.push("empty_sample");
    return {
      fraction: null,
      tradesValidated: 0,
      notionalMismatchPct: "0",
      supported: false,
      reasons,
    };
  }

  let validated = 0;
  let missingCandle = false;
  let sampledNotional = "0";
  let anomalousNotional = "0";
  for (const t of sample) {
    const notional = notionalB(t, priceBperA);
    sampledNotional = addDec(sampledNotional, notional);
    if (t.anomalous) {
      anomalousNotional = addDec(anomalousNotional, notional);
    }

    const candle = candleByMinute.get(Math.floor(t.blockTimeUtc / 60));
    if (!candle) {
      missingCandle = true;
      continue;
    }
    const price = priceBperA(t);
    const low = mulDec(candle.low, subDec("1", RANGE_TOLERANCE));
    const high = mulDec(candle.high, addDec("1", RANGE_TOLERANCE));
    if (cmpDec(price, low) >= 0 && cmpDec(price, high) <= 0) {
      validated += 1;
    }
  }
  if (missingCandle) {
    reasons.push("missing_candle");
  }

  const validityPct = divDec(mulDec(String(validated), HUNDRED), String(sample.length));
  if (cmpDec(validityPct, VALIDITY_MIN_PCT) < 0) {
    reasons.push(`trade_validity_${validated}_of_${sample.length}_below_99pct`);
  }

  // Caller-contract guard: a sub-window of the OHLCV window can never
  // carry more volume than the window itself.
  if (cmpDec(sampledWindowVolumeB, ohlcvVolumeB) > 0) {
    reasons.push("sub_window_volume_exceeds_ohlcv");
  }

  let mismatch = "0";
  if (cmpDec(sampledNotional, "0") === 0) {
    reasons.push("zero_sampled_notional");
  } else if (cmpDec(sampledWindowVolumeB, "0") === 0) {
    reasons.push("zero_sub_window_volume");
  } else {
    const delta =
      cmpDec(sampledNotional, sampledWindowVolumeB) >= 0
        ? subDec(sampledNotional, sampledWindowVolumeB)
        : subDec(sampledWindowVolumeB, sampledNotional);
    mismatch = divDec(mulDec(delta, HUNDRED), sampledWindowVolumeB);
    if (cmpDec(mismatch, MISMATCH_MAX_PCT) > 0) {
      reasons.push(`notional_mismatch_${mismatch}pct_above_2`);
    }
  }

  const fraction =
    cmpDec(sampledNotional, "0") === 0 ? null : divDec(anomalousNotional, sampledNotional);

  return {
    fraction,
    tradesValidated: validated,
    notionalMismatchPct: mismatch,
    supported: reasons.length === 0,
    reasons,
  };
}
