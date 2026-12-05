/**
 * Verdict rule, precedence and inspection selection (Task 20; SPEC-BE
 * §6.14, §6.15, §8.1, §4).
 *
 * §6.14 precedence, applied to the paired scenario cells: **data-integrity
 * failure (handled by `evaluateGateFailures`/`outcomeOrFailure`, never
 * here) → policy-driven EXIT/REDUCE → REBALANCE → WAIT/UNCERTAIN.**
 *
 * Ladder, in order:
 *
 * 1. Policy override — the active-share breach (§6.10/§6.14) blocks
 *    REBALANCE. A user-allowed full exit (`policyExitAllowed`) selects
 *    EXIT; otherwise the breach selects the risk-driven REDUCE (the
 *    smallest sufficient tested fraction, chosen upstream by the arms
 *    builder). Policy-driven EXIT/REDUCE carry confidence
 *    `"not supportable"`: the action is justified by the user's breach
 *    rule, never by a dominance/profit claim (§10.1 "Risk-driven
 *    reduction" — "recorded as policy-driven, never a profit claim").
 * 2. REBALANCE dominance — with a feasible arm (`perArmReasons.REBALANCE`
 *    empty): `min_core Δ_rebalance > 0` with no negative stress cell is
 *    REBALANCE `"robust"`; with at least one negative stress cell it is
 *    REBALANCE `"conditional"` and `failingCells` names every failing
 *    cell by its pairing tuple. A removed REBALANCE arm leaves the
 *    policy-only candidates, and with no breach nothing is recommended.
 * 3. `max_core Δ_rebalance ≤ 0` is WAIT — no candidate beats waiting in
 *    any core scenario. Confidence is `"robust"` when no stress cell
 *    beats waiting either, `"conditional"` when one does (§6.14 defines
 *    the robust/conditional words only for REBALANCE; WAIT reuses the
 *    same dominance evidence over the no-dominance direction).
 * 4. Mixed core signs are UNCERTAIN — `"not supportable"`, no
 *    recommendation (`selectedAction` "WAIT"), never WAIT.
 *
 * A data/coverage/orientation gate failure is never an input here: it is
 * a typed failure with no verdict (§8.1 class (ii)) via
 * `outcomeOrFailure` — typed failure or UNCERTAIN, never a
 * recommendation, never WAIT.
 *
 * Inspection selection (§6.14, deterministic): the best eligible
 * non-WAIT arm by the same precedence; none → `"EXIT"` (rendered
 * INSPECT_EXIT — inspection, never a recommendation). Inspection never
 * changes `selectedAction` or `verdictHash`.
 *
 * Hash scopes (§4): `evaluationScope` freezes the normalized pre-inspect
 * inputs plus all scenario outputs; `verdictScope` adds the recommended
 * verdict and `selectedAction` and excludes inspect/receipt fields by
 * construction, so replay re-derives both hashes from the stored
 * normalized snapshot. Seam note for the engine (Task 37): the `inputs`
 * passed to `evaluationScope` must be exactly the receipt's `inputs`
 * block, so `verdictScope(receipt)` reproduces the compute-time scope
 * structurally at replay time.
 */

import type { JsonValue } from "@/lib/canonical";
import { cmpDec, type Dec } from "@/econ/units";
import { loadPolicy, policyNumberAsDec } from "@/econ/policy";
import type { Day1Caps } from "@/econ/thresholds";
import type {
  Action,
  Baselines,
  ConfidenceCategory,
  PerArmReason,
  ReceiptWarning,
  ScenarioCell,
  TerminalFailureCode,
  TypedFailure,
  VerdictOutcome,
  VerdictReceipt,
  VerdictResponse,
} from "@/schema/receipt";

/* ───────────────────────── Gate failures (§8.1 class ii) ───────────────────────── */

/** A §6.15 check that failed: the code, what was measured, what held. */
export interface GateFailure {
  code: TerminalFailureCode;
  measured?: string;
  threshold?: string;
}

/**
 * First failure wins (§6.14 precedence: data-integrity failure first).
 * The caller passes candidate failures in §6.15 row order; `null` means
 * every gate passed and the verdict rule may run.
 */
export function evaluateGateFailures(checks: GateFailure[]): GateFailure | null {
  return checks.length > 0 ? checks[0] : null;
}

