/**
 * Paired scenario cells (Task 19; SPEC-BE §6.7, §10.1 "Scenario
 * pairing", §10.3).
 *
 * Scenario cells are paired by name and level: every action is compared
 * at the same `P_h`, volume quantile, TIR **level** (min with min,
 * midpoint with midpoint, max with max), coverage `c` and cost level.
 * Per-arm TIR *values* may differ (ranges differ) but levels are never
 * mixed to favor an action.
 *
 * - **Core** (`S_core`): `P0`, current bounds, ±5%, ±15%, ±30% around
 *   `P0` and the seven-day low/high — deduplicated and sorted. Core
 *   cells use `q = 0.50`, `c = 1`, TIR midpoint and base cost. Proposed
 *   bounds and just-outside points stay out of the core so a new range
 *   is not structurally penalized by its own zero-fee boundary cells.
 * - **Stress** (`S_stress`): the core superset plus candidate bounds,
 *   just-outside-current (`bounds × (1 ± 0.001)`) and just-outside-
 *   candidate points; 30-day extremes are appended by the caller when
 *   available. Stress cells run the full cross-product of
 *   `q ∈ {0.25, 0.50, 0.75}`, TIR levels, `c ∈ {0.5, 1}` and cost
 *   levels, additionally crossed with the anomaly levels: the anomaly
 *   range `[V × (1 − fraction), V]` (§6.7) enters as the adjusted
 *   level's volume scenario, never as an exact subtraction.
 *
 * Each cell stamps per-arm endpoint eligibility (the scenario price
 * within that action's range; EXIT projects no future income of either
 * kind), per-arm fee/reward incomes, per-arm net values and each arm's
 * advantage `Δ_a = NV_a − NV_wait`, where the identical top-up `U`
 * cancels. Receipt-level `priceSeries`/`coverageDays`/`anomaly`/
 * `tokenRisk`/`horizonDisclosure` are stamped by the engine (Task 37)
 * from `MarketData`; this module owns the cell matrix only.
 */

import type { Action, ArmEconomics, ScenarioCell } from "@/schema/receipt";
import { ScenarioCellSchema } from "@/schema/receipt";
import { feesOwedAtPrice } from "@/econ/fees";
import type { RewardValuation } from "@/econ/rewards";
import { rewardIncomeAt } from "@/econ/rewards";
import { feeIncomeAt } from "@/econ/volume";
import { addDec, cmpDec, mulDec, subDec, type Dec } from "@/econ/units";
import { netValue, type CellContext } from "@/econ/netvalues";

const ACTIONS: readonly Action[] = ["WAIT", "REBALANCE", "REDUCE", "EXIT"];
const VOLUME_QS: readonly ScenarioCell["volumeQ"][] = ["0.25", "0.50", "0.75"];
const TIR_LEVELS: readonly ScenarioCell["tirLevel"][] = ["min", "mid", "max"];
const COST_LEVELS: readonly ScenarioCell["costLevel"][] = ["low", "base", "high"];
const COVERAGE_LEVELS: readonly Dec[] = ["0.5", "1"];
const ANOMALY_LEVELS: readonly ScenarioCell["anomalyLevel"][] = ["observed", "adjusted"];
/** §6.7 stress "just-outside" offset around a bound. */
const JUST_OUTSIDE_EPSILON: Dec = "0.001";

/** Pool-level scenario incomes shared by every arm of every cell. */
export interface IncomeInputs {
  /** Seven-day volume quantiles; `null` = no scenario volume exists, so
   * no cell projects income (verdict handling is the caller's duty). */
  volumeQuantiles: { q25: Dec; q50: Dec; q75: Dec } | null;
  /** Fixed LP fee fraction `f_LP` (§6.4). */
  lpFeeFraction: Dec;
  /** Per-reward valuations from `rewardValuations` (Task 14). */
  rewards: RewardValuation[];
  /** Sampled anomaly fraction; `null` = no adjusted-anomaly level. */
  anomalyFraction: Dec | null;
}

export interface PairedCellsInput {
  arms: Record<Action, ArmEconomics>;
  corePrices: Dec[];
  stressPrices: Dec[];
  /** Raw fee-owed pair, revalued at every cell price (§6.3). */
  feesOwed: { a: Dec; b: Dec };
  /** Optional declared top-up, included identically in every arm. */
  topUp: { A: Dec; B: Dec } | null;
  horizonDays: number;
  seriesCounts: {
    inside: number;
    outside: number;
    straddling: number;
    missing: number;
  };
  income: IncomeInputs;
}

