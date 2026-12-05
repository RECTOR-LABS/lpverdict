import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

/**
 * Thresholds module (Task 7, SPEC-BE §6.15): the Day-1 caps reader written by
 * Gate G2 and the τ composition the verdict pipeline applies per run.
 *
 * `Dec` is the canonical fixed-precision decimal string type; Task 8's
 * units.ts is its canonical home — this identical alias keeps this module
 * importable before that task lands (structurally the same `string`).
 */
export type Dec = string;

/**
 * Lag cap composition (§6.15): cap = measured minute-OHLCV p95 lag + 60s,
 * capped at 300s.
 */
export const LAG_MARGIN_SECONDS = 60;
export const LAG_CAP_MAX_SECONDS = 300;

/** Least bars oneMinuteP95Bps accepts (§6.15 measurement floor). */
export const MIN_BARS_FOR_P95 = 30;

/**
 * `config/day1-caps.json` as written by `scripts/gates/g2-ohlcv-coverage.ts`
 * (Plan decisions schema). Gate evidence only: at verdict time τ uses the
 * verdict pool's own one-minute p95 computed per run, never these proxy-pool
 * values.
 */
export const Day1CapsSchema = z.object({
  measuredAtUtc: z.string(),
  sampleCount: z.number().int().min(MIN_BARS_FOR_P95),
  measuredP95LagSeconds: z.number().min(0),
  lagCapSeconds: z.number().min(0),
  lagCapMaxSeconds: z.literal(LAG_CAP_MAX_SECONDS),
  swapCoverage: z.number().min(0).max(1),
  returnedCoverage7d: z.number().min(0).max(1),
  retentionDays: z.number().int().min(0),
  largestCompleteHorizonDays: z.number().int().min(0).nullable(),
  r1mP95Bps: z.number().min(0),
});

export type Day1Caps = z.infer<typeof Day1CapsSchema>;

const CAPS_FILE = path.resolve(import.meta.dirname, "../../config/day1-caps.json");

/** Typed reader of the gate-written `config/day1-caps.json`. */
export function loadCaps(): Day1Caps {
  let raw: string;
  try {
    raw = readFileSync(CAPS_FILE, "utf8");
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `day-1 caps unreadable at ${CAPS_FILE} — run scripts/gates/g2-ohlcv-coverage.ts first (${message})`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`day-1 caps are not valid JSON at ${CAPS_FILE} (${message})`);
  }
  return Day1CapsSchema.parse(parsed);
}

function requireNonNegative(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number, got ${value}`);
  }
  return value;
}

/** Micro-bps scale for the τ composition: six decimals, half-up rounding. */
const MICRO_BPS = BigInt(1_000_000);

/**
 * Coverage tolerance τ (§6.15), in bps as a fixed-precision decimal string:
 * `max(2 × r1mP95Bps, (lagCapSeconds/60) × 1bp)`. Computed at micro-bps
 * scale so no float artifacts enter the string; the lag fraction rounds
 * half-up at the sixth decimal.
 */
export function toleranceTau(r1mP95Bps: number, lagCapSeconds: number): Dec {
  requireNonNegative("r1mP95Bps", r1mP95Bps);
  requireNonNegative("lagCapSeconds", lagCapSeconds);
  const volatilityMicroBps = BigInt(Math.round(2 * r1mP95Bps * 1_000_000));
  const lagMicroBps = (BigInt(Math.round(lagCapSeconds)) * MICRO_BPS + BigInt(30)) / BigInt(60);
  return renderMicroBps(volatilityMicroBps >= lagMicroBps ? volatilityMicroBps : lagMicroBps);
}

function renderMicroBps(microBps: bigint): Dec {
  const whole = microBps / MICRO_BPS;
  const frac = microBps % MICRO_BPS;
  if (frac === BigInt(0)) return whole.toString();
  const digits = frac.toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole}.${digits}`;
}

/**
 * OHLCV lag cap: measured p95 lag + 60s, capped at 300s (§6.15). The cap is
 * the per-run lag bound the pipeline enforces; the measured value never
 * lowers it below the 60s margin.
 */
export function lagCapSeconds(measuredP95LagSeconds: number): number {
  requireNonNegative("measuredP95LagSeconds", measuredP95LagSeconds);
  return Math.min(measuredP95LagSeconds + LAG_MARGIN_SECONDS, LAG_CAP_MAX_SECONDS);
}

/** Nearest-rank p95: the ceil(0.95 × n)-th smallest sample (1-based). */
export function p95NearestRank(values: number[]): number {
  if (values.length === 0) throw new Error("p95 needs a non-empty sample");
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil(0.95 * sorted.length);
  return sorted[rank - 1]!;
}

/**
 * Per-run τ input (§6.15): p95 of absolute close-to-close log returns over
 * minute bars, in bps. Requires ≥30 bars — a thinner series cannot anchor a
 * volatility tolerance. Nonpositive closes (corrupt candles) are skipped as
 * unusable pairs.
 */
export function oneMinuteP95Bps(bars: { close: Dec }[]): number {
  if (bars.length < MIN_BARS_FOR_P95) {
    throw new Error(`one-minute p95 needs ≥${MIN_BARS_FOR_P95} bars, got ${bars.length}`);
  }
  const returnsBps: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const prev = Number(bars[i - 1]!.close);
    const curr = Number(bars[i]!.close);
    if (!(prev > 0) || !(curr > 0)) continue;
    returnsBps.push(Math.abs(Math.log(curr / prev)) * 10_000);
  }
  return p95NearestRank(returnsBps);
}
