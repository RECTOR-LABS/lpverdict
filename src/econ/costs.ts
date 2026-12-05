/**
 * All-in action costs (SPEC-BE §6.11, Task 17).
 *
 * For an action `a`: `C_a = N_a + Pr_a + R_nonrefundable,a + E_a + D_a`,
 * every term in B. The three pinned cost levels make §6.11's one-slot and
 * two-slot scenarios and the 0–2E allowance range enumerable for the
 * stress cross-product:
 *
 * - **low**  = priority p50 + allowance 0 + one-slot gap;
 * - **base** = priority p50 + allowance E + one-slot gap;
 * - **high** = priority p95 + allowance 2E + two-slot gap.
 *
 * The allowance is a range, not a certain cost: REBALANCE books `E =
 * V_a × max(r_stale, slippage tolerance)` centrally with the full
 * `[0, 2E]` range displayed at every level — `max()` books whichever of
 * the measured adverse move and the slippage floor is larger, never
 * both. REDUCE and EXIT book `E_a = 0` and `D_a = 0` (slippage
 * thresholds and minimum-output protection are displayed separately,
 * never hidden in cost); WAIT costs nothing at all. Network, priority
 * and rent are one-off and are never divided by the horizon.
 */

import { solToB } from "@/econ/fees";
import { loadPolicy, policyNumberAsDec } from "@/econ/policy";
import { addDec, cmpDec, divDec, mulDec, type Dec } from "@/econ/units";
import type { Action } from "@/schema/receipt";

export interface CostInputs {
  action: Action;
  /** Fee-payer lamports for one transaction (`getFeeForMessage`). */
  networkFeeLamports: bigint;
  /** Recorded SOL price at `usdAsOf` (display conversion, never USDC). */
  solPriceUsd: Dec;
  bPriceUsd: Dec;
  /** p50/p95 priority-fee samples in B — scenarios, not quotes. */
  priorityFeeP50B: Dec;
  priorityFeeP95B: Dec;
  /** Nonrecoverable rent and initialization costs in B. */
  rentNonrefundableB: Dec;
  /** `V_a`: quote-token principal affected by the rebalance, in B. */
  principalAffectedB: Dec;
  /** Measured p95 absolute one-minute adverse return; null = unmeasured. */
  rStale: Dec | null;
  /** Rebalance downtime: projected fee income rate while out of position. */
  projectedFeeRatePerSecondB: Dec;
  measuredSlotSeconds: Dec;
}

/** All-in cost of one action at one pinned level, every component in B. */
export function actionCosts(
  inputs: CostInputs,
  level: "low" | "base" | "high",
): {
  networkB: Dec;
  priorityB: Dec;
  rentNonrefundableB: Dec;
  executionAllowanceB: Dec;
  downtimeB: Dec;
  totalB: Dec;
  allowanceRange: [Dec, Dec] | null;
  slotGapSlots: 1 | 2;
} {
  const slotGapSlots: 1 | 2 = level === "high" ? 2 : 1;

  if (inputs.action === "WAIT") {
    return {
      networkB: "0",
      priorityB: "0",
      rentNonrefundableB: "0",
      executionAllowanceB: "0",
      downtimeB: "0",
      totalB: "0",
      allowanceRange: null,
      slotGapSlots,
    };
  }

  const networkB = solToB(inputs.networkFeeLamports, inputs.solPriceUsd, inputs.bPriceUsd);
  const priorityB = level === "high" ? inputs.priorityFeeP95B : inputs.priorityFeeP50B;
  const rentNonrefundableB = inputs.rentNonrefundableB;

  let executionAllowanceB: Dec = "0";
  let allowanceRange: [Dec, Dec] | null = null;
  let downtimeB: Dec = "0";

  if (inputs.action === "REBALANCE") {
    const floor = divDec(policyNumberAsDec(loadPolicy().slippageToleranceBps), "10000");
    const adverse = inputs.rStale !== null && cmpDec(inputs.rStale, floor) > 0 ? inputs.rStale : floor;
    const allowance = mulDec(inputs.principalAffectedB, adverse);
    const allowanceCap = mulDec(allowance, "2");
    allowanceRange = ["0", allowanceCap];
    executionAllowanceB = level === "low" ? "0" : level === "base" ? allowance : allowanceCap;
    downtimeB = mulDec(
      mulDec(inputs.projectedFeeRatePerSecondB, inputs.measuredSlotSeconds),
      String(slotGapSlots),
    );
  }

  const totalB = addDec(
    addDec(addDec(addDec(networkB, priorityB), rentNonrefundableB), executionAllowanceB),
    downtimeB,
  );

  return {
    networkB,
    priorityB,
    rentNonrefundableB,
    executionAllowanceB,
    downtimeB,
    totalB,
    allowanceRange,
    slotGapSlots,
  };
}
