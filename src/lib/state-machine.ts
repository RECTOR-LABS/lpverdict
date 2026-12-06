import type {
  ImportRejectionReason,
  TypedFailure,
  VerdictReceipt,
  VerdictResponse,
} from "@/schema/receipt";

/**
 * The pipeline state machine (SPEC-FE §3). Every phase transition is driven
 * by taxonomy state — a `VerdictResponse` class or a transport failure —
 * never by timers: the elapsed-time display counts presentation-only, and
 * no timer ever moves the machine. A run is one of the three §8 classes or
 * a transport error; nothing else exists.
 */

/** SPEC-FE §3's stage order — the skeleton renders it while a run is in flight. */
export const PIPELINE_STAGES = [
  "input",
  "preflight",
  "snapshot",
  "gates",
  "economics",
  "verdict",
  "inspect",
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

/** The bounded snapshot-loop deadline the skeleton counts against (SPEC-BE §5). */
export const RUN_DEADLINE_SECONDS = 90;

/**
 * `verdict`/`failure`/`rejection` are terminal: a settled run is final, so a
 * duplicate or late response can never re-enter or displace it. Only `reset`
 * leaves a terminal phase.
 */
export type PipelineState =
  | { phase: "input" }
  | { phase: "running" }
  | { phase: "verdict"; receipt: VerdictReceipt }
  | { phase: "failure"; failure: TypedFailure }
  | { phase: "rejection"; reason: ImportRejectionReason }
  | { phase: "transport-error"; retryAfter?: number };

export type PipelineEvent =
  | { type: "response"; payload: VerdictResponse }
  | { type: "transport-error"; retryAfter?: number }
  | { type: "reset" };

/** A fresh run starts at `input`; a replay fetch starts at `running`. */
export type PipelineStartPhase = "input" | "running";

export function initialPipelineState(start: PipelineStartPhase): PipelineState {
  return { phase: start };
}

/** Routes one taxonomy response to its phase — the strict-gate rule in miniature: a class (ii) failure lands on `failure`, never on `verdict`. */
function stateForResponse(payload: VerdictResponse): PipelineState {
  switch (payload.class) {
    case "receipt":
      return { phase: "verdict", receipt: payload.receipt };
    case "typed_failure":
      return { phase: "failure", failure: payload.failure };
    case "rejection":
      return { phase: "rejection", reason: payload.reason };
  }
}

function isSettled(state: PipelineState): boolean {
  return (
    state.phase === "verdict" || state.phase === "failure" || state.phase === "rejection"
  );
}

export function pipelineReducer(state: PipelineState, event: PipelineEvent): PipelineState {
  switch (event.type) {
    case "reset":
      return initialPipelineState("input");
    case "response": {
      if (isSettled(state)) return state;
      return stateForResponse(event.payload);
    }
    case "transport-error": {
      // A transport problem is never a result: it cannot displace one either.
      if (isSettled(state)) return state;
      const { retryAfter } = event;
      return retryAfter === undefined
        ? { phase: "transport-error" }
        : { phase: "transport-error", retryAfter };
    }
  }
}