/**
 * The §5.2 per-code `next` sentence: what happens next, per SPEC-FE's
 * failure-screen vocabulary (re-run, re-target before Day 7, wait for
 * fresher data). The `DATA_COVERAGE_INSUFFICIENT` sentence is pinned
 * verbatim by the implementation plan; the others follow the same
 * contract from §6.15's failure outcomes.
 */
const NEXT_BY_CODE: Record<TerminalFailureCode, string> = {
  SNAPSHOT_UNSTABLE:
    "Re-run the verdict to retake a consistent snapshot; if consistency still fails before Day 7, switch to a healthier allowlisted RPC endpoint — that is a re-target decision.",
  STALE_SOURCE:
    "Re-run when the current sources respond within the 90-second freshness window; persistent staleness is a provider-health problem, not a verdict.",
  DATA_COVERAGE_INSUFFICIENT:
    "Re-run when fresher data is available; if the measured cap still fails before Day 7, this is a re-target decision.",
  INSUFFICIENT_HISTORY:
    "Re-run when the pool has more returned history; if returned coverage still fails before Day 7, this is a re-target decision.",
  ANOMALY_UNSUPPORTED:
    "Re-run after the per-UTC-day anomaly sample refreshes; if sampled trades still cannot be validated before Day 7, this is a re-target decision.",
  DISCOVERY_UNSUPPORTED:
    "Re-run only after the position-discovery provider gains the required support; changing providers needs RECTOR approval, so this is a re-target decision.",
  POOL_PRICE_MISMATCH:
    "Re-run when the latest completed candle and the current pool price agree within τ; affected scenarios stay blocked until they do.",
  CURSOR_FAILURE:
    "Re-run to restart pagination from a fresh cursor; if cursors keep failing before Day 7, this is a re-target decision.",
  REWARD_VALUATION_UNSUPPORTED:
    "Re-run when a price for the reward mint is available at usdAsOf; if it stays unpriced before Day 7, this is a re-target decision.",
};

/**
 * Typed failure (§8.1 class ii) with the per-code `next` sentence filled:
 * returned as `200` + `TypedFailure`, carrying no verdict fields.
 */
export function failureWithNext(
  code: TerminalFailureCode,
  measured?: string,
  threshold?: string,
): TypedFailure {
  return {
    code,
    ...(measured !== undefined && { measured }),
    ...(threshold !== undefined && { threshold }),
    next: NEXT_BY_CODE[code],
  };
}

/** The typed-failure arm of the §8 response union. */
export type TypedFailureResponse = Extract<VerdictResponse, { class: "typed_failure" }>;

/**
 * Pipeline seam helper: a §6.14 data-integrity failure outranks every
 * verdict, so the scenario matrix `cells` is deliberately inert — the
 * pipeline hands both and the failure always wins. No scenario grid can
 * resurrect a failed gate into a verdict or WAIT.
 */
export function outcomeOrFailure(cells: ScenarioCell[], gateFailure: GateFailure): TypedFailureResponse {
  void cells;
  return {
    class: "typed_failure",
    failure: failureWithNext(gateFailure.code, gateFailure.measured, gateFailure.threshold),
  };
}

/* ─────────────────────── §6.15 fail-closed thresholds ─────────────────────── */

export interface ThresholdChecks {
  /** Returned interval coverage over the evaluation window. */
  returnedCoverage: Dec;
  /** Swap-minute coverage over the evaluation window. */
  swapCoverage: Dec;
  /** Complete nonoverlapping seven-day windows. */
  completeWindows: number;
  /** Age of the latest completed one-minute candle, in seconds. */
  lagSeconds: number;
  /** Gate-written Day-1 caps carrying the per-run lag cap. */
  caps: Day1Caps;
  /** |latest candle close − current pool price| in bps. */
  priceGapBps: Dec;
  /** Per-run tolerance τ from the verdict pool's own bars, in bps. */
  tauBps: Dec;
}

/**
 * The §6.15 coverage/tolerance rows (failures only — a pass contributes
 * nothing), emitted in table row order so `evaluateGateFailures`' first
 * failure follows the table's precedence. Thresholds come from the
 * ratified `config/policy.json`; the lag cap from the gate-written caps.
 *
 * Row → code mapping where §6.15 names no dedicated code: swap-minute
 * coverage and the complete-window minimum are coverage failures and map
 * to `DATA_COVERAGE_INSUFFICIENT` (the LVR sensitivity threshold is not a
 * row here — `lvrCoverageGate` owns LVR suppression, never a verdict);
 * returned interval coverage is `INSUFFICIENT_HISTORY` as the table
 * names.
 */
