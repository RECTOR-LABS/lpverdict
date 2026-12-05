/**
 * Action net values at the horizon (Task 19; SPEC-BE §6.13, §10.1).
 *
 * For a scenario price `P_h` and cost level `k`, every arm's net value is
 * its post-action principal value plus the carried current fees plus the
 * declared top-up, minus the action's all-in cost:
 *
 * - `NV_wait      = V_LP(P_h; L, bounds) + F_owed(P_h) + U − C_wait`
 * - `NV_rebalance = V_LP(P_h; L', bounds') + residual_x·P_h + residual_y
 *                    + F_owed(P_h) + U − C_rebalance`
 * - `NV_reduce    = V_LP(P_h; L_remaining, bounds) + withdrawn_x·P_h
 *                    + withdrawn_y + F_owed(P_h) + U − C_reduce`
 * - `NV_exit      = withdrawn_x·P_h + withdrawn_y + F_owed(P_h) + U − C_exit`
 *
 * Bookkeeping discipline (§6.12 step 1, §6.13, §10.1 "Rebalance inventory
 * conservation"):
 *
 * - `F_owed(P_h)` appears **exactly once** per arm — never inside a
 *   close quote, residual or withdrawn principal;
 * - `U = T_A·P_h + T_B` enters every arm identically, so it cancels from
 *   every advantage over WAIT and can never flip the verdict;
 * - residual and withdrawn amounts are principal-only SDK-quote outputs
 *   carried by the arm, never proportional approximations.
 *
 * The scenario incomes `F_h`/`R_h` (§6.7) are deliberately **not** part
 * of this module: they depend on the volume/TIR/coverage cross-product
 * that only the cell builder (Task 19's `buildPairedCells`) enumerates,
 * which adds them to the net value it stamps on each cell.
 *
 * Units: arm liquidity is in human hybrid units (√(A·B) of human token
 * amounts — raw liquidity divided by 10^((dA+dB)/2), Task 37's arms
 * builder converts), bounds and prices are human B-per-A `Dec`s, and
 * residual/withdrawn amounts are human token `Dec`s. All arithmetic is
 * the verified decimal path (Task 8); no floats anywhere.
 */

import type { Action, ArmEconomics } from "@/schema/receipt";
import { addDec, cmpDec, divDec, mulDec, sqrtDec, subDec, type Dec } from "@/econ/units";

/** One cell of the scenario cross-product: the tuple every arm is
 * paired on (§6.7 "cells are paired by name and level"). */
export type CellContext = {
  price: Dec;
  volumeQ: "0.25" | "0.50" | "0.75";
  tirLevel: "min" | "mid" | "max";
  coverage: Dec;
  costLevel: "low" | "base" | "high";
  anomalyLevel: "observed" | "adjusted";
};

/** Values carried into a net-value evaluation at one cell price. */
export interface NetValueCarry {
  /** `F_owed(P_h)` at the cell price (§6.3) — applied exactly once. */
  feesOwedAtPrice: Dec;
  /** `U = T_A·P_h + T_B`; `"0"` when no top-up was declared. */
  topUpValue: Dec;
}

/**
 * LP principal value `x·P + y` of a liquidity `L` on `[lower, upper]`
 * at price `P` (§6.2 in human units): below the lower bound the position
 * is all A, above the upper all B, in range the standard CLMM amounts.
 */
function lpValueAt(liquidity: Dec, bounds: { lower: Dec; upper: Dec }, price: Dec): Dec {
  if (cmpDec(bounds.lower, bounds.upper) > 0) {
    throw new RangeError(
      `arm bounds out of order: ${bounds.lower} > ${bounds.upper}`,
    );
  }
  if (cmpDec(liquidity, "0") < 0) {
    throw new RangeError(`arm liquidity must be nonnegative, got ${liquidity}`);
  }
  const sqrtPrice = sqrtDec(price);
  const sqrtLower = sqrtDec(bounds.lower);
  const sqrtUpper = sqrtDec(bounds.upper);
  const clamped =
    cmpDec(sqrtPrice, sqrtLower) < 0
      ? sqrtLower
      : cmpDec(sqrtPrice, sqrtUpper) > 0
        ? sqrtUpper
        : sqrtPrice;
  const amountA = mulDec(
    liquidity,
    subDec(divDec("1", clamped), divDec("1", sqrtUpper)),
  );
  const amountB = mulDec(liquidity, subDec(clamped, sqrtLower));
  return addDec(mulDec(amountA, price), amountB);
}

/** Principal-only residual/withdrawn token pair valued at `P_h`. */
function tokenPairValue(pair: { a: Dec; b: Dec }, price: Dec): Dec {
  if (cmpDec(pair.a, "0") < 0 || cmpDec(pair.b, "0") < 0) {
    throw new RangeError(`token pair must be nonnegative, got ${pair.a}/${pair.b}`);
  }
  return addDec(mulDec(pair.a, price), pair.b);
}

/**
 * Net value of one arm at one cell, per §6.13: the arm's post-action
 * principal at `P_h` (no `V_LP` term for EXIT — the position is gone),
 * plus the residual (REBALANCE) or withdrawn (REDUCE/EXIT) principal
 * quote, plus `F_owed(P_h)` exactly once, plus the identical top-up `U`,
 * minus the all-in cost at the cell's level. The scenario incomes
 * `F_h`/`R_h` are added by the cell builder.
 *
 * @throws RangeError when the arm's action requires a principal quote it
 *   does not carry, or its bounds/liquidity/quote amounts are malformed.
 */
export function netValue(
  arm: Action,
  ctx: CellContext,
  e: ArmEconomics,
  carry: NetValueCarry,
): Dec {
  if (e.action !== arm) {
    throw new RangeError(`arm is a ${e.action} economics, asked for ${arm}`);
  }
  const cost = e.costsByLevel[ctx.costLevel].total;
  const total = addDec(carry.feesOwedAtPrice, carry.topUpValue);
  switch (e.action) {
    case "WAIT":
      return subDec(
        addDec(lpValueAt(e.liquidity, e.bounds, ctx.price), total),
        cost,
      );
    case "REBALANCE": {
      if (!e.residual) {
        throw new RangeError("REBALANCE arm carries no residual quote");
      }
      const principal = addDec(
        lpValueAt(e.liquidity, e.bounds, ctx.price),
        tokenPairValue(e.residual, ctx.price),
      );
      return subDec(addDec(principal, total), cost);
    }
    case "REDUCE": {
      if (!e.withdrawn) {
        throw new RangeError("REDUCE arm carries no withdrawn quote");
      }
      const principal = addDec(
        lpValueAt(e.liquidity, e.bounds, ctx.price),
        tokenPairValue(e.withdrawn, ctx.price),
      );
      return subDec(addDec(principal, total), cost);
    }
    case "EXIT": {
      if (!e.withdrawn) {
        throw new RangeError("EXIT arm carries no withdrawn quote");
      }
      return subDec(addDec(tokenPairValue(e.withdrawn, ctx.price), total), cost);
    }
  }
}
