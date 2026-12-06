/**
 * Inventory-constrained REBALANCE range search (SPEC-BE §6.12, §10.1). The
 * close-quote inventory is principal-only — `I_A`/`I_B` are the SDK close
 * quote's outputs, the only capital the search may deploy — and the search
 * never re-derives P0, the candidate bounds or any caller-supplied verdict
 * input from it. Candidate ranges sit on the center grid
 * `P0 × (1 + 0.005j)`, `j` from the ratified policy, with the current
 * range's width preserved (tick half-width) and the boundary ticks
 * floored/ceiled to the pool's tick spacing. A candidate is feasible when
 * `0 < L' ≤ (1 + liquidityGrowthEpsilon) × L` and its residual value is at
 * most `residualCapOfPrincipal × principalValueB`; among feasible
 * candidates the search maximizes deployed value, ties broken by smallest
 * `|j|` then lower tick. `shareAfter` applies the §6.5 denominator rule via
 * `postActionShare` with the caller-supplied `L_other`.
 *
 * `RangeQuoter` is the adapter seam between this search and a live CLMM
 * SDK: unit tests inject a deterministic proportional fake; the production
 * quoter is `orcaRangeQuoter` in `src/providers/orca-quotes.ts` (Task 37)
 * and must satisfy this exact interface.
 *
 * Denomination: `deployedValueB` and `residualValueB` are human B values —
 * `rawA × P0 / 10^decimalsA + rawB / 10^decimalsB` — and `principalValueB`
 * is exactly Task 8's `V_LP(P0)`, so the §6.12 residual cap compares like
 * with like and flags stranded value in either token at its true weight. A
 * raw×P0 sum would instead distort the cap by 10^(decimalsA − decimalsB)
 * whenever the residual's token mix differs from the principal's — for
 * SOL(9)/USDC(6), by 1000×.
 */

import { loadPolicy, policyNumberAsDec } from "@/econ/policy";
import { postActionShare } from "@/econ/share";
import {
  addDec,
  adjustDecimals,
  cmpDec,
  mulDec,
  priceToTickIndex,
  tickIndexToPrice,
  type Dec,
} from "@/econ/units";

/** `10^k` as a canonical `Dec` (negative k shifts under the decimal point). */
function pow10Dec(k: number): Dec {
  if (!Number.isInteger(k)) throw new RangeError(`exponent must be an integer, got ${k}`);
  return k >= 0 ? `1${"0".repeat(k)}` : `0.${"0".repeat(-k - 1)}1`;
}

/** A tick's raw-ratio price (`1.0001^tick`) converted to human B per A. */
function humanTickPrice(tick: number, decimalsA: number, decimalsB: number): Dec {
  return mulDec(tickIndexToPrice(tick), pow10Dec(decimalsA - decimalsB));
}

/** A rebalance candidate quote: the deployed position plus what stayed home. */
export interface RangeQuote {
  /** Liquidity of the candidate position. */
  liquidity: bigint;
  /** Raw token A deployed into the range. */
  deployedARaw: bigint;
  /** Raw token B deployed into the range. */
  deployedBRaw: bigint;
  /** Raw token A left undeployed. */
  residualARaw: bigint;
  /** Raw token B left undeployed. */
  residualBRaw: bigint;
  /** Account rent for the candidate position's accounts, lamports. */
  rentLamports: bigint;
}

/**
 * Adapter seam: quote a position on `[lowerTick, upperTick]` funded by
 * exactly the close-quote inventory. Implemented by `orcaRangeQuoter`
 * (Task 37) in production; tests inject deterministic fakes.
 */
export type RangeQuoter = (
  lowerTick: number,
  upperTick: number,
  inventoryARaw: bigint,
  inventoryBRaw: bigint,
) => RangeQuote;

