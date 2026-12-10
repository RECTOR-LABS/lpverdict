/**
 * Shared verdict copy: one wording source for strings that more than one
 * verdict surface must not drift on. The reason inside the exclusion note
 * is receipt copy, rendered verbatim (SPEC-FE §6.2 income split; the
 * rewards line discloses the exclusion, never a zero presented as a
 * measured absence).
 */
import type { Action, PerArmReason, ReceiptWarning, VerdictOutcome } from "@/schema/receipt";

export const RECEIPT_PLAIN_LINE = "This verdict comes with a tamper-evident receipt you can open.";

const OUTCOME_SENTENCES: Record<VerdictOutcome, string> = {
  WAIT: "The evidence says keep the position as it is for now.",
  REBALANCE: "The evidence says moving this position's range beats holding it.",
  REDUCE: "The evidence says shrinking this position beats holding it in full.",
  EXIT: "The evidence says closing this position beats holding it.",
  UNCERTAIN: "The data could not be proven well enough to recommend any action.",
};

/** The reader-first lead sentence, derived from the receipt's typed outcome. */
export function verdictPlainSentence(outcome: VerdictOutcome): string {
  return `${OUTCOME_SENTENCES[outcome]} ${RECEIPT_PLAIN_LINE}`;
}

export function rewardExclusionNote(excluded: string): string {
  return `rewards excluded: ${excluded}`;
}

/* Task 5 arm-card copy: plain sentence leads per arm, plain labels for the
 * arm-state badges, and the SPEC-FE §5 legend sentence behind each code —
 * one wording source shared by the comparison rows and the small multiples.
 */

const ARM_SENTENCES: Record<Action, string> = {
  WAIT: "Keep the position as it is — the baseline every other option is measured against.",
  REBALANCE: "Move this position's range to re-center it, keeping the same width.",
  REDUCE: "Shrink this position to reduce what is at risk.",
  EXIT: "Close the position and hold the proceeds.",
};

export function armPlainSentence(action: Action): string {
  return ARM_SENTENCES[action];
}

const ARM_STATE_PLAIN_LABELS: Record<PerArmReason | ReceiptWarning, string> = {
  REBALANCE_INFEASIBLE_FUNDS: "Removed — fee payer lacks SOL",
  REBALANCE_INFEASIBLE_RESIDUAL: "Removed — no range fits",
  ACTIVE_SHARE_WARNING: "Large share of pool — projections less reliable",
  ACTIVE_SHARE_UNSUPPORTED: "Share too large to project",
  SINGLE_TOKEN_RANGE_EXPOSURE: "Nearly all value in one token",
};

const ARM_STATE_LEGEND_LINES: Record<PerArmReason | ReceiptWarning, string> = {
  REBALANCE_INFEASIBLE_FUNDS:
    "The fee payer lacks SOL for the move — the rebalance arm is removed, not faked.",
  REBALANCE_INFEASIBLE_RESIDUAL:
    "No same-width range fits this inventory without stranding too much value — best attempt shown.",
  ACTIVE_SHARE_WARNING:
    "This position is a large share of the pool's active liquidity, so fee-share projections are less reliable.",
  ACTIVE_SHARE_UNSUPPORTED:
    "This position is a large share of the pool's active liquidity, so fee-share projections are less reliable.",
  SINGLE_TOKEN_RANGE_EXPOSURE:
    "Nearly all value is in one token. Reducing liquidity does not change that; only exiting the range position does — and it leaves the tokens themselves.",
};

export function armStatePlainLabel(code: PerArmReason | ReceiptWarning): string {
  return ARM_STATE_PLAIN_LABELS[code];
}

export function armStateLegendLine(code: PerArmReason | ReceiptWarning): string {
  return ARM_STATE_LEGEND_LINES[code];
}

/* Task 6 heat-strip copy: the plain caption leading the stress heat strip —
 * one wording source shared by the strip (and any future surface that must
 * explain the marks without drifting).
 */
export const HEAT_CAPTION =
  "Each mark is one stress scenario compared with waiting: + means ahead, - means behind, 0 means level; the exact numbers sit in the table below.";
