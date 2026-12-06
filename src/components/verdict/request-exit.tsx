"use client";

import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useShortcuts, type ShortcutAction } from "@/lib/shortcuts";
import { RequestExitReceiptSchema, type RequestExitReceipt } from "@/schema/receipt";

/**
 * The non-demo request-EXIT flow (SPEC-FE §9, SPEC-UIUX Flow D): rendered
 * only when `NEXT_PUBLIC_ENABLE_REQUEST_EXIT === "1"`, read at render so the
 * flag-unset builds of every deployed environment render nothing at all —
 * the control is absent from the tree, never disabled. The flow is explicit,
 * separate and confirmation-gated: the request arms through a sonner
 * undo-toast with an explicit Undo button and a document-level Cmd/Ctrl+Z
 * binding, and the POST fires only when the toast lifetime elapses without
 * an undo — so the destructive step is genuinely reversible: undone means
 * nothing was sent. The stored receipt attests with its own
 * `requestExitReceiptHash` and states that it changed no verdict hash.
 */

const UNDO_WINDOW_MS = 6000;

type ExitState =
  | { phase: "idle"; error?: string }
  | { phase: "confirming" }
  | { phase: "armed" }
  | { phase: "recording" }
  | { phase: "recorded"; receipt: RequestExitReceipt };

export function RequestExit({
  snapshotId,
  verdictHash,
}: {
  snapshotId: string;
  verdictHash: string;
}) {
  const enabled = process.env.NEXT_PUBLIC_ENABLE_REQUEST_EXIT === "1";
  const [state, setState] = useState<ExitState>({ phase: "idle" });
  const armedRef = useRef<{
    toastId: string | number;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);

  const disarm = useCallback(() => {
    const armed = armedRef.current;
    if (armed === null) return;
    armedRef.current = null;
    clearTimeout(armed.timer);
    toast.dismiss(armed.toastId);
  }, []);

  const undo = useCallback(() => {
    if (armedRef.current === null) return;
    disarm();
    toast.info("EXIT request cancelled: nothing was recorded.");
    setState({ phase: "idle" });
  }, [disarm]);

  const fire = useCallback(async () => {
    armedRef.current = null;
    setState({ phase: "recording" });
    const loadingId = toast.loading("Recording EXIT request");
    try {
      const response = await fetch("/api/request-exit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ snapshotId }),
      });
      const parsed = RequestExitReceiptSchema.safeParse(await response.json());
      toast.dismiss(loadingId);
      if (!response.ok || !parsed.success) {
        toast.error("The request could not be recorded.");
        setState({
          phase: "idle",
          error: "The request could not be recorded. Nothing was recorded for this run.",
        });
        return;
      }
      toast.success("EXIT request recorded");
      setState({ phase: "recorded", receipt: parsed.data });
    } catch {
      toast.dismiss(loadingId);
      toast.error("The request could not be delivered.");
      setState({
        phase: "idle",
        error: "The request could not be delivered. Nothing was recorded for this run.",
      });
    }
  }, [snapshotId]);

  const arm = useCallback(() => {
    setState({ phase: "armed" });
    const toastId = toast("EXIT request armed", {
      description:
        "Undo cancels before anything is recorded; the request records when this notice clears.",
      duration: UNDO_WINDOW_MS,
      action: { label: "Undo", onClick: undo },
    });
    armedRef.current = { toastId, timer: setTimeout(() => void fire(), UNDO_WINDOW_MS) };
  }, [fire, undo]);

  const undoShortcuts: ShortcutAction[] =
    state.phase === "armed"
      ? [{ id: "request-exit-undo", key: "mod+z", label: "Undo EXIT request", run: undo }]
      : [];
  useShortcuts(undoShortcuts, [state.phase, undo]);

  if (!enabled) return null;

  return (
    <section
      tabIndex={-1}
      aria-label="Request EXIT"
      data-slot="request-exit"
      className="flex flex-col gap-3 rounded-md border border-border-subtle p-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <h2 className="font-mono text-sm font-semibold tracking-tight">Request EXIT</h2>
      <p className="text-xs text-subtle">
        A separate, explicit request to exit this position. It records an acknowledgment with its
        own receipt hash and changes no verdict: the verdict and its hash stand unchanged.
      </p>
      {state.phase === "recorded" ? (
        <div className="flex flex-col gap-1">
          <p className="break-all font-mono text-xs text-subtle">
            requestExitReceiptHash{" "}
            <span className="text-foreground">{state.receipt.requestExitReceiptHash}</span>
          </p>
          <p className="font-mono text-xs text-subtle tabular-nums">
            recorded {state.receipt.createdAtUtc}
          </p>
          <p className="break-all text-xs text-subtle">
            changed no verdict hash: <span className="font-mono text-foreground">{verdictHash}</span>
          </p>
        </div>
      ) : state.phase === "confirming" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-subtle">Record an EXIT request for this snapshot?</p>
          <Button onClick={arm}>Confirm request</Button>
          <Button variant="outline" onClick={() => setState({ phase: "idle" })}>
            Cancel
          </Button>
        </div>
      ) : state.phase === "armed" || state.phase === "recording" ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled>
            {state.phase === "armed" ? "Undo window open…" : "Recording…"}
          </Button>
          {state.phase === "armed" ? (
            <span className="text-xs text-subtle">Undo rewinds before anything is sent.</span>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => setState({ phase: "confirming" })}>Request EXIT</Button>
          {state.error !== undefined ? <p className="text-sm text-subtle">{state.error}</p> : null}
        </div>
      )}
    </section>
  );
}
