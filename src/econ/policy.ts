/**
 * Exposure policy and the ratified policy config (SPEC-BE §6.10, §6.15,
 * §6.12). `config/policy.json` is the single ratifiable home for every
 * threshold the pipeline enforces; `loadPolicy` reads it typed, parses it
 * once and caches the result. The two §6.10 judgments exposed here are
 * warnings-only or block-only signals — per the strict-gate rule they never
 * pick an action themselves (verdict precedence is §6.14's, not this
 * module's).
 */

import { readFileSync } from "node:fs";
import { configFilePath } from "@/econ/config-paths";
import { z } from "zod";
import { cmpDec, divDec, mulDec, type Dec } from "@/econ/units";
import { DecSchema, type ReceiptWarning } from "@/schema/receipt";

/** Share scale for value fractions: six fractional digits, half-up. */
const SHARE_SCALE = 6;

/* ───────────────────────── Policy config ───────────────────────── */

export const PolicySchema = z
  .object({
    maxActiveLiquidityShareWarn: z.number().min(0).max(1),
    maxActiveLiquidityShareBlock: z.number().min(0).max(1),
    singleTokenRangeExposure: z.number().min(0).max(1),
    residualCapOfPrincipal: z.number().min(0).max(1),
    liquidityGrowthEpsilon: z.number().min(0).max(1),
    slotLagMax: z.number().int().min(0),
    sourceAgeSeconds: z.number().int().min(0),
    snapshotMaxAttempts: z.number().int().min(1),
    snapshotWindowSeconds: z.number().int().min(0),
    materialityDeltaLnP: z.number().min(0),
    materialityLOtherRel: z.number().min(0),
    materialityFeeGrowthRel: z.number().min(0),
    ohlcvLagCapMaxSeconds: z.number().int().min(0),
    ohlcvLagSlackSeconds: z.number().int().min(0),
    returnedCoverageMin: z.number().min(0).max(1),
    swapCoverageMin: z.number().min(0).max(1),
    swapCoverageLvrMin: z.number().min(0).max(1),
    completeWindowsMin: z.number().int().min(0),
    lvrMinUtcDays: z.number().int().min(0),
    slippageToleranceBps: z.number().int().min(0),
    reduceFractions: z.array(z.number().min(0).max(1)).min(1),
    centerGridStep: z.number().min(0),
    centerGridJ: z.array(z.number().int()).min(1),
    minDiscoveryActiveShare: z.number().min(0),
  })
  .refine(
    (p) => p.maxActiveLiquidityShareWarn < p.maxActiveLiquidityShareBlock,
    "maxActiveLiquidityShareWarn must stay below maxActiveLiquidityShareBlock",
  );

export type Policy = z.infer<typeof PolicySchema>;

const POLICY_FILE = configFilePath("policy.json");

let cachedPolicy: Policy | null = null;

/** Typed reader of the ratified `config/policy.json`; parsed once, cached. */
export function loadPolicy(): Policy {
  if (cachedPolicy !== null) return cachedPolicy;
  let raw: string;
  try {
    raw = readFileSync(POLICY_FILE, "utf8");
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`policy config unreadable at ${POLICY_FILE} (${message})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`policy config is not valid JSON at ${POLICY_FILE} (${message})`);
  }
  cachedPolicy = PolicySchema.parse(parsed);
  return cachedPolicy;
}

/**
 * Config number → canonical `Dec` for exact fixed-point comparisons. The
 * ratified values are all plain decimals; anything JSON round-trips into
 * exponent notation is a config defect, not a threshold to enforce.
 */
export function policyNumberAsDec(value: number): Dec {
  const rendered = String(value);
  const checked = DecSchema.safeParse(rendered);
  if (!checked.success) {
    throw new RangeError(`policy threshold ${rendered} is not a plain decimal`);
  }
  return checked.data;
}

/* ─────────────────────── §6.10 exposure policy ─────────────────────── */

/** Value shares of a position across the two tokens. */
export interface Exposure {
  /** Token A's share of LP value, or `"UNKNOWN"` on a zero denominator. */
  aPct: Dec | "UNKNOWN";
  /** Token B's share of LP value, or `"UNKNOWN"` on a zero denominator. */
  bPct: Dec | "UNKNOWN";
}

/** Policy evaluation input, receipt-shaped. */
export interface PolicyInput {
  /** Current active liquidity share `s0` of the position (§6.5). */
  s0: Dec;
  /** Value shares across the two tokens. */
  exposure: Exposure;
  /** LP principal value in B; carried for receipt state — policy judges shares. */
  vLp: Dec;
}

/** §6.10 outcome: warnings plus whether rebalance is blocked. */
export interface PolicyDecision {
  warnings: ReceiptWarning[];
  rebalanceBlocked: boolean;
}

/**
 * §6.10 exposure policy. Active share: strictly above the warn threshold
 * warns; strictly above the block threshold marks the active share
 * unsupported and blocks rebalance (the unsupported signal supersedes the
 * warn — a share past the block is past the warn too). Exposure: at or
 * above the single-token threshold, a `SINGLE_TOKEN_RANGE_EXPOSURE`
 * warning — warning-only by §6.10, because REDUCE cannot cure a
 * range-edge concentration, so it never caps an action.
 */
export function evaluatePolicy(state: PolicyInput): PolicyDecision {
  const policy = loadPolicy();
  const warnings: ReceiptWarning[] = [];
  let rebalanceBlocked = false;

  if (cmpDec(state.s0, policyNumberAsDec(policy.maxActiveLiquidityShareBlock)) > 0) {
    warnings.push("ACTIVE_SHARE_UNSUPPORTED");
    rebalanceBlocked = true;
  } else if (cmpDec(state.s0, policyNumberAsDec(policy.maxActiveLiquidityShareWarn)) > 0) {
    warnings.push("ACTIVE_SHARE_WARNING");
  }

  const singleToken = policyNumberAsDec(policy.singleTokenRangeExposure);
  const { aPct, bPct } = state.exposure;
  if (
    (aPct !== "UNKNOWN" && cmpDec(aPct, singleToken) >= 0) ||
    (bPct !== "UNKNOWN" && cmpDec(bPct, singleToken) >= 0)
  ) {
    warnings.push("SINGLE_TOKEN_RANGE_EXPOSURE");
  }

  return { warnings, rebalanceBlocked };
}

/**
 * Value shares across the two tokens (§6.10): token A's human amount
 * converted through `priceB` — the B-per-A price, the codebase's canonical
 * orientation — token B already denominated in B. A nonpositive `vLp`
 * carries no denominator, so both shares report `"UNKNOWN"` and are never
 * falsified as `"0"`.
 */
export function exposureShares(
  amountAHuman: Dec,
  amountBHuman: Dec,
  vLp: Dec,
  priceB: Dec,
): Exposure {
  // Unit basis (§6.10): these shares are FRACTION-form (0.995 = 99.5%) —
  // the same form the policy gates compare against. The receipt's
  // Pct-named fields convert to percent at the engine's export boundary
  // (`decFractionToPercent`); nothing downstream of this function rescales.
  if (cmpDec(vLp, "0") <= 0) return { aPct: "UNKNOWN", bPct: "UNKNOWN" };
  return {
    aPct: divDec(mulDec(amountAHuman, priceB), vLp, SHARE_SCALE),
    bPct: divDec(amountBHuman, vLp, SHARE_SCALE),
  };
}
