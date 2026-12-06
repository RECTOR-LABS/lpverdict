/**
 * The arms builder (SPEC-BE §6.5, §6.10-§6.12, §7.3; Task 37).
 *
 * `buildArmEconomics` derives the four action arms from the joined §5
 * snapshot and the loaded market data:
 *
 * - **WAIT** carries the position as-is;
 * - **REDUCE** evaluates the ratified fractions `r ∈ {0.25, 0.5, 0.75}`
 *   through `decreaseLiquidityQuote` and carries the smallest fraction
 *   whose post-action active share is back within the §6.10 policy (the
 *   largest tested fraction when none suffices — never a proportional
 *   approximation);
 * - **EXIT** is the 100% decrease, reclaiming the position rent;
 * - **REBALANCE** runs `searchRebalance` fed the close-quote inventory
 *   (principal-only, §6.12 step 1) through the production
 *   `orcaRangeQuoter`; an infeasible search carries its typed reason.
 *
 * `perArmReasons` assembles the feasibility reasons the verdict reads:
 * Task 24's fee-payer preflight removes the REBALANCE arm when the owner's
 * SOL cannot fund it (`REBALANCE_INFEASIBLE_FUNDS`) — the arm is then
 * replaced by a WAIT mirror before any cell is simulated, never simulated
 * as funded — and an infeasible search carries
 * `REBALANCE_INFEASIBLE_RESIDUAL`.
 *
 * The default `excludedComponents` (§7.3), the LVR state
 * (`config/lvr-mode.json` × `lvrCoverageGate`) and the deposit-HODL gate
 * (`hodlScope`) are this module's too: `lvrStateFor` and
 * `defaultExcludedComponents` are the engine's assembly inputs.
 *
 * Units: arm bounds and prices are human B-per-A `Dec`s; arm liquidity is
 * the human hybrid `Λ = L_raw / 10^((dA+dB)/2)` (Task 19's net-value
 * convention); withdrawn/residual amounts are human token `Dec`s converted
 * from the raw SDK quotes.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isPositionInRange } from "@orca-so/whirlpools-core";

import { actionCosts, type CostInputs } from "@/econ/costs";
import { hodlScope } from "@/econ/baselines";
import { solToB } from "@/econ/fees";
import { lvrRateBPerSecond, realizedDailyVariance } from "@/econ/lvr";
import { classifyIntervals, type Bar } from "@/econ/tir";
import { evaluatePolicy, exposureShares, loadPolicy, policyNumberAsDec } from "@/econ/policy";
import { searchRebalance, type RebalanceSearchResult } from "@/econ/rebalance";
import { otherLiquidity, postActionShare } from "@/econ/share";
import {
  addDec,
  adjustDecimals,
  cmpDec,
  DEC_SCALE,
  divDec,
  mulDec,
  sqrtDec,
  priceToSqrtPriceX64,
  sqrtPriceX64ToPrice,
  tickIndexToPrice,
  type Dec,
} from "@/econ/units";
import { lpFeeFraction } from "@/econ/fees";
import { positionAmounts } from "@/econ/position";
import { oneMinuteP95Bps } from "@/econ/thresholds";
import { decreaseLiquidityQuote, closeQuote, orcaRangeQuoter, type QuoteDeps } from "@/providers/orca-quotes";
import type { FeePayerPreflight } from "@/pipeline/import";
import type {
  Action,
  ArmEconomics,
  LvrState,
  PerArmReason,
  ReceiptWarning,
} from "@/schema/receipt";
import type { NormalizedSnapshot } from "@/pipeline/snapshot";
import type { MarketData } from "@/pipeline/market";

/* ───────────────────────── ratified mode configs ───────────────────────── */

export const WalletModeSchema = z.object({
  mode: z.enum(["third_party_owner_as_fee_payer", "rector_funded_wallet"]),
  ratifiedAtUtc: z.string(),
  ruledBy: z.literal("rector"),
});
export type WalletModeConfig = z.infer<typeof WalletModeSchema>;