export interface RebalanceSearchInput {
  /** Close-quote token A inventory (`closeQuoteA`, raw base units). */
  inventoryARaw: bigint;
  /** Close-quote token B inventory (`closeQuoteB`, raw base units). */
  inventoryBRaw: bigint;
  /** Current position liquidity `L` — anchors the liquidity growth cap. */
  currentLiquidityL: bigint;
  /** Everyone else's active liquidity `L_other` (§6.5). */
  otherL: bigint;
  /** Current pool price, human units of B per A. */
  P0: Dec;
  /** Current position's lower tick — its width is preserved. */
  currentLowerTick: number;
  /** Current position's upper tick. */
  currentUpperTick: number;
  /** Pool tick spacing the candidate bounds snap to. */
  tickSpacing: number;
  /** Token A's fractional digits, for the P0 valuation of raw amounts. */
  decimalsA: number;
  /** Token B's fractional digits, for the P0 valuation of raw amounts. */
  decimalsB: number;
  /** Current principal value `V_LP(P0)` in human B units (§6.12). */
  principalValueB: Dec;
  /** The quoter seam (fake in tests, `orcaRangeQuoter` in production). */
  quote: RangeQuoter;
}

/** One grid candidate the search selected or measured. */
export interface RebalanceCandidate {
  /** Grid offset actually selected. */
  j: number;
  /** Candidate range, spacing-snapped. */
  lowerTick: number;
  /** Candidate range, spacing-snapped. */
  upperTick: number;
  /** The quoter's answer for this range. */
  quote: RangeQuote;
  /** Deployed value `deployedA × P0 + deployedB`, in the raw×P0 space. */
  deployedValueB: Dec;
  /** Post-action active share (§6.5) of the candidate at P0. */
  shareAfter: Dec;
}

/** Why the closest candidate failed; the smallest residual seen on the grid. */
export interface RebalanceBestAttempt {
  j: number;
  residualValueB: Dec;
  reason: string;
}

export type RebalanceSearchResult =
  | ({ feasible: true } & RebalanceCandidate)
  | {
      feasible: false;
      reason: "REBALANCE_INFEASIBLE_RESIDUAL";
      bestAttempt: RebalanceBestAttempt;
    };

/** True when `a` beats `b`: more deployed value, then smaller `|j|`, then
 * lower tick (§6.12 tie order). */
function improvesCandidate(a: RebalanceCandidate, b: RebalanceCandidate): boolean {
  const byValue = cmpDec(a.deployedValueB, b.deployedValueB);
  if (byValue !== 0) return byValue > 0;
  const absA = Math.abs(a.j);
  const absB = Math.abs(b.j);
  if (absA !== absB) return absA < absB;
  return a.lowerTick < b.lowerTick;
}

/**
 * Search the center grid for the feasible candidate that deploys the most
 * principal value. Pure over its inputs: the grid is a function of P0, the
 * preserved width and the spacing alone — the inventory only decides which
 * candidates the quoter can fund.
 *
 * @throws RangeError on a malformed input or a quoter that reports a
 *   negative amount.
 */