/** Deduplicate numerically and sort ascending; `addDec(d, "0")` trims
 * trailing zeros so numeric duplicates collapse regardless of scale. */
function dedupeSorted(prices: Dec[]): Dec[] {
  const unique: Dec[] = [];
  const values = prices.map((price) => addDec(price, "0")).sort(cmpDec);
  for (const price of values) {
    if (unique.length === 0 || cmpDec(unique[unique.length - 1], price) !== 0) {
      unique.push(price);
    }
  }
  return unique;
}

/**
 * The core price set `S_core` (§6.7): `P0`, current bounds, ±5%, ±15%,
 * ±30% around `P0`, seven-day low and high — deduplicated and sorted.
 */
export function corePriceSet(
  P0: Dec,
  pLower: Dec,
  pUpper: Dec,
  low7: Dec,
  high7: Dec,
): Dec[] {
  const offsets = ["0.70", "0.85", "0.95", "1.05", "1.15", "1.30"];
  return dedupeSorted([
    P0,
    pLower,
    pUpper,
    low7,
    high7,
    ...offsets.map((offset) => mulDec(P0, offset)),
  ]);
}

/**
 * The stress price set `S_stress` (§6.7): the core superset plus the
 * candidate bounds and just-outside-current/just-outside-candidate
 * points (`bounds × (1 ± 0.001)`). Thirty-day extremes are appended by
 * the caller when available; `buildPairedCells` deduplicates whatever
 * price sets it receives.
 */
export function stressPriceSet(
  core: Dec[],
  candidateBounds: [Dec, Dec],
  currentBounds: [Dec, Dec],
): Dec[] {
  const around = ([lower, upper]: [Dec, Dec]): Dec[] => [
    lower,
    upper,
    mulDec(lower, subDec("1", JUST_OUTSIDE_EPSILON)),
    mulDec(lower, addDec("1", JUST_OUTSIDE_EPSILON)),
    mulDec(upper, subDec("1", JUST_OUTSIDE_EPSILON)),
    mulDec(upper, addDec("1", JUST_OUTSIDE_EPSILON)),
  ];
  return dedupeSorted([...core, ...around(candidateBounds), ...around(currentBounds)]);
}

/** Scenario price lies within the arm's range (inclusive, matching the
 * §6.6 interval classification). */
function endpointEligible(price: Dec, bounds: { lower: Dec; upper: Dec }): boolean {
  return cmpDec(price, bounds.lower) >= 0 && cmpDec(price, bounds.upper) <= 0;
}

/**
 * Build the paired cell matrix. Core prices get the pinned core tuple
 * (`q = 0.50`, `c = 1`, TIR mid, base cost, observed anomaly, `core:
 * true`); every stress price gets the full `q × TIR × c × cost ×
 * anomaly` cross-product with `core: false`. For each tuple every arm
 * is evaluated at identical levels with its own incomes; each cell
 * carries the advantage `Δ_a = NV_a − NV_wait` for every non-WAIT arm.
 *
 * Cells are emitted in a deterministic order: sorted deduplicated core
 * prices first, then sorted deduplicated stress prices with the
 * cross-product in fixed order. The array parses against
 * `ScenarioCellSchema` — a malformed arm or price set fails loudly here
 * instead of corrupting a receipt downstream.
 */