export const LvrModeSchema = z.object({ enabled: z.boolean() });
export type LvrModeConfig = z.infer<typeof LvrModeSchema>;

const WALLET_MODE_FILE = path.resolve(import.meta.dirname, "../../config/wallet-mode.json");
const LVR_MODE_FILE = path.resolve(import.meta.dirname, "../../config/lvr-mode.json");

/** Typed reader of the DR-1/ADR-7 ruling config (Task 35, G8-written). */
export function loadWalletModeConfig(): WalletModeConfig {
  return WalletModeSchema.parse(readJson(WALLET_MODE_FILE, "wallet-mode"));
}

/** Typed reader of the ADR-11 row-7 ruling config (Task 35, G8-written). */
export function loadLvrModeConfig(): LvrModeConfig {
  return LvrModeSchema.parse(readJson(LVR_MODE_FILE, "lvr-mode"));
}

function readJson(file: string, what: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`${what} config unreadable at ${file} (${message})`);
  }
  return parsed;
}

/* ───────────────────────── cost inputs (§6.11) ───────────────────────── */

/** Engine-assembled fee estimates for the one-off cost model. */
export interface FeeEstimates {
  /** `getFeeForMessage` for a single-signature message; null = unusable estimate. */
  networkFeeLamports: bigint | null;
  /** p50/p95 priority fee at the rebalance compute budget, in B. */
  priorityFeeP50B: Dec;
  priorityFeeP95B: Dec;
}

/** Nominal Solana slot time (§6.11's downtime unit, Task 17's test value). */
const SLOT_TIME_SECONDS: Dec = "0.4";

/* ───────────────────────── the arms ───────────────────────── */

/**
 * All four action arms from the snapshot + market data. Pure over its
 * inputs — the quotes are pure functions of the snapshot (Task 37's quote
 * surface), so replay re-derives every arm bit-for-bit from the stored
 * snapshot.
 */
