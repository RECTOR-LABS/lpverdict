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

export type DeltaDirection = "success" | "error" | "warning" | "neutral";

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
