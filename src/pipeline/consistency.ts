/**
 * Snapshot materiality comparison (SPEC-BE §5, §6.15).
 *
 * Pure: two raw passes over the same position/pool are compared against the
 * ratified materiality tolerances — position bytes must be identical (which
 * also pins the position's fee-growth checkpoints, they live inside those
 * bytes), pool price drift within `materialityDeltaLnP` ln-units, other-
 * liquidity drift within `materialityLOtherRel`, pool fee-growth globals
 * within `materialityFeeGrowthRel` where a zero↔nonzero transition is
 * material unless both values are zero.
 *
 * `STALE_RPC_RETRY` and `SNAPSHOT_CHANGED` are internal loop states (§8.1):
 * they never reach a receipt or a screen — exhaustion surfaces the terminal
 * `SNAPSHOT_UNSTABLE` from `takeSnapshot` (Task 26's snapshot module).
 */

import { isPositionInRange } from "@orca-so/whirlpools-core";

import { loadPolicy, policyNumberAsDec, type Policy } from "@/econ/policy";

/** Comparison-relevant projection of one raw snapshot pass. */
export interface RawSnapshot {
  /** Context slot the pass read at — every account read of the pass shares it. */
  chainSlot: number;
  /** Raw position account bytes; byte-equal across passes (§5). */
  positionBytes: Uint8Array;
  positionLiquidity: bigint;
  positionLowerTick: number;
  positionUpperTick: number;
  poolCurrentTick: number;
  /** Active pool liquidity at the current tick (§6.5). */
  poolLiquidity: bigint;
  sqrtPriceX64: bigint;
  feeGrowthGlobalA: bigint;
  feeGrowthGlobalB: bigint;
}

/** The two retryable states the §5 loop knows — both stay internal (§8.1). */
export type ConsistencyCode = "STALE_RPC_RETRY" | "SNAPSHOT_CHANGED";

export interface ConsistencyResult {
  ok: boolean;
  code: ConsistencyCode;
  reason: string;
}

/**
 * §6.15 materiality comparison of consecutive passes. The pinned two-arg
 * call defaults to the ratified policy; the optional third argument exists
 * so tests (and future callers) can pin tolerances explicitly.
 */
export function snapshotConsistent(
  before: RawSnapshot,
  after: RawSnapshot,
  policy: Policy = loadPolicy(),
): ConsistencyResult {
  if (!bytesEqual(before.positionBytes, after.positionBytes)) {
    return changed("position_bytes_changed");
  }
  if (after.chainSlot < before.chainSlot) {
    // A later read served an older state — a lagging replica, not material drift.
    return { ok: false, code: "STALE_RPC_RETRY", reason: "slot_regression" };
  }
  // |Δln P| = 2·|Δln sqrtPriceX64| — the constant decimals term cancels in
  // the delta, so the ratio of raw x64 values carries the whole comparison.
  const deltaLnP = Math.abs(2 * (Math.log(Number(after.sqrtPriceX64)) - Math.log(Number(before.sqrtPriceX64))));
  if (!(deltaLnP <= policy.materialityDeltaLnP)) {
    return changed("price_drift");
  }
  if (!otherLiquidityStable(before, after, policy)) {
    return changed("other_liquidity_drift");
  }
  const { num, den } = materialityFraction(policy.materialityFeeGrowthRel);
  const sides: [string, bigint, bigint][] = [
    ["a", before.feeGrowthGlobalA, after.feeGrowthGlobalA],
    ["b", before.feeGrowthGlobalB, after.feeGrowthGlobalB],
  ];
  for (const [side, beforeValue, afterValue] of sides) {
    if (!feeGrowthStable(beforeValue, afterValue, num, den)) {
      return changed(`fee_growth_drift_${side}`);
    }
  }
  // The pinned result shape always carries a code; consumers branch on `ok`
  // and the code is only meaningful when a retry is being decided.
  return { ok: true, code: "SNAPSHOT_CHANGED", reason: "consistent" };
}

function changed(reason: string): ConsistencyResult {
  return { ok: false, code: "SNAPSHOT_CHANGED", reason };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** §6.5: pool active liquidity minus this position's if-active share (zero out of range). */
function otherLiquidity(snapshot: RawSnapshot): bigint {
  const positionIfActive = isPositionInRange(
    snapshot.sqrtPriceX64,
    snapshot.positionLowerTick,
    snapshot.positionUpperTick,
  )
    ? snapshot.positionLiquidity
    : BigInt(0);
  return snapshot.poolLiquidity - positionIfActive;
}

/**
 * `|L_other_after − L_other_before| / L_other_before ≤ materialityLOtherRel`
 * in exact BigInt arithmetic — a rational policy fraction cross-multiplied,
 * never a float quotient. An `L_other_before` of zero tolerates no drift.
 */
function otherLiquidityStable(before: RawSnapshot, after: RawSnapshot, policy: Policy): boolean {
  const beforeOther = otherLiquidity(before);
  const afterOther = otherLiquidity(after);
  const delta = absBigint(afterOther - beforeOther);
  if (beforeOther === BigInt(0)) return delta === BigInt(0);
  const { num, den } = materialityFraction(policy.materialityLOtherRel);
  return delta * den <= absBigint(beforeOther) * num;
}

/**
 * Relative fee-growth drift with the §6.15 zero rule: both zero → stable;
 * zero↔nonzero → material; otherwise exact cross-multiplied comparison.
 */
function feeGrowthStable(beforeValue: bigint, afterValue: bigint, num: bigint, den: bigint): boolean {
  if (beforeValue === BigInt(0) || afterValue === BigInt(0)) return beforeValue === afterValue;
  return absBigint(afterValue - beforeValue) * den <= beforeValue * num;
}

/** Decimal policy fraction → exact BigInt numerator/denominator ("0.01" → 1/100). */
function materialityFraction(value: number): { num: bigint; den: bigint } {
  const dec = policyNumberAsDec(value);
  const [int, frac = ""] = dec.split(".");
  return {
    num: BigInt(`${int}${frac}`),
    den: BigInt(10) ** BigInt(frac.length),
  };
}

function absBigint(value: bigint): bigint {
  return value < BigInt(0) ? -value : value;
}