export function buildArmEconomics(
  snapshot: NormalizedSnapshot,
  market: MarketData,
  walletMode: WalletModeConfig,
  lvrMode: LvrModeConfig,
  feeEstimates: FeeEstimates,
): Record<Action, ArmEconomics> {
  void lvrMode;
  WalletModeSchema.parse(walletMode);
  const policy = loadPolicy();
  const pool = snapshot.pool;
  const position = snapshot.position;
  const decimalsA = pool.mints.a.decimals;
  const decimalsB = pool.mints.b.decimals;
  const sqrtPrice = BigInt(pool.sqrtPriceX64);
  const lowerTick = position.lowerTick;
  const upperTick = position.upperTick;
  const bounds = {
    lower: humanTickPrice(lowerTick, decimalsA, decimalsB),
    upper: humanTickPrice(upperTick, decimalsA, decimalsB),
  };
  const P0 = sqrtPriceX64ToPrice(sqrtPrice, decimalsA, decimalsB);
  const inRange = isPositionInRange(sqrtPrice, lowerTick, upperTick);
  const currentLiquidity = BigInt(position.liquidityL);

  // §6.5 shares: everyone else's active liquidity and the post-action shares.
  const positionIfActive = inRange ? currentLiquidity : BigInt(0);
  const otherL = otherLiquidity(BigInt(pool.liquidityPool), positionIfActive);
  const s0 = postActionShare(currentLiquidity, otherL, inRange);

  // §6.6 interval-censored TIR per range over the expected one-minute grid.
  const expectedMinutes = market.bars.length;
  const currentTir = tirTriple(market.bars, expectedMinutes, bounds.lower, bounds.upper);

  // §6.11 cost inputs shared by the non-WAIT arms.
  const costBase = sharedCostInputs(snapshot, market, feeEstimates, s0, currentTir.mid);

  const quoteDeps: QuoteDeps = { snapshot };

  const waitArm: ArmEconomics = {
    action: "WAIT",
    bounds,
    liquidity: hybridLiquidity(currentLiquidity, decimalsA, decimalsB),
    activeShareAfter: s0,
    tir: currentTir,
    costsByLevel: costsByLevel(costBase, "WAIT"),
    reasons: [],
    warnings: [],
  };

  // REDUCE: the smallest ratified fraction that brings the active share
  // back within the §6.10 block threshold; the largest tested fraction
  // when none suffices (the maximal reduction, never a fabricated fit).
  const fractions = policy.reduceFractions;
  const sufficient = fractions.find(
    (fraction) =>
      fraction < 1 &&
      cmpDec(
        postActionShare((currentLiquidity * BigInt(Math.round(fraction * 100))) / BigInt(100), otherL, inRange),
        policyNumberAsDec(policy.maxActiveLiquidityShareBlock),
      ) <= 0,
  );
  const reduceFraction = sufficient ?? Math.max(...fractions);
  const reduceQuote = decreaseLiquidityQuote(quoteDeps, snapshot, reduceFraction);
  const reduceLiquidity = currentLiquidity - (currentLiquidity * BigInt(Math.round(reduceFraction * 100))) / BigInt(100);
  const reduceArm: ArmEconomics = {
    action: "REDUCE",
    bounds,
    liquidity: hybridLiquidity(reduceLiquidity, decimalsA, decimalsB),
    activeShareAfter: postActionShare(reduceLiquidity, otherL, inRange),
    tir: currentTir,
    costsByLevel: costsByLevel(costBase, "REDUCE"),
    withdrawn: {
      a: adjustDecimals(reduceQuote.withdrawnA, decimalsA),
      b: adjustDecimals(reduceQuote.withdrawnB, decimalsB),
    },
    reasons: [],
    warnings: [],
  };

  // EXIT: the 100% decrease; the reclaimed position rent nets against the
  // one-off costs (rent-exempt storage is fully recoverable on close).
  const exitQuote = decreaseLiquidityQuote(quoteDeps, snapshot, 1);
  const exitRentRefundB = solToB(exitQuote.rentRefundLamports, costBase.solPriceUsd, costBase.bPriceUsd);
  const exitArm: ArmEconomics = {
    action: "EXIT",
    bounds,
    liquidity: "0",
    activeShareAfter: "0",
    tir: currentTir,
    costsByLevel: costsByLevel(
      { ...costBase, rentNonrefundableB: mulDec(exitRentRefundB, "-1") },
      "EXIT",
    ),
    withdrawn: {
      a: adjustDecimals(exitQuote.withdrawnA, decimalsA),
      b: adjustDecimals(exitQuote.withdrawnB, decimalsB),
    },
    reasons: [],
    warnings: [],
  };

  // REBALANCE: the inventory-constrained range search over the close quote.
  const inventory = closeQuote(quoteDeps, snapshot);
  const principalValueB = lpPrincipalValueB(snapshot);
  const search: RebalanceSearchResult = searchRebalance({
    inventoryARaw: inventory.quoteA,
    inventoryBRaw: inventory.quoteB,
    currentLiquidityL: currentLiquidity,
    otherL,
    P0,
    currentLowerTick: lowerTick,
    currentUpperTick: upperTick,
    tickSpacing: pool.tickSpacing,
    decimalsA,
    decimalsB,
    principalValueB,
    quote: orcaRangeQuoter(quoteDeps),
  });
  let rebalanceArm: ArmEconomics;
  if (search.feasible) {
    const candidateBounds = {
      lower: humanTickPrice(search.lowerTick, decimalsA, decimalsB),
      upper: humanTickPrice(search.upperTick, decimalsA, decimalsB),
    };
      rebalanceArm = {
      action: "REBALANCE",
      bounds: candidateBounds,
      liquidity: hybridLiquidity(search.quote.liquidity, decimalsA, decimalsB),
      activeShareAfter: search.shareAfter,
      tir: tirTriple(market.bars, expectedMinutes, candidateBounds.lower, candidateBounds.upper),
      costsByLevel: costsByLevel(costBase, "REBALANCE"),
      residual: {
        a: adjustDecimals(search.quote.residualARaw, decimalsA),
        b: adjustDecimals(search.quote.residualBRaw, decimalsB),
      },
      candidate: { j: search.j, lowerTick: search.lowerTick, upperTick: search.upperTick },
      reasons: [],
      warnings: [],
    };
  } else {
    // Infeasible search: the arm carries its typed reason and a WAIT mirror
    // shape — `perArmReasons` surfaces the reason and the engine never
    // simulates the arm as funded (the mirror keeps the receipt's
    // exhaustive arms record structurally neutral).
    rebalanceArm = waitMirror(waitArm, ["REBALANCE_INFEASIBLE_RESIDUAL"]);
  }

  return { WAIT: waitArm, REBALANCE: rebalanceArm, REDUCE: reduceArm, EXIT: exitArm };
}

