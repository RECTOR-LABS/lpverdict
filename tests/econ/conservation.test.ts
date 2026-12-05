import { describe, expect, it } from "vitest";
import { feesOwedAtPrice } from "@/econ/fees";
import type { RangeQuoter } from "@/econ/rebalance";
import { netValue, type CellContext } from "@/econ/netvalues";
import {
  addDec,
  cmpDec,
  divDec,
  mulDec,
  priceToTickIndex,
  sqrtDec,
  subDec,
  type Dec,
} from "@/econ/units";
import type { Action, ArmEconomics } from "@/schema/receipt";

/**
 * §10.1 "Rebalance inventory conservation" (SPEC-BE §6.12 step 1, §6.13).
 *
 * The unit under test is netValue's bookkeeping discipline, so the fake
 * quoter is the Task-18-shaped one — proportional deployment of the
 * close-quote inventory with a 2% value residual, per-token inventory
 * cap, raw-unit truncation — but it deploys against the fixture's exact
 * bound prices instead of `tickIndexToPrice` output: 1.0001^t is
 * irrational, and bit-exact conservation requires the quoter to deploy
 * against exactly the bounds the arm carries. Perfect-square fixture
 * prices keep every intermediate value exact in the 18-digit Dec path
 * (√25 = 5, √100 = 10, √400 = 20), so no rounding enters anywhere.
 */

const P0: Dec = "100";
const LOWER: Dec = "25";
const UPPER: Dec = "400";
const KEEP_RESIDUAL: Dec = "0.02";

/**
 * The current position's close quote at P0 (decimals 0, so raw = human):
 * L = 1000 on [25, 400] at P = 100 is exactly 50 A + 5000 B
 * (x = L(1/10 − 1/20) = 50, y = L(10 − 5) = 5000). Declared directly —
 * routing it through the Q64.64 §6.2 path would only add rounding.
 */
const INVENTORY_A_RAW = BigInt(50);
const INVENTORY_B_RAW = BigInt(5000);

function fixtureQuoter(): RangeQuoter {
  const sqrtP0 = sqrtDec(P0);
  const sqrtLower = sqrtDec(LOWER);
  const sqrtUpper = sqrtDec(UPPER);
  const aPerL = subDec(divDec("1", sqrtP0), divDec("1", sqrtUpper));
  const bPerL = subDec(sqrtP0, sqrtLower);
  return (_lowerTick, _upperTick, inventoryARaw, inventoryBRaw) => {
    const inventoryA = inventoryARaw.toString();
    const inventoryB = inventoryBRaw.toString();
    const inventoryValueB = addDec(mulDec(inventoryA, P0), inventoryB);
    const deployable = mulDec(inventoryValueB, subDec("1", KEEP_RESIDUAL));
    const valuePerL = addDec(mulDec(aPerL, P0), bPerL);
    const targetA = divDec(
      divDec(mulDec(deployable, mulDec(aPerL, P0)), valuePerL),
      P0,
    );
    const targetB = divDec(mulDec(deployable, bPerL), valuePerL);
    const deployedTargetA = cmpDec(targetA, inventoryA) < 0 ? targetA : inventoryA;
    const deployedTargetB = cmpDec(targetB, inventoryB) < 0 ? targetB : inventoryB;
    let liquidity: Dec | null = null;
    if (cmpDec(aPerL, "0") > 0) liquidity = divDec(deployedTargetA, aPerL);
    if (cmpDec(bPerL, "0") > 0) {
      const fromB = divDec(deployedTargetB, bPerL);
      if (liquidity === null || cmpDec(fromB, liquidity) < 0) liquidity = fromB;
    }
    const liquidityDec = liquidity ?? "0";
    const deployedARaw = BigInt(divDec(mulDec(aPerL, liquidityDec), "1", 0));
    const deployedBRaw = BigInt(divDec(mulDec(bPerL, liquidityDec), "1", 0));
    const clippedA = deployedARaw > inventoryARaw ? inventoryARaw : deployedARaw;
    const clippedB = deployedBRaw > inventoryBRaw ? inventoryBRaw : deployedBRaw;
    return {
      liquidity: BigInt(divDec(liquidityDec, "1", 0)),
      deployedARaw: clippedA,
      deployedBRaw: clippedB,
      residualARaw: inventoryARaw - clippedA,
      residualBRaw: inventoryBRaw - clippedB,
      rentLamports: BigInt(0),
    };
  };
}

function zeroCosts(): ArmEconomics["costsByLevel"] {
  const level = { total: "0", allowanceRange: null, downtime: "0" };
  return { low: { ...level }, base: { ...level }, high: { ...level } };
}

function makeArm(action: Action, overrides: Partial<ArmEconomics> = {}): ArmEconomics {
  return {
    action,
    bounds: { lower: LOWER, upper: UPPER },
    liquidity: "1000",
    activeShareAfter: "0.02",
    tir: { min: "0.5", mid: "0.75", max: "1" },
    costsByLevel: zeroCosts(),
    reasons: [],
    warnings: [],
    ...overrides,
  };
}