export function buildPairedCells(input: PairedCellsInput): ScenarioCell[] {
  if (!Number.isInteger(input.horizonDays) || input.horizonDays < 1) {
    throw new RangeError(`horizonDays must be a positive integer, got ${input.horizonDays}`);
  }
  const horizonSeconds = input.horizonDays * 86_400;
  const { volumeQuantiles, lpFeeFraction, rewards, anomalyFraction } = input.income;
  const anomalyLevels =
    anomalyFraction === null
      ? ANOMALY_LEVELS.filter((level) => level === "observed")
      : ANOMALY_LEVELS;
  const rewardExcluded = [
    ...new Set(
      rewards
        .filter((r) => r.state === "excluded" && r.reason !== undefined)
        .map((r) => r.reason as string),
    ),
  ].sort();

  const cells: ScenarioCell[] = [];
  const emitTuple = (
    price: Dec,
    volumeQ: ScenarioCell["volumeQ"],
    tirLevel: ScenarioCell["tirLevel"],
    coverage: Dec,
    costLevel: ScenarioCell["costLevel"],
    anomalyLevel: ScenarioCell["anomalyLevel"],
    core: boolean,
  ): void => {
    const rawVolume =
      volumeQuantiles === null
        ? null
        : volumeQuantiles[
            volumeQ === "0.25" ? "q25" : volumeQ === "0.50" ? "q50" : "q75"
          ];
    const volume =
      rawVolume === null
        ? null
        : anomalyLevel === "adjusted"
          ? mulDec(rawVolume, subDec("1", anomalyFraction as Dec))
          : rawVolume;
    const owed = feesOwedAtPrice(input.feesOwed.a, input.feesOwed.b, price);
    const topUpValue = input.topUp
      ? addDec(mulDec(input.topUp.A, price), input.topUp.B)
      : "0";

    const ctx: CellContext = {
      price,
      volumeQ,
      tirLevel,
      coverage,
      costLevel,
      anomalyLevel,
    };
    const netValues = new Map<Action, Dec>();
    const feeIncome = new Map<Action, Dec>();
    const rewardIncome = new Map<Action, Dec>();
    const eligible = new Map<Action, boolean>();
    for (const action of ACTIONS) {
      const arm = input.arms[action];
      // EXIT holds no position at the horizon: no future income of
      // either kind, regardless of the bounds the arm carries (§10.1).
      const isEligible =
        action !== "EXIT" && endpointEligible(price, arm.bounds);
      eligible.set(action, isEligible);
      const incomeEligible = isEligible && volume !== null;
      const tir = arm.tir[tirLevel];
      // `arm.activeShareAfter` is the FRACTION-form §6.10 share (see
      // arms.ts) — the income formulas need the fraction, never percent.
      feeIncome.set(
        action,
        incomeEligible
          ? feeIncomeAt(volume as Dec, lpFeeFraction, arm.activeShareAfter, tir, coverage, true)
          : "0",
      );
      rewardIncome.set(
        action,
        incomeEligible
          ? rewardIncomeAt(rewards, arm.activeShareAfter, tir, coverage, true, horizonSeconds)
              .totalB
          : "0",
      );
      netValues.set(
        action,
        addDec(
          addDec(
            netValue(action, ctx, arm, { feesOwedAtPrice: owed, topUpValue }),
            feeIncome.get(action) as Dec,
          ),
          rewardIncome.get(action) as Dec,
        ),
      );
    }

    const cell: ScenarioCell = {
      price,
      horizonDays: input.horizonDays,
      volumeQ,
      tirLevel,
      coverage,
      costLevel,
      anomalyLevel,
      endpointEligible: Object.fromEntries(eligible) as Record<Action, boolean>,
      feeIncome: Object.fromEntries(feeIncome) as Record<Action, Dec>,
      rewardIncome: Object.fromEntries(rewardIncome) as Record<Action, Dec>,
      netValue: Object.fromEntries(netValues) as Record<Action, Dec>,
      delta: {
        REBALANCE: subDec(netValues.get("REBALANCE") as Dec, netValues.get("WAIT") as Dec),
        REDUCE: subDec(netValues.get("REDUCE") as Dec, netValues.get("WAIT") as Dec),
        EXIT: subDec(netValues.get("EXIT") as Dec, netValues.get("WAIT") as Dec),
      },
      core,
      seriesCounts: { ...input.seriesCounts },
    };
    if (rewardExcluded.length > 0) cell.rewardExcluded = rewardExcluded.join(",");
    cells.push(cell);
  };

  const coreSet = dedupeSorted(input.corePrices);
  const stressSet = dedupeSorted(input.stressPrices);
  const corePrices = new Set(coreSet);
  for (const price of coreSet) {
    emitTuple(price, "0.50", "mid", "1", "base", "observed", true);
  }
  for (const price of stressSet) {
    for (const volumeQ of VOLUME_QS) {
      for (const tirLevel of TIR_LEVELS) {
        for (const coverage of COVERAGE_LEVELS) {
          for (const costLevel of COST_LEVELS) {
            for (const anomalyLevel of anomalyLevels) {
              // The pinned core tuple at a core price is the core cell
              // itself — one cell per tuple per arm, never duplicated
              // as a stress cell.
              if (
                corePrices.has(price) &&
                volumeQ === "0.50" &&
                tirLevel === "mid" &&
                coverage === "1" &&
                costLevel === "base" &&
                anomalyLevel === "observed"
              ) {
                continue;
              }
              emitTuple(price, volumeQ, tirLevel, coverage, costLevel, anomalyLevel, false);
            }
          }
        }
      }
    }
  }

  cells.forEach((cell, index) => {
    const parsed = ScenarioCellSchema.safeParse(cell);
    if (!parsed.success) {
      throw new TypeError(
        `scenario cell ${index} (${cell.tirLevel} TIR at ${cell.price}) does not satisfy ScenarioCellSchema: ${parsed.error.message}`,
      );
    }
  });
  return cells;
}