/**
 * Feasibility reasons the verdict reads (§6.14). Task 24's preflight
 * result removes REBALANCE when the owner cannot fund the action; the
 * searched arm's own reason carries the residual infeasibility.
 */
export function perArmReasons(
  arms: Record<Action, ArmEconomics>,
  preflight: FeePayerPreflight,
): Partial<Record<Action, PerArmReason[]>> {
  const reasons: Partial<Record<Action, PerArmReason[]>> = {};
  const rebalance: PerArmReason[] = [];
  if (arms.REBALANCE.reasons.includes("REBALANCE_INFEASIBLE_RESIDUAL")) {
    rebalance.push("REBALANCE_INFEASIBLE_RESIDUAL");
  }
  if (!preflight.ok) {
    rebalance.push("REBALANCE_INFEASIBLE_FUNDS");
  }
  if (rebalance.length > 0) reasons.REBALANCE = rebalance;
  return reasons;
}

/**
 * The WAIT-mirror replacement for a removed REBALANCE arm: identical
 * economics to WAIT so every scenario cell reads Δ_REBALANCE = 0 and the
 * arm can never win a dominance comparison — the removal is recorded in
 * `reasons`, the verdict reads `perArmReasons`, and nothing is simulated
 * as funded.
 */
export function replaceRemovedRebalance(
  arms: Record<Action, ArmEconomics>,
  reasons: Partial<Record<Action, PerArmReason[]>>,
): Record<Action, ArmEconomics> {
  if ((reasons.REBALANCE?.length ?? 0) === 0) return arms;
  return { ...arms, REBALANCE: waitMirror(arms.WAIT, reasons.REBALANCE as PerArmReason[]) };
}

/** Shared WAIT-mirror shape for a removed REBALANCE arm. */
function waitMirror(wait: ArmEconomics, reasons: PerArmReason[]): ArmEconomics {
  return { ...wait, action: "REBALANCE", reasons: [...reasons] };
}

/* ───────────────────────── excluded components & LVR state ───────────────────────── */

/** The §7.3 default set, carried verbatim on every result. */
export const DEFAULT_EXCLUDED_COMPONENTS: readonly string[] = [
  "MEV not captured by LVR",
  "Historical active-liquidity changes",
  "Taxes",
  "Protocol exploits",
];

/**
 * The receipt's `excludedComponents`: the four §7.3 defaults plus the
 * typed disclosures this run owes — per-reward exclusions, the blocked
 * deposit-HODL note (unknown opening time), a failed funding preflight's
 * shortfall, and an unavailable network-fee estimate.
 */
