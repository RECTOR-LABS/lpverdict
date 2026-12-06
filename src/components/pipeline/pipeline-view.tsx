"use client";

import Link from "next/link";
import { useState } from "react";

import { CgAttribution } from "@/components/attribution";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatValue } from "@/lib/format";
import type { PipelineState } from "@/lib/state-machine";
import type { VerdictReceipt } from "@/schema/receipt";

/**
 * The settled-run view (SPEC-FE §2–§5): the receipt branch renders the
 * source-manifest breadcrumbs — the transparency record, shown only after
 * the response (plan decision: server-side breadcrumbs are not observable
 * over the frozen §8 contract) — plus one labeled neutral placeholder per
 * verdict section; producer tasks (47–55) mount their components into this
 * table. The failure branch is a placeholder for the Task 47 terminal-failure
 * screens. Nothing here fabricates data: every rendered value is a receipt
 * field.
 */

export type RunOverrides = {
  volumeQ?: "0.25" | "0.50" | "0.75";
  costLevel?: "low" | "base" | "high";
};

type SettledState = Extract<PipelineState, { phase: "verdict" | "failure" }>;

/** One neutral placeholder card per verdict section the later tasks mount into. */
const RECEIPT_SECTIONS = [
  "Current economics",
  "Scenario economics",
  "Verdict",
  "Comparison",
  "Inspection",
] as const;

