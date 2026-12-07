"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { TerminalFailureScreen } from "@/components/failures/terminal-failure-screen";
import { Badge } from "@/components/tremor/badge";
import { Button } from "@/components/ui/button";
import { formatDelta, formatValue, type DeltaDirection } from "@/lib/format";
import { useShortcuts, type ShortcutAction } from "@/lib/shortcuts";
import {
  InspectReceiptSchema,
  InspectRejectedSchema,
  TypedFailureSchema,
  type InspectReceipt,
  type InspectRejected,
  type TypedFailure,
  type VerdictReceipt,
} from "@/schema/receipt";

/**
 * The inspection panel (SPEC-FE §1, §6.3, §9; SPEC-UIUX §4 screen 8): one
 * card, physically separate from and visually fenced against the verdict.
 * The button fires the single simulation exactly once per run — the
 * server-selected target as the advisory action — and any terminal outcome
 * (receipt, the 409 typed rejection, the class-(ii) typed failure, an
 * unusable response) is spent: the one-per-run budget is consumed, so only
 * a request the server never received offers a retry. Every outcome renders
 * inline as typed state; the sonner toast frames the mutation, it never
 * carries the result alone. The Task 54 freshness rule applies: a receipt
 * past `freshUntilUtc` disables the control with the "verdict expired:
 * re-verify" note, and the check re-runs while the control sits idle.
 *
 * Register (SPEC-UIUX §1a): terminal austerity — mono ledger rows,
 * tabular-nums, the verbatim disclaimer always on the card, `INSPECT_EXIT`
 * labeled "inspection only: not a recommendation".
 */

type InspectState =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "receipt"; receipt: InspectReceipt }
  | { phase: "rejected"; rejection: InspectRejected }
  | { phase: "failure"; failure: TypedFailure }
  | { phase: "transport" }
  | { phase: "unavailable"; status: number };

const TERMINAL_PHASE: Partial<Record<InspectState["phase"], true>> = {
  receipt: true,
  rejected: true,
  failure: true,
  unavailable: true,
};

const REJECTION_COPY: Record<InspectRejected["code"], string> = {
  INSPECT_ALREADY_RUN: "Already run: the one inspection for this run is spent.",
  INSPECT_TARGET_MISMATCH: "The requested action disagreed with the server-selected target.",
};

/** Same badge grammar as the comparison table's delta column. */
const DELTA_VARIANT: Record<DeltaDirection, "success" | "error" | "neutral"> = {
  success: "success",
  error: "error",
  warning: "error",
  neutral: "neutral",
};

/**
 * Classifies the response into the panel's typed states: 200 receipts and
 * typed failures are evidence (never errors to suppress), the 409 rejections
 * are the spent/mismatch pair, anything else is an unusable response. A
 * payload that matches no schema renders no partial receipt.
 */
async function classifyResponse(response: Response): Promise<InspectState> {
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    return { phase: "unavailable", status: response.status };
  }
  if (response.status === 409) {
    const rejected = InspectRejectedSchema.safeParse(payload);
    return rejected.success
      ? { phase: "rejected", rejection: rejected.data }
      : { phase: "unavailable", status: response.status };
  }
  const receipt = InspectReceiptSchema.safeParse(payload);
  if (receipt.success) return { phase: "receipt", receipt: receipt.data };
  const failure = TypedFailureSchema.safeParse(payload);
  if (failure.success) return { phase: "failure", failure: failure.data };
  return { phase: "unavailable", status: response.status };
}

function ValueRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-sm text-subtle">{label}</span>
      <span className="font-mono text-sm tabular-nums text-foreground">{value}</span>
    </div>
  );
}