export function defaultExcludedComponents(input: {
  openingTimeUtc: number | null;
  rewardStates: { state: "modeled" | "excluded"; reason?: string | null }[];
  preflight: FeePayerPreflight | null;
  networkFeeKnown: boolean;
}): string[] {
  const components = [...DEFAULT_EXCLUDED_COMPONENTS];
  if (!hodlScope(input.openingTimeUtc).depositHodlAllowed) {
    components.push(
      "Original-deposit HODL: Whirlpool position accounts carry no opening timestamp, so the deposit-time baseline is not evaluable",
    );
  }
  for (const reward of input.rewardStates) {
    if (reward.state === "excluded" && reward.reason !== undefined && reward.reason !== null) {
      components.push(`Reward excluded: ${reward.reason}`);
    }
  }
  if (input.preflight !== null) {
    const shortfall = fundsShortfallNote(input.preflight);
    if (shortfall !== null) components.push(shortfall);
  }
  if (!input.networkFeeKnown) {
    components.push("Network fee estimate unavailable; one-off costs book zero network fee");
  }
  return components;
}

/** Human-readable preflight shortfall for the disclosure list; null when funded. */
export function fundsShortfallNote(preflight: FeePayerPreflight): string | null {
  if (preflight.ok) return null;
  if (preflight.required === null) {
    return "Rebalance funding preflight failed: the fee estimate was unusable, so no requirement could be quoted";
  }
  const requiredSol = adjustDecimals(preflight.required, 9);
  const availableSol = adjustDecimals(preflight.available, 9);
  return `Rebalance funding preflight failed: required ${requiredSol} SOL exceeds available ${availableSol} SOL for the owner`;
}

/**
 * The receipt's LVR state (§6.9, ADR-11 row 7): the ratified
 * `config/lvr-mode.json` gate AND `lvrCoverageGate`'s coverage gate must
 * both hold. The rate is the in-range instantaneous figure — zero out of
 * range (`dx/dP = 0`) — over the position's human-unit liquidity and the
 * realized daily variance of the pool's own observable bars. Suppressed is
 * the typed, disclosed, silent-diagnostic-off path; never a verdict input.
 */
export function lvrStateFor(
  lvrMode: LvrModeConfig,
  market: MarketData,
  snapshot: NormalizedSnapshot,
): LvrState {
  if (!lvrMode.enabled) {
    return { state: "suppressed", reason: "LVR diagnostic disabled by the ratified lvr-mode config" };
  }
  const gate = market.lvrGate;
  if (!gate.enabled) {
    return { state: "suppressed", ...(gate.reason !== undefined && { reason: gate.reason }) };
  }
  const decimalsA = snapshot.pool.mints.a.decimals;
  const decimalsB = snapshot.pool.mints.b.decimals;
  const closes = market.bars.filter((bar) => !bar.missing && cmpDec(bar.close, "0") > 0);
  const logReturns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    logReturns.push(Math.log(Number(closes[i].close) / Number(closes[i - 1].close)));
  }
  const sigmaDay2 = realizedDailyVariance(logReturns);
  if (sigmaDay2 === null) {
    return { state: "suppressed", reason: "realized daily variance unavailable from the returned bars" };
  }
  const inRange = isPositionInRange(
    BigInt(snapshot.pool.sqrtPriceX64),
    snapshot.position.lowerTick,
    snapshot.position.upperTick,
  );
  if (!inRange) {
    return { state: "enabled", rateBPerSecond: "0" };
  }
  const lambdaFixed = lambdaFixedOf(BigInt(snapshot.position.liquidityL), decimalsA, decimalsB);
  const P0 = sqrtPriceX64ToPrice(BigInt(snapshot.pool.sqrtPriceX64), decimalsA, decimalsB);
  return { state: "enabled", rateBPerSecond: lvrRateBPerSecond(sigmaDay2, lambdaFixed, P0) };
}

/* ───────────────────────── shared assembly helpers ───────────────────────── */

