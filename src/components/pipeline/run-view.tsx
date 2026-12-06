"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  initialPipelineState,
  pipelineReducer,
  type PipelineEvent,
  type PipelineState,
  type PipelineStartPhase,
} from "@/lib/state-machine";
import { parseVerdictResponse } from "@/schema/receipt";

import { PipelineView, type RunOverrides } from "./pipeline-view";
import { StageSkeleton } from "./stage-skeleton";
import { TransportErrorPanel } from "./transport-error-panel";

/**
 * The run view (SPEC-FE §2–§5): one blocking `POST /api/verdict` per run —
 * or the replay fetch for `/run/{snapshotId}` — dispatched into the §3 state
 * machine. While a run is in flight the view renders the indeterminate stage
 * skeleton with elapsed time against the bounded 90s deadline; the server's
 * stage breadcrumbs render only after the receipt, from its manifest. A
 * transport failure renders the retry panel (429/5xx/network only, honoring
 * `Retry-After`); a typed failure or rejection is a result and renders as
 * its own screen, never as something to retry away.
 *
 * The page parses the URL into props so the machine stays testable without
 * router mocks: `snapshotId` for replay, `demo`/`positionMint`/`scenario`
 * from the query for a fresh run.
 */

export type RunViewProps = {
  snapshotId?: string;
  demo?: boolean;
  positionMint?: string;
  scenario?: string;
};

type RunBody = {
  demo?: true;
  positionMint?: string;
  overrides?: RunOverrides;
};

/** The retry policy is transport-only: 429, 5xx, and network failures. */
function isRetryableStatus(status: number | null): boolean {
  return status === null || status === 429 || status >= 500;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number.parseInt(header, 10);
  return Number.isNaN(seconds) || seconds < 0 ? undefined : seconds;
}

/**
 * Maps one HTTP response onto a pipeline event: non-ok transport status →
 * `transport-error` (with the server's Retry-After), a 200 body that is not
 * a parseable `VerdictResponse` → `transport-error` too (a malformed payload
 * is a transport problem, never a fabricated result).
 */
async function responseToEvent(response: Response): Promise<PipelineEvent> {
  if (!response.ok) {
    const retryAfter = parseRetryAfter(response.headers.get("Retry-After"));
    return { type: "transport-error", ...(retryAfter === undefined ? {} : { retryAfter }) };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { type: "transport-error" };
  }
  try {
    return { type: "response", payload: parseVerdictResponse(payload) };
  } catch {
    return { type: "transport-error" };
  }
}

