/**
 * Unit conventions — the verified decimal path (Task 8).
 *
 * Every kernel value is either a raw bigint base-unit integer or a `Dec`:
 * a canonical fixed-precision decimal string in human units. All arithmetic
 * below runs over bigint scaled integers at `DEC_SCALE` fractional digits —
 * no float ever enters a kernel value. The two exceptions are documented at
 * their sites: `priceToTickIndex` seeds a float estimate from the plan's
 * ln(P)/ln(1.0001) formula but corrects it with exact fixed-point
 * comparisons, and the test suite cross-checks against
 * `@orca-so/whirlpools-core` (whose public API is f64).
 */

/** Canonical fixed-precision decimal string in human units (e.g. `"1234.5"`). */
export type Dec = string;

/**
 * Internal fixed-point scale: every `Dec` arithmetic operand is held as
 * `value × 10^DEC_SCALE` in a bigint. 18 digits matches the plan's default
 * `divDec` scale and keeps 6/8/9-decimal token amounts exact.
 */
export const DEC_SCALE = 18;

const SCALE = BigInt(10) ** BigInt(DEC_SCALE);
const Q64 = BigInt(1) << BigInt(64);
/** Scale (fractional digits) used for exact tick-boundary comparisons. */
const TICK_SCALE = 30;
const TICK_SCALE_DEN = BigInt(10) ** BigInt(TICK_SCALE);
/** 1.0001 rendered at TICK_SCALE: the per-tick price ratio. */
const TICK_RATIO = BigInt(10001) * BigInt(10) ** BigInt(TICK_SCALE - 4);

/** Half-up (away from zero) integer division of bigints. */
function divHalfUp(n: bigint, d: bigint): bigint {
  if (d === BigInt(0)) throw new RangeError("division by zero");
  const negative = n < BigInt(0) !== d < BigInt(0);
  const a = n < BigInt(0) ? -n : n;
  const b = d < BigInt(0) ? -d : d;
  let q = a / b;
  if ((a % b) * BigInt(2) >= b) q += BigInt(1);
  return negative ? -q : q;
}

/** Floor of the square root of a nonnegative bigint (Newton's method). */
function isqrt(n: bigint): bigint {
  if (n < BigInt(0)) throw new RangeError("isqrt of a negative value");
  if (n < BigInt(2)) return n;
  let x = BigInt(1) << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) {
    const y = (x + n / x) >> BigInt(1);
    if (y >= x) return x;
    x = y;
  }
}

/**
 * Strict parser: plain decimal notation only (optional `-`, digits, one
 * optional fractional part) — exponent notation, whitespace, empty and
 * multi-dot strings throw `TypeError`. More than `DEC_SCALE` fractional
 * digits round half-up instead of truncating.
 */
function parse(s: Dec): bigint {
  const { num, den } = parseExact(s);
  return divHalfUp(num * SCALE, den);
}

/** Exact fraction behind a `Dec` (no scale loss), denominator positive. */
function parseExact(s: Dec): { num: bigint; den: bigint } {
  if (!/^-?(0|[1-9]\d*)(\.\d+)?$/.test(s)) {
    throw new TypeError(`not a canonical decimal string: ${JSON.stringify(s)}`);
  }
  const negative = s.startsWith("-");
  const body = negative ? s.slice(1) : s;
  const [int, frac = ""] = body.split(".");
  const num = BigInt(int + frac);
  const den = BigInt(10) ** BigInt(frac.length);
  return { num: negative ? -num : num, den };
}

/** Render a value scaled by 10^`digits` as a canonical `Dec` string. */
function render(scaled: bigint, digits: number = DEC_SCALE): Dec {
  const den = BigInt(10) ** BigInt(digits);
  const negative = scaled < BigInt(0);
  const abs = negative ? -scaled : scaled;
  const int = abs / den;
  const frac = abs % den;
  if (frac === BigInt(0)) return (negative && int !== BigInt(0) ? "-" : "") + int.toString();
  const fracDigits = frac.toString().padStart(digits, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${int.toString()}.${fracDigits}`;
}

function requireNonNegativeInt(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a nonnegative integer, got ${value}`);
  }
  return value;
}