/** Current-economics policy block: §6.10 warnings plus the block verdict. */
export function policyDecisionFor(
  snapshot: NormalizedSnapshot,
  market: MarketData,
): { warnings: ReceiptWarning[]; rebalanceBlocked: boolean; s0: Dec; exposure: { aPct: Dec | "UNKNOWN"; bPct: Dec | "UNKNOWN" } } {
  // The policy judges §6.5 shares and §6.10 exposure at the snapshot's own
  // price — `market` stays in the signature so callers keep one call shape
  // with the arms builder; the position's share needs no bar history.
  void market;
  const decimalsA = snapshot.pool.mints.a.decimals;
  const decimalsB = snapshot.pool.mints.b.decimals;
  const sqrtPrice = BigInt(snapshot.pool.sqrtPriceX64);
  const P0 = sqrtPriceX64ToPrice(sqrtPrice, decimalsA, decimalsB);
  const inRange = isPositionInRange(sqrtPrice, snapshot.position.lowerTick, snapshot.position.upperTick);
  const currentLiquidity = BigInt(snapshot.position.liquidityL);
  const positionIfActive = inRange ? currentLiquidity : BigInt(0);
  const otherL = otherLiquidity(BigInt(snapshot.pool.liquidityPool), positionIfActive);
  const s0 = postActionShare(currentLiquidity, otherL, inRange);
  const principal = lpPrincipalValueB(snapshot);
  // Principal composition at P0 from the close quote — the same principal
  // the arms deploy, expressed in human units for the §6.10 exposure shares.
  const inventory = closeQuote({ snapshot }, snapshot);
  const exposure = exposureShares(
    adjustDecimals(inventory.quoteA, decimalsA),
    adjustDecimals(inventory.quoteB, decimalsB),
    principal,
    P0,
  );
  const decision = evaluatePolicy({ s0, exposure, vLp: principal });
  return { ...decision, s0, exposure };
}

function sharedCostInputs(
  snapshot: NormalizedSnapshot,
  market: MarketData,
  feeEstimates: FeeEstimates,
  s0: Dec,
  tirMid: Dec,
): CostInputs & { solPriceUsd: Dec; bPriceUsd: Dec } {
  void market;
  const observable = market.bars.filter((bar) => !bar.missing);
  // §6.11's measured adverse move: the pool's own one-minute p95, in fraction.
  const rStale = divDec(String(oneMinuteP95Bps(observable)), "10000");
  // Downtime rate: the position's fee-income rate per second at the median
  // volume scenario (the pool's own quantiles; zero when none exist).
  const lpFraction = lpFeeFractionOf(snapshot);
  const horizonSeconds = market.horizonDays * 86_400;
  const projectedFeeRatePerSecondB =
    market.quantiles === null
      ? "0"
      : divDec(
          mulDec(mulDec(mulDec(market.quantiles.q50, lpFraction), s0), tirMid),
          String(horizonSeconds),
        );
  return {
    action: "WAIT",
    networkFeeLamports: feeEstimates.networkFeeLamports ?? BigInt(0),
    solPriceUsd: market.usdPrices.solUsd,
    bPriceUsd: market.usdPrices.bUsd,
    priorityFeeP50B: feeEstimates.priorityFeeP50B,
    priorityFeeP95B: feeEstimates.priorityFeeP95B,
    rentNonrefundableB: "0",
    principalAffectedB: lpPrincipalValueB(snapshot),
    rStale,
    projectedFeeRatePerSecondB,
    measuredSlotSeconds: SLOT_TIME_SECONDS,
  };
}

/** The three pinned cost levels of one action (§6.11, Task 17). */
function costsByLevel(inputs: CostInputs, action: Action): ArmEconomics["costsByLevel"] {
  const levels = ["low", "base", "high"] as const;
  return Object.fromEntries(
    levels.map((level) => {
      const costs = actionCosts({ ...inputs, action }, level);
      return [
        level,
        {
          total: costs.totalB,
          allowanceRange: costs.allowanceRange,
          downtime: costs.downtimeB,
        },
      ];
    }),
  ) as ArmEconomics["costsByLevel"];
}