export function searchRebalance(input: RebalanceSearchInput): RebalanceSearchResult {
  if (cmpDec(input.P0, "0") <= 0) {
    throw new RangeError("P0 must be positive");
  }
  if (!Number.isInteger(input.tickSpacing) || input.tickSpacing < 1) {
    throw new RangeError(`tickSpacing must be a positive integer, got ${input.tickSpacing}`);
  }
  if (
    !Number.isInteger(input.currentLowerTick) ||
    !Number.isInteger(input.currentUpperTick) ||
    input.currentLowerTick >= input.currentUpperTick
  ) {
    throw new RangeError("current ticks must be integers with lower below upper");
  }
  if (input.currentLiquidityL <= BigInt(0)) {
    throw new RangeError("currentLiquidityL must be positive");
  }
  if (input.otherL < BigInt(0)) {
    throw new RangeError("otherL must be nonnegative");
  }
  if (input.inventoryARaw < BigInt(0) || input.inventoryBRaw < BigInt(0)) {
    throw new RangeError("inventory amounts must be nonnegative");
  }
  if (
    !Number.isInteger(input.decimalsA) ||
    input.decimalsA < 0 ||
    !Number.isInteger(input.decimalsB) ||
    input.decimalsB < 0
  ) {
    throw new RangeError("decimals must be nonnegative integers");
  }
  if (cmpDec(input.principalValueB, "0") < 0) {
    throw new RangeError("principalValueB must be nonnegative");
  }
  // Human B value of raw amounts: A priced at P0, B taken as-is (§6.12).
  const valueB = (rawA: bigint, rawB: bigint): Dec =>
    addDec(
      mulDec(input.P0, adjustDecimals(rawA, input.decimalsA)),
      adjustDecimals(rawB, input.decimalsB),
    );

  const policy = loadPolicy();
  const gridStep = policyNumberAsDec(policy.centerGridStep);
  const residualCap = policyNumberAsDec(policy.residualCapOfPrincipal);
  const liquidityCapL = mulDec(
    addDec("1", policyNumberAsDec(policy.liquidityGrowthEpsilon)),
    input.currentLiquidityL.toString(),
  );
  const residualCapValue = mulDec(residualCap, input.principalValueB);
  const halfWidth = (input.currentUpperTick - input.currentLowerTick) / 2;
  const priceAtP0 = input.P0;
  // Tick indexes live in the raw price-ratio space (`1.0001^tick`), while
  // `P0` is the human B-per-A price the whole pipeline economics use; the
  // two coincide only when the token decimals are equal. Convert once so
  // the center grid lands on the same ticks every decimals pair produces.
  const p0InTickSpace = mulDec(input.P0, pow10Dec(input.decimalsB - input.decimalsA));

  let best: RebalanceCandidate | null = null;
  let bestAttempt: RebalanceBestAttempt | null = null;

  for (const j of policy.centerGridJ) {
    const centerPrice = mulDec(p0InTickSpace, addDec("1", mulDec(gridStep, String(j))));
    const centerTick = priceToTickIndex(centerPrice);
    const lowerTick = Math.floor((centerTick - halfWidth) / input.tickSpacing) * input.tickSpacing;
    const upperTick = Math.ceil((centerTick + halfWidth) / input.tickSpacing) * input.tickSpacing;
    const quote = input.quote(lowerTick, upperTick, input.inventoryARaw, input.inventoryBRaw);
    if (
      quote.liquidity < BigInt(0) ||
      quote.deployedARaw < BigInt(0) ||
      quote.deployedBRaw < BigInt(0) ||
      quote.residualARaw < BigInt(0) ||
      quote.residualBRaw < BigInt(0) ||
      quote.rentLamports < BigInt(0)
    ) {
      throw new RangeError("quoter returned a negative amount");
    }
    const residualValueB = valueB(quote.residualARaw, quote.residualBRaw);
    const deployedValueB = valueB(quote.deployedARaw, quote.deployedBRaw);

    const withinLiquidityCap =
      quote.liquidity > BigInt(0) && cmpDec(quote.liquidity.toString(), liquidityCapL) <= 0;
    const withinResidualCap = cmpDec(residualValueB, residualCapValue) <= 0;
    if (bestAttempt === null || cmpDec(residualValueB, bestAttempt.residualValueB) < 0) {
      bestAttempt = {
        j,
        residualValueB,
        reason:
          quote.liquidity === BigInt(0)
            ? "zero post-quote liquidity"
            : !withinLiquidityCap
              ? "liquidity growth cap exceeded"
              : "residual above the principal cap",
      };
    }
    if (!withinLiquidityCap || !withinResidualCap) continue;

    const inRange =
      cmpDec(priceAtP0, humanTickPrice(lowerTick, input.decimalsA, input.decimalsB)) >= 0 &&
      cmpDec(priceAtP0, humanTickPrice(upperTick, input.decimalsA, input.decimalsB)) <= 0;
    const candidate: RebalanceCandidate = {
      j,
      lowerTick,
      upperTick,
      quote,
      deployedValueB,
      shareAfter: postActionShare(quote.liquidity, input.otherL, inRange),
    };
    if (best === null || improvesCandidate(candidate, best)) best = candidate;
  }

  if (best !== null) return { feasible: true, ...best };
  if (bestAttempt === null) {
    // Unreachable: the ratified grid always carries at least one offset.
    throw new Error("center grid is empty");
  }
  return { feasible: false, reason: "REBALANCE_INFEASIBLE_RESIDUAL", bestAttempt };
}
