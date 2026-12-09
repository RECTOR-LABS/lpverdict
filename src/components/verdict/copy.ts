/**
 * Shared verdict copy: one wording source for strings that more than one
 * verdict surface must not drift on. The reason inside the exclusion note
 * is receipt copy, rendered verbatim (SPEC-FE §6.2 income split; the
 * rewards line discloses the exclusion, never a zero presented as a
 * measured absence).
 */
import type { VerdictOutcome } from "@/schema/receipt";

export const RECEIPT_PLAIN_LINE =
  "This verdict comes with a tamper-evident receipt you can open.";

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