export function checkThresholds(input: ThresholdChecks): GateFailure[] {
  const policy = loadPolicy();
  const failures: GateFailure[] = [];

  if (input.lagSeconds > input.caps.lagCapSeconds) {
    failures.push({
      code: "DATA_COVERAGE_INSUFFICIENT",
      measured: String(input.lagSeconds),
      threshold: String(input.caps.lagCapSeconds),
    });
  }
  const returnedMin = policyNumberAsDec(policy.returnedCoverageMin);
  if (cmpDec(input.returnedCoverage, returnedMin) < 0) {
    failures.push({
      code: "INSUFFICIENT_HISTORY",
      measured: input.returnedCoverage,
      threshold: returnedMin,
    });
  }
  const swapMin = policyNumberAsDec(policy.swapCoverageMin);
  if (cmpDec(input.swapCoverage, swapMin) < 0) {
    failures.push({
      code: "DATA_COVERAGE_INSUFFICIENT",
      measured: input.swapCoverage,
      threshold: swapMin,
    });
  }
  if (input.completeWindows < policy.completeWindowsMin) {
    failures.push({
      code: "DATA_COVERAGE_INSUFFICIENT",
      measured: String(input.completeWindows),
      threshold: String(policy.completeWindowsMin),
    });
  }
  if (cmpDec(input.priceGapBps, input.tauBps) > 0) {
    failures.push({
      code: "POOL_PRICE_MISMATCH",
      measured: input.priceGapBps,
      threshold: input.tauBps,
    });
  }
  return failures;
}

/* ───────────────────────── §6.14 verdict rule ───────────────────────── */

export interface VerdictPolicyInput {
  /** §6.10 policy evaluation outcome, carried onto the receipt as-is. */
  warnings: ReceiptWarning[];
  /** The §6.10 breach that blocks REBALANCE. */
  rebalanceBlocked: boolean;
}

export interface DecideVerdictInput {
  cells: ScenarioCell[];
  perArmReasons: Partial<Record<Action, PerArmReason[]>>;
  policy: VerdictPolicyInput;
  policyExitAllowed: boolean;
}

export interface VerdictDecision {
  outcome: VerdictOutcome;
  confidence: ConfidenceCategory;
  selectedAction: Action;
  inspectTarget: Action;
  failingCells: string[];
}

/** A cell's display name: its §6.7 pairing tuple (price first). */
function cellName(cell: ScenarioCell): string {
  return [cell.price, cell.volumeQ, cell.tirLevel, cell.coverage, cell.costLevel, cell.anomalyLevel].join(
    "|",
  );
}

/**
 * WAIT's confidence from the same dominance evidence the REBALANCE words
 * grade: a stress cell where any candidate would beat waiting weakens the
 * no-dominance claim from robust to conditional.
 */
function waitConfidence(stress: ScenarioCell[]): ConfidenceCategory {
  const beaten = stress.some(
    (cell) =>
      cmpDec(cell.delta.REBALANCE, "0") > 0 ||
      cmpDec(cell.delta.REDUCE, "0") > 0 ||
      cmpDec(cell.delta.EXIT, "0") > 0,
  );
  return beaten ? "conditional" : "robust";
}

/**
 * §6.14 verdict rule and precedence over the paired scenario cells. Pure:
 * the policy decision is an input (evaluatePolicy runs upstream), so the
 * verdict is a deterministic function of the cells, per-arm feasibility
 * reasons and the policy state — replayable bit-for-bit.
 */