function ManifestBreadcrumbs({ manifest }: { manifest: VerdictReceipt["manifest"] }) {
  return (
    <section
      aria-label="Source manifest"
      className="flex flex-col gap-3 rounded-md border border-border-subtle p-4"
    >
      <h2 className="font-mono text-sm font-semibold tracking-tight">Source manifest</h2>
      <div className="flex flex-col gap-2">
        <h3 className="text-xs text-subtle">RPC reads</h3>
        <ul className="flex flex-col gap-1">
          {manifest.rpcReads.map((read) => (
            <li key={`${read.method}-${read.contextSlot}`} className="flex gap-2 font-mono text-xs">
              <span className="text-foreground">{read.method}</span>
              <span className="text-subtle">slot</span>
              <span className="tabular-nums text-foreground">{read.contextSlot}</span>
              <span className="text-subtle">{read.fetchedAtUtc}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="text-xs text-subtle">Endpoints</h3>
        <ul className="flex flex-col gap-1">
          {manifest.endpoints.map((endpoint) => (
            <li key={`${endpoint.endpoint}-${endpoint.fetchedAtUtc}`} className="flex gap-2 font-mono text-xs">
              <span className="text-foreground">{endpoint.endpoint}</span>
              <span className="text-subtle">{endpoint.fetchedAtUtc}</span>
            </li>
          ))}
        </ul>
      </div>
      {manifest.quota.startRemaining !== null && manifest.quota.endRemaining !== null ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs text-subtle">CoinGecko quota</h3>
          <p className="font-mono text-xs tabular-nums">
            {formatValue(manifest.quota.startRemaining)} → {formatValue(manifest.quota.endRemaining)}{" "}
            remaining
          </p>
        </div>
      ) : null}
      <CgAttribution />
    </section>
  );
}

function ReRunControls({ onRerun }: { onRerun: (overrides: RunOverrides) => void }) {
  const [volumeQ, setVolumeQ] = useState<RunOverrides["volumeQ"] | "">("");
  const [costLevel, setCostLevel] = useState<RunOverrides["costLevel"] | "">("");
  const submit = () => {
    onRerun({
      ...(volumeQ ? { volumeQ } : {}),
      ...(costLevel ? { costLevel } : {}),
    });
  };
  return (
    <section
      aria-label="Re-run with overrides"
      className="flex flex-col gap-3 rounded-md border border-border-subtle p-4"
    >
      <h2 className="font-mono text-sm font-semibold tracking-tight">Change one assumption</h2>
      <p className="text-xs text-subtle">
        Re-runs the same input with an override; a changed assumption yields a new verdict hash.
      </p>
      {/*
        Controlled selects: unset options are omitted from the re-run body,
        so the POST carries only the assumptions actually chosen.
      */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:gap-4">
        <div className="flex flex-col gap-1">
          <label htmlFor="rerun-volume-q" className="text-sm font-medium">
            Volume quantile
          </label>
          <select
            id="rerun-volume-q"
            data-slot="rerun-volume-q"
            value={volumeQ}
            onChange={(event) => setVolumeQ(event.target.value as RunOverrides["volumeQ"] | "")}
            className="h-9 rounded-md border border-input bg-transparent px-3 font-mono text-sm"
          >
            <option value="">as run</option>
            <option value="0.25">q25</option>
            <option value="0.50">q50</option>
            <option value="0.75">q75</option>
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="rerun-cost-level" className="text-sm font-medium">
            Cost level
          </label>
          <select
            id="rerun-cost-level"
            data-slot="rerun-cost-level"
            value={costLevel}
            onChange={(event) => setCostLevel(event.target.value as RunOverrides["costLevel"] | "")}
            className="h-9 rounded-md border border-input bg-transparent px-3 font-mono text-sm"
          >
            <option value="">as run</option>
            <option value="low">low</option>
            <option value="base">base</option>
            <option value="high">high</option>
          </select>
        </div>
        <Button onClick={submit}>Re-run</Button>
      </div>
    </section>
  );
}

export function PipelineView({
  state,
  replay,
  onRerun,
  onReset,
}: {
  state: SettledState;
  replay: boolean;
  onRerun: (overrides: RunOverrides) => void;
  onReset: () => void;
}) {
  if (state.phase === "failure") {
    // Placeholder for the Task 47 terminal-failure screens: the typed facts,
    // nothing that could read as a verdict.
    return (
      <section
        aria-label="Terminal gate failure"
        className="flex flex-col gap-2 rounded-md border border-border bg-card p-4"
      >
        <h2 className="font-mono text-sm font-semibold tracking-tight">
          Terminal gate failure: {state.failure.code}
        </h2>
        {state.failure.measured !== undefined ? (
          <p className="text-sm">
            measured <span className="font-mono tabular-nums">{state.failure.measured}</span>
            {state.failure.threshold !== undefined ? (
              <>
                {" "}
                vs threshold <span className="font-mono tabular-nums">{state.failure.threshold}</span>
              </>
            ) : null}
          </p>
        ) : null}
        <p className="text-sm text-subtle">{state.failure.next}</p>
      </section>
    );
  }

  const { receipt } = state;
  return (
    <div className="flex flex-col gap-6">
      {replay ? (
        <p
          data-slot="replay-banner"
          className="rounded-md border border-border-subtle px-3 py-2 text-xs text-subtle"
        >
          Replay: the stored receipt for {receipt.snapshotId}; hashes re-derived from the stored
          snapshot.
        </p>
      ) : null}
      <ManifestBreadcrumbs manifest={receipt.manifest} />
      {RECEIPT_SECTIONS.map((section) => (
        <Card key={section} data-slot={`placeholder-${section.toLowerCase().replace(" ", "-")}`}>
          <CardHeader>
            <CardTitle>{section}</CardTitle>
            <CardDescription>
              Not rendered yet: this section mounts with the verdict build; no data is fabricated.
            </CardDescription>
          </CardHeader>
        </Card>
      ))}
      {/* A replay has no input of its own to re-post; re-runs start from /run. */}
      {replay ? null : <ReRunControls onRerun={onRerun} />}
      <aside aria-label="Evidence" className="text-sm">
        <Link
          href={`/evidence/${receipt.snapshotId}`}
          className="underline decoration-border-subtle underline-offset-2 transition-colors duration-150 ease-out-expo hover:text-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Source evidence for this run
        </Link>
      </aside>
      <div className="text-sm">
        <Button variant="outline" onClick={onReset}>
          Start a new run
        </Button>
      </div>
    </div>
  );
}
