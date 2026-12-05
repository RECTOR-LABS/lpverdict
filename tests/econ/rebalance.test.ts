import { describe, expect, it } from "vitest";
import { postActionShare } from "@/econ/share";
import {
  searchRebalance,
  type RangeQuoter,
  type RebalanceSearchResult,
} from "@/econ/rebalance";
import { loadPolicy, policyNumberAsDec } from "@/econ/policy";
import {
  addDec,
  cmpDec,
  divDec,
  mulDec,
  priceToTickIndex,
  sqrtDec,
  subDec,
  tickIndexToPrice,
  type Dec,
} from "@/econ/units";

/**
 * §10.1 fake quoter: deploys 98% of the close-quote inventory value
 * proportionally to the candidate range's token composition at P0, capped
 * per token (the quoter never mints a token the inventory lacks), and keeps
 * the remaining 2% as tokens at price. The liquidity it reports is what the
 * capped deployment supports in the range. It values raw amounts directly
 * at P0, which is only consistent at decimals 0 — the decimals-0 fixtures
 * below keep raws human-scale.
 */
const KEEP_RESIDUAL = "0.02";

/** Round a nonnegative Dec to whole raw units, half-up. */
function roundToRaw(value: Dec): bigint {
  return BigInt(divDec(value, "1", 0));
}

function proportionalQuoter(P0: Dec): RangeQuoter {
  return (lowerTick, upperTick, inventoryARaw, inventoryBRaw) => {
    const priceLower = tickIndexToPrice(lowerTick);
    const priceUpper = tickIndexToPrice(upperTick);
    const sqrtLower = sqrtDec(priceLower);
    const sqrtUpper = sqrtDec(priceUpper);
    const sqrtP0 = sqrtDec(P0);
    let aPerL: Dec;
    let bPerL: Dec;
    if (cmpDec(P0, priceLower) <= 0) {
      // Range entirely above the price: the position holds only token A.
      aPerL = subDec(divDec("1", sqrtLower), divDec("1", sqrtUpper));
      bPerL = "0";
    } else if (cmpDec(P0, priceUpper) >= 0) {
      // Range entirely below the price: the position holds only token B.
      aPerL = "0";
      bPerL = subDec(sqrtUpper, sqrtLower);
    } else {
      aPerL = subDec(divDec("1", sqrtP0), divDec("1", sqrtUpper));
      bPerL = subDec(sqrtP0, sqrtLower);
    }
    const inventoryValueB = addDec(
      mulDec(inventoryARaw.toString(), P0),
      inventoryBRaw.toString(),
    );
    const deployable = mulDec(inventoryValueB, subDec("1", KEEP_RESIDUAL));
    const aValuePerL = mulDec(aPerL, P0);
    const valuePerL = addDec(aValuePerL, bPerL);
    const targetA = divDec(divDec(mulDec(deployable, aValuePerL), valuePerL), P0);
    const targetB = divDec(mulDec(deployable, bPerL), valuePerL);
    const inventoryADec = inventoryARaw.toString();
    const inventoryBDec = inventoryBRaw.toString();
    const deployedTargetA = cmpDec(targetA, inventoryADec) < 0 ? targetA : inventoryADec;
    const deployedTargetB = cmpDec(targetB, inventoryBDec) < 0 ? targetB : inventoryBDec;
    let liquidity: Dec | null = null;
    if (cmpDec(aPerL, "0") > 0) liquidity = divDec(deployedTargetA, aPerL);
    if (cmpDec(bPerL, "0") > 0) {
      const fromB = divDec(deployedTargetB, bPerL);
      if (liquidity === null || cmpDec(fromB, liquidity) < 0) liquidity = fromB;
    }
    const liquidityDec = liquidity ?? "0";
    const deployedARaw = roundToRaw(mulDec(aPerL, liquidityDec));
    const deployedBRaw = roundToRaw(mulDec(bPerL, liquidityDec));
    const clippedA = deployedARaw > inventoryARaw ? inventoryARaw : deployedARaw;
    const clippedB = deployedBRaw > inventoryBRaw ? inventoryBRaw : deployedBRaw;
    return {
      liquidity: roundToRaw(liquidityDec),
      deployedARaw: clippedA,
      deployedBRaw: clippedB,
      residualARaw: inventoryARaw - clippedA,
      residualBRaw: inventoryBRaw - clippedB,
      rentLamports: BigInt(0),
    };
  };
}

/** §6.12 candidate grid, written straight from the spec: center
 * `P0 × (1 + 0.005j)`, width preserved, floor/ceil to the spacing. */
function candidateBounds(
  j: number,
  P0: Dec,
  currentLowerTick: number,
  currentUpperTick: number,
  tickSpacing: number,
): { lowerTick: number; upperTick: number } {
  const step = mulDec("0.005", String(j));
  const centerTick = priceToTickIndex(mulDec(P0, addDec("1", step)));
  const halfWidth = (currentUpperTick - currentLowerTick) / 2;
  return {
    lowerTick: Math.floor((centerTick - halfWidth) / tickSpacing) * tickSpacing,
    upperTick: Math.ceil((centerTick + halfWidth) / tickSpacing) * tickSpacing,
  };
}