/** §6.6 TIR triple over one range: min, midpoint, max. */
function tirTriple(bars: Bar[], expectedMinutes: number, lower: Dec, upper: Dec): { min: Dec; mid: Dec; max: Dec } {
  const summary = classifyIntervals(bars, expectedMinutes, lower, upper);
  return {
    min: summary.tirMin,
    mid: divDec(addDec(summary.tirMin, summary.tirMax), "2"),
    max: summary.tirMax,
  };
}

/** Human hybrid liquidity `Λ = L_raw / 10^((dA+dB)/2)` — exact via the Dec isqrt. */
function hybridLiquidity(raw: bigint, decimalsA: number, decimalsB: number): Dec {
  return sqrtDec(mulDec(adjustDecimals(raw, decimalsA), adjustDecimals(raw, decimalsB)));
}

/** Task 8's `V_LP(P0)` — the §6.13/§6.12 principal value, in human B. */
function lpPrincipalValueB(snapshot: NormalizedSnapshot): Dec {
  const decimalsA = snapshot.pool.mints.a.decimals;
  const decimalsB = snapshot.pool.mints.b.decimals;
  return positionAmounts(
    BigInt(snapshot.position.liquidityL),
    BigInt(snapshot.pool.sqrtPriceX64),
    priceToSqrtPriceX64(humanTickPrice(snapshot.position.lowerTick, decimalsA, decimalsB), decimalsA, decimalsB),
    priceToSqrtPriceX64(humanTickPrice(snapshot.position.upperTick, decimalsA, decimalsB), decimalsA, decimalsB),
    decimalsA,
    decimalsB,
  ).vLpB;
}

function lpFeeFractionOf(snapshot: NormalizedSnapshot): Dec {
  return lpFeeFraction(snapshot.pool.feeRateHundredthsBp, snapshot.pool.protocolFeeRateBp);
}

/** `10^k` as a canonical `Dec` (negative k shifts under the decimal point). */
function pow10Dec(k: number): Dec {
  if (!Number.isInteger(k)) throw new RangeError(`exponent must be an integer, got ${k}`);
  return k >= 0 ? `1${"0".repeat(k)}` : `0.${"0".repeat(-k - 1)}1`;
}

/**
 * A tick's price in HUMAN B per A: the raw ratio `1.0001^tick` scaled by
 * `10^(dA−dB)` (the same conversion `sqrtPriceX64ToPrice` applies, so the
 * bounds share one space with the market bars and every scenario price).
 */
function humanTickPrice(tick: number, decimalsA: number, decimalsB: number): Dec {
  return mulDec(tickIndexToPrice(tick), pow10Dec(decimalsA - decimalsB));
}

/**
 * The position's human-unit liquidity at the kernel's fixed-point scale,
 * `Λ × 10^DEC_SCALE = isqrt(L² × 10^(2·DEC_SCALE − dA − dB))` — the exact
 * integer square root, so an odd decimal sum (SOL 9 / USDC 6) never
 * suffers a decimal shift.
 */
function lambdaFixedOf(raw: bigint, decimalsA: number, decimalsB: number): bigint {
  const scaled = raw * raw * BigInt(10) ** BigInt(2 * DEC_SCALE - decimalsA - decimalsB);
  return isqrt(scaled);
}

/** Floor of the square root of a nonnegative bigint (Newton's method). */
function isqrt(n: bigint): bigint {
  if (n < BigInt(0)) throw new RangeError("sqrt of a negative value");
  if (n < BigInt(2)) return n;
  let x = n;
  let y = (x + n / x) >> BigInt(1);
  while (y < x) {
    x = y;
    y = (x + n / x) >> BigInt(1);
  }
  return x;
}