export function decideVerdict(input: DecideVerdictInput): VerdictDecision {
  const core = input.cells.filter((cell) => cell.core);
  if (core.length === 0) {
    throw new RangeError(
      `decideVerdict requires at least one core cell, got ${input.cells.length} cell(s) with none marked core`,
    );
  }
  const stress = input.cells.filter((cell) => !cell.core);

  // §6.14: REBALANCE requires "no ACTIVE_SHARE_UNSUPPORTED"; evaluatePolicy
  // raises that warning exactly when it blocks, so either signal alone
  // blocks. SINGLE_TOKEN_RANGE_EXPOSURE is warning-only (§6.10) and never
  // caps an action.
  const blocked =
    input.policy.rebalanceBlocked || input.policy.warnings.includes("ACTIVE_SHARE_UNSUPPORTED");

  let outcome: VerdictOutcome;
  let confidence: ConfidenceCategory;
  let failingCells: string[] = [];

  if (blocked) {
    if (input.policyExitAllowed) {
      outcome = "EXIT";
    } else {
      // The arms builder carries the smallest sufficient tested fraction in
      // the REDUCE arm (§6.12/§6.14); the reduction is policy-driven, never
      // a profit claim — hence no dominance confidence.
      outcome = "REDUCE";
    }
    confidence = "not supportable";
  } else if ((input.perArmReasons.REBALANCE?.length ?? 0) > 0) {
    // §6.14: an infeasible REBALANCE arm is removed and the recommendation
    // derives from WAIT/REDUCE/EXIT — all policy-only, and with no breach
    // none may fire, so nothing is recommended.
    outcome = "WAIT";
    confidence = waitConfidence(stress);
  } else {
    const rebalanceCore = core.map((cell) => cell.delta.REBALANCE);
    const minCore = rebalanceCore.reduce((min, delta) => (cmpDec(delta, min) < 0 ? delta : min));
    const maxCore = rebalanceCore.reduce((max, delta) => (cmpDec(delta, max) > 0 ? delta : max));
    const negativeStress = stress.filter((cell) => cmpDec(cell.delta.REBALANCE, "0") < 0);
    if (cmpDec(minCore, "0") > 0) {
      outcome = "REBALANCE";
      if (negativeStress.length > 0) {
        confidence = "conditional";
        failingCells = negativeStress.map(cellName);
      } else {
        confidence = "robust";
      }
    } else if (cmpDec(maxCore, "0") <= 0) {
      outcome = "WAIT";
      confidence = waitConfidence(stress);
    } else {
      // Core signs mixed: no action is provable, and a gate failure this is
      // not — an UNCERTAIN verdict with no recommendation.
      outcome = "UNCERTAIN";
      confidence = "not supportable";
    }
  }

  const selectedAction: Action =
    outcome === "REBALANCE" || outcome === "REDUCE" || outcome === "EXIT" ? outcome : "WAIT";
  const inspectTarget = inspectionSelection({ outcome, selectedAction });
  return { outcome, confidence, selectedAction, inspectTarget, failingCells };
}

/**
 * §6.14 inspection selection (deterministic): the best eligible non-WAIT
 * arm by the same precedence; none → `"EXIT"` (rendered INSPECT_EXIT,
 * explicitly an inspection and never a recommendation).
 */
export function inspectionSelection(verdict: { outcome: VerdictOutcome; selectedAction: Action }): Action {
  return verdict.selectedAction === "WAIT" ? "EXIT" : verdict.selectedAction;
}

/* ─────────────────────────── §4 hash scopes ─────────────────────────── */

export const MODEL_VERSION = "lpverdict-orca-clmm-v1";

/**
 * The `evaluationHash` scope (§4): the normalized pre-inspect inputs plus
 * all scenario outputs (cells and baselines), pinned by model version.
 * The engine must pass exactly the receipt's `inputs` block so replay can
 * re-derive this scope from the stored normalized snapshot.
 */
export function evaluationScope(
  inputs: VerdictReceipt["inputs"],
  cells: ScenarioCell[],
  baselines: Baselines,
): Record<string, JsonValue> {
  return { inputs, cells, baselines, modelVersion: MODEL_VERSION };
}

/**
 * The `verdictHash` scope (§4): the evaluation scope plus the recommended
 * verdict and `selectedAction`. Inspect fields (`inspectTarget`, inspect
 * and request-exit receipts), envelope timestamps and the stored hashes
 * are excluded by construction — inspection never changes `verdictHash`,
 * and a hash never hashes itself.
 */
export function verdictScope(receipt: VerdictReceipt): Record<string, JsonValue> {
  return {
    inputs: receipt.inputs,
    cells: receipt.cells,
    baselines: receipt.baselines,
    modelVersion: receipt.modelVersion,
    outcome: receipt.outcome,
    confidence: receipt.confidence,
    selectedAction: receipt.selectedAction,
  };
}
