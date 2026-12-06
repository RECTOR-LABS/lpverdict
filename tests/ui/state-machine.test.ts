import { describe, expect, it } from "vitest";

import { initialPipelineState, pipelineReducer } from "@/lib/state-machine";
import type { VerdictResponse } from "@/schema/receipt";

import { makeReceipt } from "./helpers/receipt";

const receiptResponse: VerdictResponse = { class: "receipt", receipt: makeReceipt() };
const secondReceiptResponse: VerdictResponse = {
  class: "receipt",
  receipt: makeReceipt({ snapshotId: "snap-2" }),
};
const typedFailureResponse: VerdictResponse = {
  class: "typed_failure",
  failure: {
    code: "INSUFFICIENT_HISTORY",
    measured: "0.6",
    threshold: "0.9",
    next: "widen the returned-history window and re-run",
  },
};
const rejectionResponse: VerdictResponse = { class: "rejection", reason: "NON_ORCA_POSITION" };

describe("pipeline state machine (SPEC-FE §2/§3)", () => {
  it("starts at input for a fresh run and at running for a replay fetch", () => {
    expect(initialPipelineState("input")).toEqual({ phase: "input" });
    expect(initialPipelineState("running")).toEqual({ phase: "running" });
  });

  it("advances to verdict on a receipt response", () => {
    const state = pipelineReducer(initialPipelineState("input"), {
      type: "response",
      payload: receiptResponse,
    });
    expect(state).toEqual({ phase: "verdict", receipt: receiptResponse.receipt });
  });

  it("routes a typed failure to the failure state and no verdict state is reachable from it", () => {
    const state = pipelineReducer(initialPipelineState("input"), {
      type: "response",
      payload: typedFailureResponse,
    });
    expect(state).toEqual({ phase: "failure", failure: typedFailureResponse.failure });
    // A late receipt response cannot turn a typed failure into a verdict.
    const after = pipelineReducer(state, { type: "response", payload: receiptResponse });
    expect(after).toBe(state);
  });

  it("routes a rejection to the input-stage rejection state", () => {
    const state = pipelineReducer(initialPipelineState("input"), {
      type: "response",
      payload: rejectionResponse,
    });
    expect(state).toEqual({ phase: "rejection", reason: "NON_ORCA_POSITION" });
    const after = pipelineReducer(state, { type: "response", payload: receiptResponse });
    expect(after).toBe(state);
  });

  it("enters the transport-error state carrying retryAfter", () => {
    let state = pipelineReducer(initialPipelineState("running"), {
      type: "transport-error",
      retryAfter: 30,
    });
    expect(state).toEqual({ phase: "transport-error", retryAfter: 30 });
    // Without a Retry-After header the state carries no delay.
    state = pipelineReducer(initialPipelineState("input"), { type: "transport-error" });
    expect(state).toEqual({ phase: "transport-error" });
  });

  it("accepts a retried response from the transport-error state", () => {
    let state = pipelineReducer(initialPipelineState("input"), { type: "transport-error" });
    state = pipelineReducer(state, { type: "response", payload: receiptResponse });
    expect(state).toEqual({ phase: "verdict", receipt: receiptResponse.receipt });
  });

  it("updates the carried retryAfter when a retry fails again", () => {
    let state = pipelineReducer(initialPipelineState("input"), {
      type: "transport-error",
      retryAfter: 30,
    });
    state = pipelineReducer(state, { type: "transport-error", retryAfter: 5 });
    expect(state).toEqual({ phase: "transport-error", retryAfter: 5 });
  });

  it("resets cleanly to input from every state", () => {
    const reached: ReturnType<typeof pipelineReducer>[] = [
      pipelineReducer(initialPipelineState("input"), { type: "response", payload: receiptResponse }),
      pipelineReducer(initialPipelineState("input"), { type: "response", payload: typedFailureResponse }),
      pipelineReducer(initialPipelineState("input"), { type: "response", payload: rejectionResponse }),
      pipelineReducer(initialPipelineState("running"), { type: "transport-error" }),
      initialPipelineState("running"),
    ];
    for (const state of reached) {
      expect(pipelineReducer(state, { type: "reset" })).toEqual({ phase: "input" });
    }
  });

  it("does not double-transition when a response is dispatched twice", () => {
    let state = pipelineReducer(initialPipelineState("running"), {
      type: "response",
      payload: receiptResponse,
    });
    const second = pipelineReducer(state, { type: "response", payload: secondReceiptResponse });
    expect(second).toBe(state);
    // Same from a fresh run that already reached a verdict.
    state = pipelineReducer(initialPipelineState("input"), { type: "response", payload: receiptResponse });
    expect(pipelineReducer(state, { type: "response", payload: receiptResponse })).toBe(state);
    // A transport failure cannot displace a verdict already on screen.
    expect(pipelineReducer(state, { type: "transport-error", retryAfter: 10 })).toBe(state);
  });
});