/** `a + b` at the fixed internal scale. */
export function addDec(a: Dec, b: Dec): Dec {
  return render(parse(a) + parse(b));
}

/** `a − b` at the fixed internal scale. */
export function subDec(a: Dec, b: Dec): Dec {
  return render(parse(a) - parse(b));
}

/** `a × b` at the fixed internal scale, half-up rounding. */
export function mulDec(a: Dec, b: Dec): Dec {
  return render(divHalfUp(parse(a) * parse(b), SCALE));
}

/**
 * `n / d` rendered with `scale` fractional digits (default `DEC_SCALE`),
 * half-up rounding; the canonical `Dec` renderer trims trailing zeros.
 */
export function divDec(n: Dec, d: Dec, scale: number = DEC_SCALE): Dec {
  if (!Number.isInteger(scale) || scale < 0) {
    throw new RangeError(`scale must be a nonnegative integer, got ${scale}`);
  }
  if (parse(d) === BigInt(0)) throw new RangeError("divDec: division by zero");
  return render(divHalfUp(parse(n) * BigInt(10) ** BigInt(scale), parse(d)), scale);
}

/**
 * Unit-conversion seam for the receipt export boundary (§6.10 unit basis):
 * a fraction-form share ("0.624251" meaning 62.4251%) rendered as the exact
 * PERCENT-form string "62.4251" — a ×100 over exact `Dec` arithmetic, never
 * a float. The policy comparison stays fraction-vs-fraction; only the
 * receipt's Pct-named exposure fields pass through here.
 */
export function decFractionToPercent(fraction: Dec): Dec {
  return mulDec(fraction, "100");
}

/** Three-way compare: −1, 0 or 1. */
export function cmpDec(a: Dec, b: Dec): number {
  const pa = parse(a);
  const pb = parse(b);
  return pa < pb ? -1 : pa > pb ? 1 : 0;
}

/**
 * `√a` rendered with `scale` fractional digits (default `DEC_SCALE`).
 * Evaluated as the exact integer square root of the fraction behind
 * `a`: `√(num/den)·10^scale = isqrt(num·den·10^(2·scale))/den` — so a
 * perfect square renders exactly and any other value floors, never
 * rounding upward past `a`.
 */
export function sqrtDec(a: Dec, scale: number = DEC_SCALE): Dec {
  requireNonNegativeInt("scale", scale);
  const { num, den } = parseExact(a);
  if (num < BigInt(0)) throw new RangeError("sqrtDec of a negative value");
  return render(isqrt(num * den * BigInt(10) ** BigInt(2 * scale)) / den, scale);
}

/**
 * Raw base-unit integer with `decimals` fractional digits → human `Dec`
 * (never a float). Exact while `decimals ≤ DEC_SCALE`; beyond it a raw
 * unit is smaller than 10^-18 and the value rounds half-up at `DEC_SCALE`.
 */
export function adjustDecimals(raw: bigint, decimals: number): Dec {
  requireNonNegativeInt("decimals", decimals);
  return render(
    decimals <= DEC_SCALE
      ? raw * BigInt(10) ** BigInt(DEC_SCALE - decimals)
      : divHalfUp(raw, BigInt(10) ** BigInt(decimals - DEC_SCALE)),
  );
}

/**
 * Q64.64 fixed-point value whose integer part is in raw base units →
 * human `Dec`: `x64 / (2^64 × 10^decimals)`, half-up at `DEC_SCALE`.
 */
export function q6464ToHuman(x64: bigint, decimals: number): Dec {
  requireNonNegativeInt("decimals", decimals);
  return render(divHalfUp(x64 * SCALE, Q64 * BigInt(10) ** BigInt(decimals)));
}

/**
 * sqrtPriceX64 → price in human units:
 * `(sqrtPrice / 2^64)^2 × 10^(decimalsA − decimalsB)`, half-up at
 * `DEC_SCALE`. `sqrtPriceX64` is a Q64.64 square root, so the squared
 * denominator is 2^128.
 */