const CTX_AT_P0: CellContext = {
  price: P0,
  volumeQ: "0.50",
  tirLevel: "mid",
  coverage: "1",
  costLevel: "base",
  anomalyLevel: "observed",
};

const ZERO_CARRY = { feesOwedAtPrice: "0", topUpValue: "0" };

describe("rebalance inventory conservation (SPEC-BE §6.13/§10.1)", () => {
  it("rebalance vs wait conserved at P0", () => {
    const quote = fixtureQuoter()(
      priceToTickIndex(LOWER),
      priceToTickIndex(UPPER),
      INVENTORY_A_RAW,
      INVENTORY_B_RAW,
    );
    // The 2%-residual fake: deploys 98% of 10000 = 9800, keeps 200 as tokens.
    expect(quote).toEqual({
      liquidity: BigInt(980),
      deployedARaw: BigInt(49),
      deployedBRaw: BigInt(4900),
      residualARaw: BigInt(1),
      residualBRaw: BigInt(100),
      rentLamports: BigInt(0),
    });

    const wait = makeArm("WAIT", { liquidity: "1000" });
    const rebalance = makeArm("REBALANCE", {
      liquidity: quote.liquidity.toString(),
      residual: {
        a: quote.residualARaw.toString(),
        b: quote.residualBRaw.toString(),
      },
    });
    // A 25% reduce: L 1000 → 750 withdraws exactly 12.5 A + 1250 B.
    const reduce = makeArm("REDUCE", {
      liquidity: "750",
      withdrawn: { a: "12.5", b: "1250" },
    });
    const exit = makeArm("EXIT", { withdrawn: { a: "50", b: "5000" } });

    // Conservation at P0 with zero fees, rewards and costs: no value is
    // created by changing action labels.
    const nvWait = netValue("WAIT", CTX_AT_P0, wait, ZERO_CARRY);
    expect(nvWait).toBe("10000");
    const nvRebalance = netValue("REBALANCE", CTX_AT_P0, rebalance, ZERO_CARRY);
    expect(subDec(nvRebalance, nvWait)).toBe("0");
    expect(netValue("REDUCE", CTX_AT_P0, reduce, ZERO_CARRY)).toBe(nvWait);
    expect(netValue("EXIT", CTX_AT_P0, exit, ZERO_CARRY)).toBe(nvWait);

    // F_owed appears exactly once: flipping feesOwed from 0 to a pair
    // worth exactly 1000 at P0 = 100 (5 × 100 + 500) shifts every arm's
    // net value by exactly +1000 and leaves every delta unchanged.
    const owedCarry = {
      feesOwedAtPrice: feesOwedAtPrice("5", "500", P0),
      topUpValue: "0",
    };
    expect(owedCarry.feesOwedAtPrice).toBe("1000");
    const owedNvWait = netValue("WAIT", CTX_AT_P0, wait, owedCarry);
    const owedNvRebalance = netValue("REBALANCE", CTX_AT_P0, rebalance, owedCarry);
    expect(owedNvWait).toBe(addDec(nvWait, "1000"));
    expect(owedNvRebalance).toBe(addDec(nvRebalance, "1000"));
    expect(subDec(owedNvRebalance, owedNvWait)).toBe("0");

    // Top-up cancellation: U = 5 × 100 + 500 = 1000 enters every arm
    // identically, so every net value shifts by the same amount and
    // every delta is unchanged bit-for-bit.
    const topUpCarry = {
      feesOwedAtPrice: "0",
      topUpValue: addDec(mulDec("5", P0), "500"),
    };
    expect(topUpCarry.topUpValue).toBe("1000");
    const arms = [
      ["WAIT", wait],
      ["REBALANCE", rebalance],
      ["REDUCE", reduce],
      ["EXIT", exit],
    ] as const;
    const deltasWithout = arms.map(([action, arm]) =>
      subDec(netValue(action, CTX_AT_P0, arm, ZERO_CARRY), nvWait),
    );
    const nvTopUpWait = netValue("WAIT", CTX_AT_P0, wait, topUpCarry);
    const deltasWithTopUp = arms.map(([action, arm]) =>
      subDec(netValue(action, CTX_AT_P0, arm, topUpCarry), nvTopUpWait),
    );
    for (const [action, arm] of arms) {
      expect(netValue(action, CTX_AT_P0, arm, topUpCarry)).toBe(
        addDec(netValue(action, CTX_AT_P0, arm, ZERO_CARRY), "1000"),
      );
    }
    expect(deltasWithTopUp).toEqual(deltasWithout);
    // No top-up can flip the relative advantage: all deltas are zero
    // here (WAIT's own "delta" vs itself included).
    expect(deltasWithout).toEqual(["0", "0", "0", "0"]);
  });
});