export function RunView({ snapshotId, demo = false, positionMint, scenario }: RunViewProps) {
  const startPhase: PipelineStartPhase =
    snapshotId !== undefined || demo || positionMint !== undefined ? "running" : "input";
  const [state, setState] = useState<PipelineState>(() => initialPipelineState(startPhase));
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const runIdRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const lastRunRef = useRef<{ kind: "post" | "replay"; snapshotId?: string; body?: RunBody } | null>(
    null,
  );
  const failureRef = useRef<{ retryable: boolean; message: string }>({ retryable: true, message: "" });

  const beginRun = useCallback(() => {
    runIdRef.current += 1;
    startedAtRef.current = Date.now();
    setElapsedSeconds(0);
    setState(initialPipelineState("running"));
    return runIdRef.current;
  }, []);

  /** Applies an event only if the run that produced it is still current. */
  const settle = useCallback((runId: number, event: PipelineEvent) => {
    if (runIdRef.current !== runId) return;
    setState((current) => pipelineReducer(current, event));
  }, []);

  const runPost = useCallback(
    async (body: RunBody) => {
      lastRunRef.current = { kind: "post", body };
      const runId = beginRun();
      try {
        const query = scenario ? `?scenario=${encodeURIComponent(scenario)}` : "";
        const response = await fetch(`/api/verdict${query}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const event = await responseToEvent(response);
        if (event.type === "transport-error") {
          failureRef.current = {
            // The retry policy is transport-only: a 4xx (bad body, unknown
            // scenario) cannot succeed on re-post, so it offers no retry.
            retryable: isRetryableStatus(response.status),
            message:
              response.status >= 400 && response.status < 500 && response.status !== 429
                ? "The request was rejected before the pipeline ran."
                : "The verdict service could not complete the run.",
          };
        }
        settle(runId, event);
      } catch {
        failureRef.current = { retryable: true, message: "The request could not be delivered." };
        settle(runId, { type: "transport-error" });
      }
    },
    [beginRun, scenario, settle],
  );

  const runReplay = useCallback(
    async (replayId: string) => {
      lastRunRef.current = { kind: "replay", snapshotId: replayId };
      const runId = beginRun();
      try {
        const response = await fetch(`/api/verdict/${encodeURIComponent(replayId)}`, {
          headers: { accept: "application/json" },
        });
        const event = await responseToEvent(response);
        if (event.type === "transport-error") {
          failureRef.current = {
            retryable: isRetryableStatus(response.status),
            message:
              response.status === 404
                ? "No stored receipt exists for this snapshot id."
                : "The stored receipt could not be fetched.",
          };
        }
        settle(runId, event);
      } catch {
        failureRef.current = { retryable: true, message: "The request could not be delivered." };
        settle(runId, { type: "transport-error" });
      }
    },
    [beginRun, settle],
  );

  // Replay: one fetch on mount for /run/{snapshotId}. The started flag keeps
  // StrictMode's dev double-invoke from running the pipeline twice (the
  // runId guard hides it client-side; the server would still spend quota).
  const startedRef = useRef(false);
  const replaySnapshotId = snapshotId;
  useEffect(() => {
    if (replaySnapshotId === undefined || startedRef.current) return;
    startedRef.current = true;
    void runReplay(replaySnapshotId);
  }, [replaySnapshotId, runReplay]);

  // A hand-off from the landing URL (?demo=1 / ?positionMint=…) starts the
  // run on mount — the landing only navigates; this view performs every
  // POST. Guarded by primitives (one run per mount; further runs only
  // through the re-run control, a retry, or the input stage), and by the
  // same StrictMode flag.
  const autoStarts = !snapshotId && (demo || positionMint !== undefined);
  useEffect(() => {
    if (!autoStarts || startedRef.current) return;
    startedRef.current = true;
    void runPost(demo ? { demo: true } : { positionMint });
  }, [autoStarts, demo, positionMint, runPost]);

  // Presentation-only elapsed clock for the skeleton (never a phase transition).
  useEffect(() => {
    if (state.phase !== "running" || startedAtRef.current === null) return;
    const timer = setInterval(() => {
      if (startedAtRef.current !== null) {
        setElapsedSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [state.phase]);

  const retry = useCallback(() => {
    const last = lastRunRef.current;
    if (last === null) return;
    if (last.kind === "replay" && last.snapshotId) void runReplay(last.snapshotId);
    if (last.kind === "post" && last.body) void runPost(last.body);
  }, [runPost, runReplay]);

  if (state.phase === "running") {
    return <StageSkeleton elapsedSeconds={elapsedSeconds} />;
  }

  if (state.phase === "transport-error") {
    return (
      <TransportErrorPanel
        message={failureRef.current.message || "The request could not be delivered."}
        retryable={failureRef.current.retryable}
        retryAfter={state.retryAfter}
        onRetry={retry}
      />
    );
  }

  if (state.phase === "verdict" || state.phase === "failure") {
    return (
      <PipelineView
        state={state}
        // The run kind, not the URL: a fresh POST from the replay view's
        // input stage must render as a fresh run (banner off, re-run on).
        replay={lastRunRef.current?.kind === "replay"}
        onRerun={(overrides) => {
          const base = lastRunRef.current?.body ?? {};
          void runPost({ ...base, ...(Object.keys(overrides).length === 0 ? {} : { overrides }) });
        }}
        onReset={() => setState(initialPipelineState("input"))}
      />
    );
  }

  // Input stage (SPEC-FE §3): the mint entry, the demo path one click away,
  // and class-(i) rejections rendered in-stage (placeholder until Task 47).
  return (
    <section aria-label="Position input" className="flex flex-col gap-4">
      <form
        aria-label="Position mint entry"
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const mint = String(data.get("positionMint") ?? "").trim();
          if (mint !== "") void runPost({ positionMint: mint });
        }}
      >
        <label htmlFor="run-position-mint" className="text-sm font-medium">
          Position mint
        </label>
        <div className="flex items-center gap-2">
          <Input
            id="run-position-mint"
            name="positionMint"
            type="text"
            required
            autoComplete="off"
            spellCheck={false}
            placeholder="Base58 position mint"
            className="font-mono"
          />
          <Button type="submit">Get verdict</Button>
        </div>
      </form>
      <div>
        <Button variant="outline" onClick={() => void runPost({ demo: true })}>
          Load the deterministic demo candidate
        </Button>
      </div>
      {state.phase === "rejection" ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-md border border-border bg-card p-4"
        >
          <h2 className="font-mono text-sm font-semibold tracking-tight">
            Import rejected: {state.reason}
          </h2>
          <p className="text-sm text-subtle">
            This input was rejected before the pipeline ran; no verdict was produced. The full
            rejection screen explains the protocol rule and what a valid input looks like.
          </p>
        </div>
      ) : null}
    </section>
  );
}