export function sqrtPriceX64ToPrice(
  sqrtPriceX64: bigint,
  decimalsA: number,
  decimalsB: number,
): Dec {
  requireNonNegativeInt("decimalsA", decimalsA);
  requireNonNegativeInt("decimalsB", decimalsB);
  if (sqrtPriceX64 < BigInt(0)) {
    throw new RangeError("sqrtPriceX64 must be nonnegative");
  }
  const shift = decimalsA - decimalsB;
  const num = sqrtPriceX64 * sqrtPriceX64 * BigInt(10) ** BigInt(Math.max(shift, 0));
  const den = Q64 * Q64 * BigInt(10) ** BigInt(Math.max(-shift, 0));
  return render(divHalfUp(num * SCALE, den));
}

/**
 * Price in human units → sqrtPriceX64, the floor of
 * `2^64 × sqrt(P × 10^(decimalsB − decimalsA))` via integer square root of
 * the exact rational `2^128 × P × 10^(decimalsB − decimalsA)`:
 * `floor(sqrt(num/den)) = isqrt(num × den) / den`.
 */
export function priceToSqrtPriceX64(
  price: Dec,
  decimalsA: number,
  decimalsB: number,
): bigint {
  requireNonNegativeInt("decimalsA", decimalsA);
  requireNonNegativeInt("decimalsB", decimalsB);
  const { num, den } = parseExact(price);
  if (num <= BigInt(0)) throw new RangeError("price must be positive");
  const shift = decimalsB - decimalsA;
  const n = num * BigInt(10) ** BigInt(Math.max(shift, 0));
  const d = den * BigInt(10) ** BigInt(Math.max(-shift, 0));
  return isqrt(Q64 * Q64 * n * d) / d;
}

/**
 * `1.0001^tick` at TICK_SCALE fractional digits. Positive exponents
 * exponentiate by squaring (flooring each multiply — downward error
 * ≪ one tick's 1bp step); negative exponents invert the positive power.
 */
function powTick(tick: number): bigint {
  let result = TICK_SCALE_DEN;
  let base = TICK_RATIO;
  let remaining = Math.abs(tick);
  while (remaining > 0) {
    if (remaining % 2 === 1) result = (result * base) / TICK_SCALE_DEN;
    remaining >>= 1;
    if (remaining > 0) base = (base * base) / TICK_SCALE_DEN;
  }
  return tick < 0 ? divHalfUp(TICK_SCALE_DEN * TICK_SCALE_DEN, result) : result;
}

/**
 * Price in human units → tick index: the floor of `ln(P)/ln(1.0001)`,
 * i.e. the largest integer `t` with `1.0001^t ≤ P`. The plan's float
 * formula only seeds the estimate; the returned tick is corrected by
 * exact TICK_SCALE comparisons, so float error never leaks into it.
 */
export function priceToTickIndex(price: Dec): number {
  const { num, den } = parseExact(price);
  if (num <= BigInt(0)) throw new RangeError("price must be positive");
  const estimate = Math.log(Number(price)) / Math.log(1.0001);
  if (!Number.isFinite(estimate)) {
    throw new RangeError("price out of range for tick conversion");
  }
  let tick = Math.floor(estimate);
  const p = divHalfUp(num * TICK_SCALE_DEN, den);
  while (powTick(tick) > p) tick -= 1;
  while (powTick(tick + 1) <= p) tick += 1;
  return tick;
}

/** Tick index → price in human units: `1.0001^tick` at `DEC_SCALE`. */
export function tickIndexToPrice(tick: number): Dec {
  if (!Number.isInteger(tick)) {
    throw new RangeError(`tick must be an integer, got ${tick}`);
  }
  return render(divHalfUp(powTick(tick), BigInt(10) ** BigInt(TICK_SCALE - DEC_SCALE)));
}

/** `10^k` as a canonical `Dec` (negative k shifts under the decimal point). */
export function pow10Of(k: number): Dec {
  if (!Number.isInteger(k)) throw new RangeError(`exponent must be an integer, got ${k}`);
  return k >= 0 ? `1${"0".repeat(k)}` : `0.${"0".repeat(-k - 1)}1`;
}

/** A tick's raw-ratio price (`1.0001^tick`) converted to human B per A. */
export function humanTickPriceOf(tick: number, decimalsA: number, decimalsB: number): Dec {
  return mulDec(tickIndexToPrice(tick), pow10Of(decimalsA - decimalsB));
}