function feasible(
  result: RebalanceSearchResult,
): Extract<RebalanceSearchResult, { feasible: true }> {
  if (!result.feasible) {
    throw new Error(`expected a feasible result, got ${JSON.stringify(result)}`);
  }
  return result;
}

function infeasible(
  result: RebalanceSearchResult,
): Extract<RebalanceSearchResult, { feasible: false }> {
  if (result.feasible) throw new Error("expected an infeasible result");
  return result;
}

describe("inventory-constrained rebalance search (SPEC-BE §6.12/§10.1)", () => {
  const P0 = "1";
  const currentLowerTick = -244;
  const currentUpperTick = 244;
  const tickSpacing = 1;
  const currentLiquidityL = BigInt(10) ** BigInt(12);
  const otherL = BigInt(9) * BigInt(10) ** BigInt(12);
  const principalValueB = "20000000000";
  const base = {
    P0,
    currentLowerTick,
    currentUpperTick,
    tickSpacing,
    // Fixtures keep raw amounts human-scale, so valuation decimals are 0.
    decimalsA: 0,
    decimalsB: 0,
    currentLiquidityL,
    otherL,
    principalValueB,
  };

  it("finds the at-price candidate for a matched in-range inventory", () => {
    const result = feasible(
      searchRebalance({
        ...base,
        inventoryARaw: BigInt(10) ** BigInt(10),
        inventoryBRaw: BigInt(10) ** BigInt(10),
        quote: proportionalQuoter(P0),
      }),
    );
    expect(result.j).toBe(0);
    const bounds = candidateBounds(0, P0, currentLowerTick, currentUpperTick, tickSpacing);
    expect(result.lowerTick).toBe(bounds.lowerTick);
    expect(result.upperTick).toBe(bounds.upperTick);

    // Feasibility: 0 < L' ≤ 1.05L and residualValue ≤ 50% of principal,
    // both against the ratified policy thresholds.
    expect(result.quote.liquidity > BigInt(0)).toBe(true);
    const policy = loadPolicy();
    const liquidityCap = mulDec(
      addDec("1", policyNumberAsDec(policy.liquidityGrowthEpsilon)),
      currentLiquidityL.toString(),
    );
    expect(cmpDec(result.quote.liquidity.toString(), liquidityCap) <= 0).toBe(true);
    const residualValueB = addDec(
      mulDec(P0, result.quote.residualARaw.toString()),
      result.quote.residualBRaw.toString(),
    );
    expect(
      cmpDec(residualValueB, mulDec(policyNumberAsDec(policy.residualCapOfPrincipal), principalValueB)) <= 0,
    ).toBe(true);

    // The fake keeps exactly 2% of each side as tokens at price, so the
    // deployment is exact at the matched candidate.
    expect(result.quote.deployedARaw).toBe(BigInt(9800000000));
    expect(result.quote.deployedBRaw).toBe(BigInt(9800000000));
    expect(result.quote.residualARaw).toBe(BigInt(200000000));
    expect(result.quote.residualBRaw).toBe(BigInt(200000000));
    expect(result.deployedValueB).toBe("19600000000");

    // shareAfter rebuilds numerator AND denominator around L' — the
    // pre-action share L/(L_other+L) = 0.1 must not be echoed.
    const expectedShare = divDec(
      result.quote.liquidity.toString(),
      (otherL + result.quote.liquidity).toString(),
      6,
    );
    expect(result.shareAfter).toBe(expectedShare);
    expect(result.shareAfter).not.toBe(postActionShare(currentLiquidityL, otherL, true));
  });

  it("a larger close-quote inventory only widens feasibility, never moving P0 or the grid", () => {
    const quote = proportionalQuoter(P0);
    const smaller = feasible(
      searchRebalance({ ...base, inventoryARaw: BigInt(10) ** BigInt(10), inventoryBRaw: BigInt(10) ** BigInt(10), quote }),
    );
    const larger = feasible(
      searchRebalance({
        ...base,
        inventoryARaw: BigInt(2) * BigInt(10) ** BigInt(10),
        inventoryBRaw: BigInt(10) ** BigInt(10),
        quote,
      }),
    );
    // The matched inventory still selects the at-price candidate…
    expect(smaller.j).toBe(0);
    // …and whatever the extra token A unlocks, the selected bounds remain
    // the pure P0/width/spacing grid — never inventory-derived.
    const largerBounds = candidateBounds(
      larger.j,
      P0,
      currentLowerTick,
      currentUpperTick,
      tickSpacing,
    );
    expect(larger.lowerTick).toBe(largerBounds.lowerTick);
    expect(larger.upperTick).toBe(largerBounds.upperTick);
    // Widening only: more principal deployable, more post-action share.
    expect(larger.quote.liquidity > smaller.quote.liquidity).toBe(true);
    expect(cmpDec(larger.deployedValueB, smaller.deployedValueB) > 0).toBe(true);
    expect(cmpDec(larger.shareAfter, smaller.shareAfter) > 0).toBe(true);
  });

  it("breaks deployed-value ties by smallest |j| then lower tick", () => {
    const minusOne = candidateBounds(-1, P0, currentLowerTick, currentUpperTick, tickSpacing);
    const plusOne = candidateBounds(1, P0, currentLowerTick, currentUpperTick, tickSpacing);
    const atPrice = candidateBounds(0, P0, currentLowerTick, currentUpperTick, tickSpacing);
    const key = (bounds: { lowerTick: number; upperTick: number }): string =>
      `${bounds.lowerTick}:${bounds.upperTick}`;
    const tied = new Set([key(minusOne), key(plusOne)]);
    const atPriceKey = key(atPrice);
    const quote: RangeQuoter = (lowerTick, upperTick) => {
      const k = `${lowerTick}:${upperTick}`;
      const deployedBRaw = tied.has(k) ? BigInt(1000) : k === atPriceKey ? BigInt(500) : BigInt(100);
      return {
        liquidity: BigInt(100),
        deployedARaw: BigInt(0),
        deployedBRaw,
        residualARaw: BigInt(0),
        residualBRaw: BigInt(0),
        rentLamports: BigInt(0),
      };
    };
    const result = feasible(
      searchRebalance({ ...base, inventoryARaw: BigInt(10), inventoryBRaw: BigInt(10), quote }),
    );
    // j = −1 and j = +1 deploy equal value: smaller |j| ties, then the lower
    // tick picks j = −1 over j = +1.
    expect(result.j).toBe(-1);
    expect(result.lowerTick).toBe(minusOne.lowerTick);
    expect(result.upperTick).toBe(minusOne.upperTick);
    expect(result.deployedValueB).toBe("1000");
  });

  it("reports REBALANCE_INFEASIBLE_RESIDUAL for an out-of-range all-A inventory", () => {
    const result = infeasible(
      searchRebalance({
        ...base,
        inventoryARaw: BigInt(2) * BigInt(10) ** BigInt(10),
        inventoryBRaw: BigInt(0),
        quote: proportionalQuoter(P0),
      }),
    );
    // Every candidate range straddles P0 and therefore needs token B the
    // inventory lacks: nothing deploys, the whole close quote stays residual
    // (its full principal value), and no candidate is feasible.
    expect(result.reason).toBe("REBALANCE_INFEASIBLE_RESIDUAL");
    expect(result.bestAttempt.j).toBe(-4);
    expect(result.bestAttempt.residualValueB).toBe("20000000000");
    expect(result.bestAttempt.reason).toBe("zero post-quote liquidity");
  });

  it("caps residual at its true human weight for SOL(9)/USDC(6) decimals", () => {
    // 10 SOL + 1000 USDC at P0 = 150: principal V_LP(P0) = 2500 USDC. A
    // constant quoter strands A-side value on every candidate, so every j
    // ties and j = 0 wins; the residual cap must judge the stranded SOL at
    // its human value (rawA × P0 / 10^9), not its 10^9-weighted raw sum.
    const solUsdc = { ...base, P0: "150", decimalsA: 9, decimalsB: 6, principalValueB: "2500" };
    const inventoryARaw = BigInt(10) * BigInt(10) ** BigInt(9);
    const inventoryBRaw = BigInt(1000) * BigInt(10) ** BigInt(6);
    const strandingQuoter =
      (residualARaw: bigint): RangeQuoter =>
      () => ({
        liquidity: BigInt(10) ** BigInt(12),
        deployedARaw: inventoryARaw - residualARaw,
        deployedBRaw: inventoryBRaw,
        residualARaw,
        residualBRaw: BigInt(0),
        rentLamports: BigInt(0),
      });

    // 3 stranded SOL = 450 USDC = 18% of principal: feasible, deployed
    // value 7 × 150 + 1000 = 2050.
    const feasibleRun = feasible(
      searchRebalance({
        ...solUsdc,
        inventoryARaw,
        inventoryBRaw,
        quote: strandingQuoter(BigInt(3) * BigInt(10) ** BigInt(9)),
      }),
    );
    expect(feasibleRun.j).toBe(0);
    expect(feasibleRun.quote.residualARaw).toBe(BigInt(3) * BigInt(10) ** BigInt(9));
    expect(feasibleRun.deployedValueB).toBe("2050");

    // 9 stranded SOL = 1350 USDC = 54% of principal: over the cap, with
    // bestAttempt reporting the residual at its human value.
    const infeasibleRun = infeasible(
      searchRebalance({
        ...solUsdc,
        inventoryARaw,
        inventoryBRaw,
        quote: strandingQuoter(BigInt(9) * BigInt(10) ** BigInt(9)),
      }),
    );
    expect(infeasibleRun.reason).toBe("REBALANCE_INFEASIBLE_RESIDUAL");
    expect(infeasibleRun.bestAttempt.residualValueB).toBe("1350");
    expect(infeasibleRun.bestAttempt.reason).toBe("residual above the principal cap");
  });
});
