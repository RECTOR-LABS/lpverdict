"use client";

import { OctagonAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { formatValue } from "@/lib/format";
import type { TypedFailure } from "@/schema/receipt";

/**
 * The terminal-failure screen (SPEC-UIUX §4 screen 4, SPEC-FE §5.2): one
 * screen per taxonomy class-(ii) code — the gate, the measured value vs its
 * threshold from the receipt fields, and the receipt's `next` step. Every
 * value on screen is a receipt field; nothing here is a recommendation or a
 * retry control. `UNCERTAIN` never renders here (a verdict outcome, on the
 * verdict screen); `STALE_RPC_RETRY`/`SNAPSHOT_CHANGED` have no screen —
 * internal loop states, shown by the pipeline view as loop progress.
 *
 * Register (SPEC-UIUX §1a): the destructive accent is reserved for this
 * failure class — neutral ink everywhere else.
 */

export function TerminalFailureScreen({ failure }: { failure: TypedFailure }) {
  const { code, measured, threshold, next } = failure;
  return (
    <Alert variant="destructive" data-screen="terminal-failure">
      <OctagonAlert />
      <AlertTitle className="tracking-tight">
        Terminal gate failure: <span className="font-mono">{code}</span>
      </AlertTitle>
      <AlertDescription>
        <div className="flex flex-col gap-1.5">
          {measured !== undefined ? (
            <p className="font-mono tabular-nums" data-slot="failure-measured">
              measured {formatValue(measured)}
              {threshold !== undefined ? <> vs threshold {formatValue(threshold)}</> : null}
            </p>
          ) : null}
          <p data-slot="failure-next">{next}</p>
        </div>
      </AlertDescription>
    </Alert>
  );
}