function InspectResult({ receipt }: { receipt: InspectReceipt }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
        <ValueRow label="Slot" value={formatValue(String(receipt.slot))} />
        <ValueRow label="Units consumed" value={formatValue(String(receipt.unitsConsumed))} />
        <ValueRow label="Fee" value={formatValue(receipt.feeLamports, "lamports")} />
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="font-mono text-xs text-subtle">Logs</h3>
        <ul className="flex flex-col gap-0.5">
          {receipt.logs.map((line, index) => (
            <li
              key={`${index}-${line}`}
              className="break-all font-mono text-xs text-foreground"
            >
              {line}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="font-mono text-xs text-subtle">Token deltas (raw)</h3>
        {receipt.tokenDeltas.length === 0 ? (
          <p className="text-xs text-subtle">
            log evidence unavailable: fee derived from getFeeForMessage
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {receipt.tokenDeltas.map((delta) => {
              const formatted = formatDelta(delta.deltaRaw);
              return (
                <li
                  key={delta.mint}
                  className="flex flex-wrap items-baseline justify-between gap-2"
                >
                  <span className="break-all font-mono text-xs text-foreground">{delta.mint}</span>
                  <Badge
                    variant={DELTA_VARIANT[formatted.direction]}
                    data-slot="delta-badge"
                    data-direction={formatted.direction}
                    className="font-mono tabular-nums"
                  >
                    {formatted.text}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <p className="break-all font-mono text-xs text-subtle">
        inspectReceiptHash <span className="text-foreground">{receipt.inspectReceiptHash}</span>
      </p>
    </div>
  );
}

export function InspectPanel({ receipt, scenario }: { receipt: VerdictReceipt; scenario?: string }) {
  const [state, setState] = useState<InspectState>({ phase: "idle" });
  const [now, setNow] = useState(() => Date.now());

  const sectionRef = useRef<HTMLElement | null>(null);
  const fireRef = useRef<HTMLButtonElement | null>(null);
  // Mirrors state for synchronous guards: no second POST can start while the
  // first is in flight, and no terminal outcome ever fires again.
  const phaseRef = useRef<InspectState["phase"]>("idle");
  const settledRef = useRef(false);

  // The Task 54 honesty boundary re-checks while the control sits idle: a
  // settled view past its 90-second window flips the control honestly.
  useEffect(() => {
    if (state.phase !== "idle") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state.phase]);
  const expired = !(now <= Date.parse(receipt.freshUntilUtc));

  const revealStateRef = useRef({ phase: state.phase, expired });
  revealStateRef.current = { phase: state.phase, expired };

  // `i` reveals the panel: it scrolls into view and takes focus on its
  // control. Reveal is not fire — the shortcut stays live after the run is
  // spent, when the receipt is what needs reading.
  const reveal = useCallback(() => {
    sectionRef.current?.scrollIntoView({ block: "nearest" });
    const current = revealStateRef.current;
    const target = current.phase === "idle" && !current.expired ? fireRef.current : sectionRef.current;
    target?.focus({ preventScroll: true });
  }, []);

  const shortcuts: ShortcutAction[] = [
    { id: "reveal-inspect", key: "i", label: "Reveal inspect", run: reveal },
  ];
  useShortcuts(shortcuts, [reveal]);

  const fire = useCallback(async () => {
    if (settledRef.current || phaseRef.current === "running") return;
    if (!(Date.now() <= Date.parse(receipt.freshUntilUtc))) {
      toast.info("verdict expired: re-verify");
      return;
    }
    phaseRef.current = "running";
    setState({ phase: "running" });
    const loadingId = toast.loading("Inspecting: simulating the target action");
    let next: InspectState;
    try {
      // The scenario rides the query (the route's fixture-mode seam, the
      // same one the verdict POST uses): the inspection's re-snapshot must
      // read the run's world, not the root fixture world. Live mode has no
      // scenario and ignores the parameter.
      const url =
        scenario === undefined ? "/api/inspect" : `/api/inspect?scenario=${encodeURIComponent(scenario)}`;
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ snapshotId: receipt.snapshotId, action: receipt.inspectTarget }),
      });
      next = await classifyResponse(response);
    } catch {
      // The request never reached the server: the run's budget is unspent,
      // so this is the one outcome that offers a retry.
      next = { phase: "transport" };
    }
    toast.dismiss(loadingId);
    if (TERMINAL_PHASE[next.phase] === true) settledRef.current = true;
    phaseRef.current = next.phase;
    setState(next);
    if (next.phase === "receipt") toast.success("Inspection receipt recorded");
    else if (next.phase === "rejected") toast.error(REJECTION_COPY[next.rejection.code]);
    else if (next.phase === "failure") toast.error(next.failure.code);
    else if (next.phase === "unavailable") toast.error("The inspection response was unusable");
    else toast.error("The inspection request could not be delivered");
  }, [receipt, scenario]);

  const spent =
    state.phase === "receipt" || state.phase === "rejected" || state.phase === "failure";

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label="Inspection (simulation only)"
      data-slot="inspect-panel"
      data-phase={state.phase}
      className="flex flex-col gap-3 rounded-md border border-border-subtle p-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-mono text-sm font-semibold tracking-tight">
          Inspection (simulation only)
        </h2>
        <span className="font-mono text-xs text-subtle">
          target {state.phase === "receipt" ? state.receipt.action : receipt.inspectTarget}
        </span>
      </div>
      {receipt.inspectTarget === "EXIT" ? (
        <p className="text-xs text-subtle">inspection only: not a recommendation</p>
      ) : null}
      <p className="text-xs text-subtle">
        Simulated only. Nothing was sent on-chain. Inspection does not prove execution, landing,
        or profitability.
      </p>

      {state.phase === "receipt" ? <InspectResult receipt={state.receipt} /> : null}

      {state.phase === "rejected" ? (
        <div
          data-slot="inspect-rejected"
          role="status"
          className="flex flex-col gap-1 rounded-md border border-border-subtle p-3"
        >
          <p className="font-mono text-xs text-foreground">{state.rejection.code}</p>
          <p className="text-sm text-subtle">{REJECTION_COPY[state.rejection.code]}</p>
          {state.rejection.expected !== undefined ? (
            <p className="text-xs text-subtle">
              expected <span className="font-mono text-foreground">{state.rejection.expected}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {state.phase === "failure" ? <TerminalFailureScreen failure={state.failure} /> : null}

      {state.phase === "transport" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-subtle">The inspection request could not be delivered.</p>
          <Button onClick={() => void fire()}>Retry inspection</Button>
        </div>
      ) : null}

      {state.phase === "unavailable" ? (
        <p className="text-sm text-subtle">Inspection unavailable (HTTP {state.status}).</p>
      ) : null}

      {spent ? (
        <p data-slot="inspect-spent" className="text-xs text-subtle">
          inspection spent: one simulation per run
        </p>
      ) : null}

      {state.phase === "transport" ? null : (
        <div className="flex flex-wrap items-center gap-3">
          {expired ? (
            <>
              <Button ref={fireRef} disabled>
                Inspect {receipt.inspectTarget}
              </Button>
              <span data-slot="inspect-expired" className="text-xs text-subtle">
                verdict expired: re-verify
              </span>
            </>
          ) : (
            <Button ref={fireRef} disabled={state.phase !== "idle"} onClick={() => void fire()}>
              {state.phase === "running" ? "Inspecting…" : `Inspect ${receipt.inspectTarget}`}
            </Button>
          )}
          {spent ? null : (
            <span className="text-xs text-subtle">
              One simulation for this run; the server selects the target.
            </span>
          )}
        </div>
      )}
    </section>
  );
}
