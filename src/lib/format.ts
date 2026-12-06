/**
 * The single formatting pair for every numeric value and delta badge on
 * every surface (SPEC-FE: the client is render-only — receipt decimal
 * strings arrive as text and are never parsed into floats for display).
 */

const DECIMAL_PATTERN = /^(-?)(\d+)(\.\d+)?$/;
const ZERO_PATTERN = /^0+(\.0+)?$/;

function groupDigits(integerPart: string): string {
  if (integerPart.length <= 3) return integerPart;
  return integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Groups the integer digits of a decimal string (fraction kept verbatim,
 * precision never rounded) and appends the optional unit.
 * Input that is not a plain decimal string is returned unchanged.
 */
export function formatValue(value: string, unit?: string): string {
  const match = DECIMAL_PATTERN.exec(value.trim());
  if (!match) return value;
  const rendered = `${match[1] ?? ""}${groupDigits(match[2] ?? "0")}${match[3] ?? ""}`;
  return unit ? `${rendered} ${unit}` : rendered;
}

/**
 * Converts a 0–1 fraction decimal string to a percent decimal string by
 * exact string-space ×100 (no floats): "1" -> "100", "0.99" -> "99",
 * "0.995" -> "99.5". Display only — coverage producers keep their
 * ratified fraction contract.
 */
export function fractionToPercent(fraction: string): string {
  const [int = "0", frac = ""] = fraction.split(".");
  const padded = frac.padEnd(2, "0");
  const whole = `${int}${padded.slice(0, 2)}`.replace(/^0+(?=\d)/, "");
  const rest = padded.slice(2).replace(/0+$/, "");
  return rest === "" ? whole : `${whole}.${rest}`;
}

export type DeltaDirection = "success" | "error" | "warning" | "neutral";

/**
 * Adds two nonnegative canonical decimal strings exactly, in string space
 * (SPEC-FE: the client never parses receipt decimals into floats). Used for
 * the SPEC-FE §6.2 mandated fee + reward income sum; the result feeds
 * `formatValue`, it never replaces a receipt field.
 */
export function addDecimals(a: string, b: string): string {
  const [intA = "0", fracA = ""] = a.split(".");
  const [intB = "0", fracB = ""] = b.split(".");
  const fracLen = Math.max(fracA.length, fracB.length);
  const width = Math.max(intA.length, intB.length) + fracLen;
  const digitsA = (intA + fracA.padEnd(fracLen, "0")).padStart(width, "0");
  const digitsB = (intB + fracB.padEnd(fracLen, "0")).padStart(width, "0");
  const len = width;
  let carry = 0;
  let out = "";
  for (let i = len - 1; i >= 0; i--) {
    const sum =
      Number.parseInt(digitsA[i] ?? "0", 10) + Number.parseInt(digitsB[i] ?? "0", 10) + carry;
    carry = sum >= 10 ? 1 : 0;
    out = `${sum % 10}${out}`;
  }
  if (carry === 1) out = `1${out}`;
  const intPart = out.slice(0, out.length - fracLen);
  const fracPart = out.slice(out.length - fracLen).replace(/0+$/, "");
  return fracPart === "" ? intPart : `${intPart}.${fracPart}`;
}

export interface FormattedDelta {
  text: string;
  direction: DeltaDirection;
}

/**
 * Sign-classifies a decimal string for a delta badge: negative renders as
 * error, positive (with an explicit sign) as success, zero as neutral.
 */
export function formatDelta(value: string): FormattedDelta {
  const match = DECIMAL_PATTERN.exec(value.trim());
  if (!match) return { text: value, direction: "neutral" };
  const sign = match[1] ?? "";
  const magnitude = `${match[2] ?? "0"}${match[3] ?? ""}`;
  if (ZERO_PATTERN.test(magnitude)) {
    return { text: `${groupDigits(match[2] ?? "0")}${match[3] ?? ""}`, direction: "neutral" };
  }
  const text = `${sign === "-" ? "-" : "+"}${groupDigits(match[2] ?? "0")}${match[3] ?? ""}`;
  return { text, direction: sign === "-" ? "error" : "success" };
}
