import { describe, expect, it } from "vitest";
import { actionCosts, type CostInputs } from "@/econ/costs";
import type { Dec } from "@/econ/units";

/**
 * §10.1 "Cost overlap and zero allowances" fixture: REBALANCE on a
 * 100,000 B principal with a 20bps measured adverse move, a 50µB/s fee
 * projection and a ~0.4s slot. Network fee 5000 lamports at SOL 200/B.
 */
function rebalanceInputs(rStale: Dec | null): CostInputs {
  return {
    action: "REBALANCE",
    networkFeeLamports: BigInt(5000),
    solPriceUsd: "200",
    bPriceUsd: "1",
    priorityFeeP50B: "0.001",
    priorityFeeP95B: "0.004",
    rentNonrefundableB: "0.02",
    principalAffectedB: "100000",
    rStale,
    projectedFeeRatePerSecondB: "0.00005",
    measuredSlotSeconds: "0.4",
  };
}

describe("REBALANCE execution allowance (SPEC-BE §6.11)", () => {
  it("books the 50bps slippage floor over a smaller measured move: E = 500, range [0, 1000]", () => {
    const costs = actionCosts(rebalanceInputs("0.002"), "base");
    expect(costs.executionAllowanceB).toBe("500");
    expect(costs.allowanceRange).toEqual(["0", "1000"]);
  });

  it("books the measured move when it exceeds the floor — max() avoids double-counting", () => {
    const costs = actionCosts(rebalanceInputs("0.02"), "base");
    expect(costs.executionAllowanceB).toBe("2000");
    expect(costs.allowanceRange).toEqual(["0", "4000"]);
  });

  it("falls back to the floor alone when no adverse return was measured", () => {
    const costs = actionCosts(rebalanceInputs(null), "base");
    expect(costs.executionAllowanceB).toBe("500");
    expect(costs.allowanceRange).toEqual(["0", "1000"]);
  });

  it("books allowance 0 at low while still showing the 0–2E range", () => {
    const costs = actionCosts(rebalanceInputs("0.02"), "low");
    expect(costs.executionAllowanceB).toBe("0");
    expect(costs.allowanceRange).toEqual(["0", "4000"]);
  });

  it("books 2E at high", () => {
    const costs = actionCosts(rebalanceInputs("0.02"), "high");
    expect(costs.executionAllowanceB).toBe("4000");
    expect(costs.allowanceRange).toEqual(["0", "4000"]);
  });
});

describe("REBALANCE downtime (§6.11 D_a)", () => {
  it("charges one slot at base: 0.00005 B/s × 0.4s × 1 = 0.00002", () => {
    const costs = actionCosts(rebalanceInputs("0.002"), "base");
    expect(costs.downtimeB).toBe("0.00002");
    expect(costs.slotGapSlots).toBe(1);
  });

  it("charges two slots at high: 0.00005 B/s × 0.4s × 2 = 0.00004", () => {
    const costs = actionCosts(rebalanceInputs("0.002"), "high");
    expect(costs.downtimeB).toBe("0.00004");
    expect(costs.slotGapSlots).toBe(2);
  });
});

describe("priority-fee scenarios are levels, not quotes (§6.11 Pr_a)", () => {
  it("uses the p50 sample at low and base", () => {
    expect(actionCosts(rebalanceInputs("0.002"), "low").priorityB).toBe("0.001");
    expect(actionCosts(rebalanceInputs("0.002"), "base").priorityB).toBe("0.001");
  });

  it("uses the p95 sample at high", () => {
    expect(actionCosts(rebalanceInputs("0.002"), "high").priorityB).toBe("0.004");
  });
});

describe("REDUCE and EXIT have zero allowances and no downtime at every level", () => {
  for (const action of ["REDUCE", "EXIT"] as const) {
    for (const level of ["low", "base", "high"] as const) {
      it(`${action} at ${level}: allowance 0, range null, downtime 0`, () => {
        const costs = actionCosts({ ...rebalanceInputs("0.02"), action }, level);
        expect(costs.executionAllowanceB).toBe("0");
        expect(costs.allowanceRange).toBeNull();
        expect(costs.downtimeB).toBe("0");
      });
    }
  }

  it("still books the executing one-off costs: 0.001 network + 0.001 p50 + 0.02 rent", () => {
    const costs = actionCosts({ ...rebalanceInputs("0.02"), action: "REDUCE" }, "base");
    expect(costs.networkB).toBe("0.001");
    expect(costs.totalB).toBe("0.022");
  });
});

describe("WAIT costs nothing (§6.11 C_wait = 0)", () => {
  it("totals all zero components with no allowance range", () => {
    const costs = actionCosts({ ...rebalanceInputs("0.02"), action: "WAIT" }, "base");
    expect(costs.networkB).toBe("0");
    expect(costs.priorityB).toBe("0");
    expect(costs.rentNonrefundableB).toBe("0");
    expect(costs.executionAllowanceB).toBe("0");
    expect(costs.downtimeB).toBe("0");
    expect(costs.totalB).toBe("0");
    expect(costs.allowanceRange).toBeNull();
  });
});

describe("all-in total C_a = N_a + Pr_a + R + E_a + D_a", () => {
  it("sums base: 0.001 + 0.001 + 0.02 + 500 + 0.00002", () => {
    expect(actionCosts(rebalanceInputs("0.002"), "base").totalB).toBe("500.02202");
  });

  it("sums high: 0.001 + 0.004 + 0.02 + 4000 + 0.00004", () => {
    expect(actionCosts(rebalanceInputs("0.002"), "high").totalB).toBe("1000.02504");
  });
});
