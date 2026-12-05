/**
 * Bounded anomaly sampling (Task 13; SPEC-BE §6.7, §7.3, §10.1).
 *
 * The most-recent-complete-24h anomalous trade sample (at most 10 pages /
 * 3,000 trades) is accepted only when it can carry the anomaly fraction:
 * ≥99% of sampled trades must price within their candle's low/high ±0.1%,
 * and the sampled notional must reconcile within 2% of the OHLCV volume
 * over the **actual sampled sub-window** (first to last complete minute
 * containing sampled trades), never the full 24h. When every check holds,
 * `fraction` (anomalous-notional share of the sampled notional) feeds the
 * caller's sensitivity range `[V_ohlc × (1 − fraction), V_ohlc]` — never
 * an exact subtraction. Caps or failed checks return `supported: false`
 * with typed reasons; the caller maps that to `ANOMALY_UNSUPPORTED`.
 *
 * Per-trade B notional convention: `√(priceBperA(t) × amountInRaw ×
 * amountOutRaw)`. With `x` = the trade's B-leg raw amount and `y` = its
 * A-leg raw amount, the caller's price is `p = (x/y) × 10^(dA−dB)` in
 * **both** input directions (the G3 pair of formulas), so
 * `p × in × out = x² × 10^(dA−dB)` and the root is `x × 10^((dA−dB)/2)`
 * — true B notional times one constant `10^((dA+dB)/2)` per pool,
 * regardless of direction or price. A `priceBperA × amountInRaw`
 * convention would NOT be direction-agnostic (input-B trades pick up an
 * extra raw-price factor). Ratios — `fraction` and the mismatch — are
 * therefore exact; the caller must pass `sampledWindowVolumeB` (and
 * `ohlcvVolumeB`) in that same scaled convention, since the reconciliation
 * compares magnitudes while the ratios it gates are scale-invariant.
 */

import {
  DEC_SCALE,
  addDec,
  cmpDec,
  divDec,
  mulDec,
  subDec,
  type Dec,
} from "@/econ/units";

/** §6.7: at most 10 pages / 3,000 trades per UTC-day-cached sample. */
export const MAX_SAMPLE_TRADES = 3000;

/** §6.7 candle-range tolerance: ±0.1% around the candle's low/high. */
const RANGE_TOLERANCE = "0.001";

const HUNDRED = "100";
const VALIDITY_MIN_PCT = "99";
const MISMATCH_MAX_PCT = "2";
const SCALE = BigInt(10) ** BigInt(DEC_SCALE);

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

/** Exact scaled bigint behind a plain decimal `Dec` string. */
function parseDec(s: Dec): bigint {
  const body = s.startsWith("-") ? s.slice(1) : s;
  const [intPart, fracPart = ""] = body.split(".");
  const digits =
    (intPart === "" ? "0" : intPart) +
    fracPart.padEnd(DEC_SCALE, "0").slice(0, DEC_SCALE);
  const scaled = BigInt(digits);
  return s.startsWith("-") ? -scaled : scaled;
}

/** Render a value scaled by `10^DEC_SCALE` as a canonical `Dec` string. */
function renderScale(scaled: bigint): Dec {
  const digits = DEC_SCALE;
  const s = scaled.toString().padStart(digits + 1, "0");
  const intPart = s.slice(0, s.length - digits);
  const fracPart = s.slice(-digits).replace(/0+$/, "");
  return fracPart === "" ? intPart : `${intPart}.${fracPart}`;
}

/** Floor of the square root of a nonnegative bigint (Newton's method). */
function isqrt(n: bigint): bigint {
  if (n < BigInt(0)) throw new RangeError("sqrt of a negative value");
  if (n < BigInt(2)) return n;
  let x = n;
  let y = (x + n / x) >> BigInt(1);
  while (y < x) {
    x = y;
    y = (x + n / x) >> BigInt(1);
  }
  return x;
}

/**
 * Per-trade B notional: `√(price × in × out)` at `DEC_SCALE`, the
 * direction-agnostic scale documented on the module (floor error below
 * one unit in the last scaled digit — negligible next to the ±0.1% and
 * 2% gates). Leg amounts are raw base units, nonnegative by domain.
 */
function notionalB(t: Trade, price: Dec): Dec {
  const q = mulDec(mulDec(price, t.amountInRaw.toString()), t.amountOutRaw.toString());
  return renderScale(isqrt(parseDec(q) * SCALE));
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
    const price = priceBperA(t);
    const notional = notionalB(t, price);
    sampledNotional = addDec(sampledNotional, notional);
    if (t.anomalous) {
      anomalousNotional = addDec(anomalousNotional, notional);
    }

    const candle = candleByMinute.get(Math.floor(t.blockTimeUtc / 60));
    if (!candle) {
      missingCandle = true;
      continue;
    }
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
