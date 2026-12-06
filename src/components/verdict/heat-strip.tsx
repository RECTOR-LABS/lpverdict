"use client";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDelta, type DeltaDirection } from "@/lib/format";
import type { Action, ScenarioCell } from "@/schema/receipt";

/**
 * The stress heat strip (SPEC-FE §6.2, §7): every non-core stress cell of
 * the receipt renders as one compact signed mark per delta arm, divergence
 * coded with non-color redundancy (the sign glyph rides on every mark and
 * every text-table value). Behind the strip sits the complete text table:
 * one row per stress cell, named by its pairing tuple, with the full Δ
 * value per arm. The receipt's named failing cells (the conditional
 * REBALANCE stress failures) list below it. Render-only: marks, counts and
 * names classify receipt deltas the way the price chart classifies minute
 * statuses; no verdict, scenario or hash math happens here.
 */

/** The arms that carry a Δ vs WAIT; WAIT is the anchor and has none. */
const DELTA_ARMS: Exclude<Action, "WAIT">[] = ["REBALANCE", "REDUCE", "EXIT"];

const GLYPH: Record<DeltaDirection, string> = {
  success: "+",
  error: "-",
  warning: "-",
  neutral: "0",
};

const HEAT_MARK: Record<DeltaDirection, string> = {
  success: "bg-tint-success text-tint-success-label",
  error: "bg-tint-error text-tint-error-label",
  warning: "bg-tint-warning text-tint-warning-label",
  neutral: "bg-tint-neutral text-tint-neutral-label",
};

const HEAT_TEXT: Record<DeltaDirection, string> = {
  success: "text-tint-success-label",
  error: "text-tint-error-label",
  warning: "text-tint-warning-label",
  neutral: "text-tint-neutral-label",
};

/**
 * A stress cell's display name: its §6.7 pairing tuple, price first, the
 * exact shape the receipt's `failingCells` names (the engine's cell name;
 * duplicated here because the client imports no economics kernel code).
 */
function cellName(cell: ScenarioCell): string {
  return [cell.price, cell.volumeQ, cell.tirLevel, cell.coverage, cell.costLevel, cell.anomalyLevel].join("|");
}

function SignCounts({ cells }: { cells: ScenarioCell[] }) {
  const lines = DELTA_ARMS.map((arm) => {
    let above = 0;
    let below = 0;
    let parity = 0;
    for (const cell of cells) {
      const { direction } = formatDelta(cell.delta[arm]);
      if (direction === "success") above += 1;
      else if (direction === "error") below += 1;
      else parity += 1;
    }
    return `${arm} ${above} above, ${below} below, ${parity} at parity`;
  });
  return (
    <p data-slot="heat-counts" className="text-xs text-subtle">
      {lines.join("; ")}
    </p>
  );
}

function FailingCells({ names }: { names: string[] }) {
  return (
    <section aria-label="Failing stress cells" data-slot="failing-stress-cells" className="flex flex-col gap-1">
      <h4 className="font-mono text-sm font-semibold tracking-tight">Failing stress cells</h4>
      <p className="text-xs text-subtle">
        The stress cells that fail the conditional recommendation, named by the receipt.
      </p>
      <ul className="flex flex-col gap-1 font-mono text-xs tabular-nums">
        {names.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
    </section>
  );
}

function StressTextTable({ cells }: { cells: ScenarioCell[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Stress cell</TableHead>
          {DELTA_ARMS.map((arm) => (
            <TableHead key={arm} className="text-right">
              {arm} Δ (B)
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {cells.map((cell) => (
          <TableRow key={cellName(cell)}>
            <TableCell className="font-mono text-xs">{cellName(cell)}</TableCell>
            {DELTA_ARMS.map((arm) => {
              const delta = formatDelta(cell.delta[arm]);
              return (
                <TableCell
                  key={arm}
                  data-slot="heat-delta"
                  data-direction={delta.direction}
                  className={`text-right font-mono text-xs tabular-nums ${HEAT_TEXT[delta.direction]}`}
                >
                  {delta.text}
                </TableCell>
              );
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function HeatStrip({
  cells,
  failingCells = [],
}: {
  cells: ScenarioCell[];
  failingCells?: string[];
}) {
  const stress = cells.filter((cell) => !cell.core);
  return (
    <section
      aria-label="Stress heat strip"
      data-slot="heat-strip"
      className="flex flex-col gap-3"
    >
      <h3 className="font-mono text-sm font-semibold tracking-tight">Stress cells</h3>
      {stress.length === 0 ? (
        <p data-slot="heat-strip-empty" className="text-sm text-subtle">
          No stress cells in this receipt: every scenario cell is a core window.
        </p>
      ) : (
        <>
          <p className="text-xs text-subtle">
            One mark per stress cell in receipt order: + above WAIT, - below, 0 at parity. The full table
            with every value follows.
          </p>
          {/* The mark grid is decorative duplication of the text table below. */}
          <div aria-hidden="true" data-slot="heat-grid" className="flex flex-col gap-1">
            {DELTA_ARMS.map((arm) => (
              <div key={arm} data-slot="heat-row" data-arm={arm} className="flex items-start gap-2">
                <span className="w-24 shrink-0 pt-0.5 font-mono text-xs">{arm}</span>
                <div className="flex flex-wrap gap-px">
                  {stress.map((cell) => {
                    const delta = formatDelta(cell.delta[arm]);
                    return (
                      <span
                        key={cellName(cell)}
                        data-slot="heat-cell"
                        data-direction={delta.direction}
                        title={`${cellName(cell)}: ${delta.text} B`}
                        className={`inline-flex size-3 items-center justify-center rounded-sm font-mono text-[10px] leading-none tabular-nums ${HEAT_MARK[delta.direction]}`}
                      >
                        {GLYPH[delta.direction]}
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          <SignCounts cells={stress} />
          <StressTextTable cells={stress} />
        </>
      )}
      {failingCells.length > 0 ? <FailingCells names={failingCells} /> : null}
    </section>
  );
}
