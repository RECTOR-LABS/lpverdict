"use client";

import { ArmSmallMultiples } from "@/components/charts/arm-small-multiples";
import { ArmStates, armReasonsFor } from "@/components/verdict/arm-states";
import { rewardExclusionNote } from "@/components/verdict/copy";
import { HeatStrip } from "@/components/verdict/heat-strip";
import { Badge } from "@/components/tremor/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { addDecimals, formatDelta, formatValue, type DeltaDirection } from "@/lib/format";
import type { Action, ScenarioCell, VerdictReceipt } from "@/schema/receipt";

/**
 * The action comparison section (SPEC-FE §6.2, SPEC-UIUX §4 screen 7):
 * arms × paired core cells Δ table (each arm vs WAIT at the same paired
 * cell; WAIT always present as the anchor row), each arm's projected
 * horizon income as separate fees and rewards lines with their exact sum,
 * HODL and passive-LP baselines beside the arms, the receipt's outcome row,
 * and the stress cells as a signed heat strip with its full text table.
 * Every value is a receipt field: Δ cells, income lines, per-arm states,
 * baselines and the outcome render verbatim; the only arithmetic is the
 * mandated fee + reward sum in exact string space. The delta tint rides on
 * the badge, never on the whole row.
 */

const ACTIONS: Action[] = ["WAIT", "REBALANCE", "REDUCE", "EXIT"];

const DELTA_BADGE_VARIANT: Record<DeltaDirection, "success" | "error" | "neutral"> = {
  success: "success",
  error: "error",
  warning: "error",
  neutral: "neutral",
};

/** "n/a" marker for cells whose receipt source does not exist (never a fabricated zero). */
function NotApplicable() {
  return <span className="text-xs text-subtle">n/a</span>;
}

function IncomeCells({ cell, action }: { cell: ScenarioCell; action: Action }) {
  const fees = cell.feeIncome[action];
  const rewards = cell.rewardIncome[action];
  return (
    <>
      <TableCell className="text-right font-mono text-sm tabular-nums" data-slot="comparison-fees">
        {formatValue(fees, "B")}
      </TableCell>
      <TableCell className="text-right font-mono text-sm tabular-nums" data-slot="comparison-rewards">
        {cell.rewardExcluded !== undefined
          ? rewardExclusionNote(cell.rewardExcluded)
          : formatValue(rewards, "B")}
      </TableCell>
      <TableCell className="text-right font-mono text-sm tabular-nums" data-slot="comparison-sum">
        {cell.rewardExcluded !== undefined ? "not summed" : formatValue(addDecimals(fees, rewards), "B")}
      </TableCell>
    </>
  );
}

function DeltaCells({ cells, action }: { cells: ScenarioCell[]; action: Action }) {
  if (action === "WAIT") {
    return (
      <>
        {cells.map((cell) => (
          <TableCell key={cell.price} className="text-right">
            {/* WAIT is the anchor every Δ measures against; it has no Δ field. */}
            <span className="font-mono text-xs text-subtle">anchor</span>
          </TableCell>
        ))}
      </>
    );
  }
  return (
    <>
      {cells.map((cell) => {
        const delta = formatDelta(cell.delta[action]);
        return (
          <TableCell key={cell.price} className="text-right">
            <Badge
              variant={DELTA_BADGE_VARIANT[delta.direction]}
              data-slot="delta-badge"
              data-direction={delta.direction}
              className="font-mono tabular-nums"
            >
              {delta.text}
            </Badge>
          </TableCell>
        );
      })}
    </>
  );
}

function ComparisonTableBody({ receipt, coreCells }: { receipt: VerdictReceipt; coreCells: ScenarioCell[] }) {
  const anchor =
    receipt.cells.find((cell) => cell.core && cell.price === receipt.current.priceP0) ?? null;
  return (
    <TableBody>
      {ACTIONS.map((action) => {
        const arm = receipt.arms[action];
        return (
          <TableRow key={action}>
            <TableCell className="font-mono text-sm">{action}</TableCell>
            <TableCell data-slot="arm-cell">
              <ArmStates
                reasons={armReasonsFor(action, arm, receipt.perArmReasons)}
                warnings={arm.warnings}
              />
            </TableCell>
            {anchor === null ? (
              <>
                <TableCell colSpan={3} className="text-center">
                  <NotApplicable />
                </TableCell>
                <TableCell className="text-right">
                  <NotApplicable />
                </TableCell>
              </>
            ) : (
              <>
                <IncomeCells cell={anchor} action={action} />
                <TableCell
                  className="text-right font-mono text-sm tabular-nums"
                  data-slot="comparison-net"
                >
                  {formatValue(anchor.netValue[action], "B")}
                </TableCell>
              </>
            )}
            <DeltaCells cells={coreCells} action={action} />
          </TableRow>
        );
      })}
      {/* The baselines beside the arms: whole values, never an income split. */}
      <TableRow data-slot="baseline-hodl">
        <TableCell className="font-mono text-sm">HODL (baseline)</TableCell>
        <TableCell />
        <TableCell colSpan={3} className="text-center">
          <NotApplicable />
        </TableCell>
        <TableCell className="text-right font-mono text-sm tabular-nums" data-slot="comparison-net">
          {formatValue(receipt.baselines.hodlValue, "B")}
        </TableCell>
        {coreCells.map((cell) => (
          <TableCell key={cell.price} className="text-right">
            <NotApplicable />
          </TableCell>
        ))}
      </TableRow>
      <TableRow data-slot="baseline-passive">
        <TableCell>
          <div className="flex flex-col">
            <span className="font-mono text-sm">Passive LP (baseline)</span>
            <span className="text-xs text-subtle">before fees, rewards and costs</span>
          </div>
        </TableCell>
        <TableCell />
        <TableCell colSpan={3} className="text-center">
          <NotApplicable />
        </TableCell>
        <TableCell className="text-right font-mono text-sm tabular-nums" data-slot="comparison-net">
          {formatValue(receipt.baselines.passiveValue, "B")}
        </TableCell>
        {coreCells.map((cell) => (
          <TableCell key={cell.price} className="text-right">
            <NotApplicable />
          </TableCell>
        ))}
      </TableRow>
      {/* The engine-derived recommendation: rendered, never re-derived here. */}
      <TableRow data-slot="outcome-row">
        <TableCell className="font-mono text-sm">Verdict</TableCell>
        <TableCell colSpan={5 + coreCells.length}>
          <span className="font-mono text-sm text-emphasis">{receipt.outcome}</span>{" "}
          <span className="text-sm text-subtle">{receipt.confidence}</span>
        </TableCell>
      </TableRow>
    </TableBody>
  );
}

export function ComparisonTable({ receipt }: { receipt: VerdictReceipt }) {
  const coreCells = receipt.cells.filter((cell) => cell.core);
  return (
    <section aria-label="Action comparison" data-slot="comparison-table" className="flex flex-col gap-2">
      {coreCells.length === 0 ? (
        <p data-slot="comparison-empty" className="text-sm text-subtle">
          No paired core cells in this receipt; the comparison table needs the complete seven-day
          windows, and nothing is fabricated in their place.
        </p>
      ) : (
        <p className="text-xs text-subtle">
          Income and net value anchor at the core cell priced at the current price{" "}
          {formatValue(receipt.current.priceP0, "B/A")}. Δ columns pair each arm with WAIT at the
          same core cell named by the header. Badges are receipt fields: an infeasible arm is
          removed from the recommendation; warnings never hide the verdict.
        </p>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Arm</TableHead>
            <TableHead>States</TableHead>
            <TableHead className="text-right">Fees (B)</TableHead>
            <TableHead className="text-right">Rewards (B)</TableHead>
            <TableHead className="text-right">Sum (B)</TableHead>
            <TableHead className="text-right">Net value (B)</TableHead>
            {coreCells.map((cell) => (
              <TableHead key={cell.price} className="text-right align-top">
                <div className="flex flex-col">
                  <span className="font-mono tabular-nums">{formatValue(cell.price, "B/A")}</span>
                  <span className="font-normal text-xs text-subtle">
                    q{cell.volumeQ} {cell.tirLevel} {cell.costLevel} {cell.anomalyLevel}
                  </span>
                </div>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <ComparisonTableBody receipt={receipt} coreCells={coreCells} />
      </Table>
    </section>
  );
}

export function ComparisonSection({ receipt }: { receipt: VerdictReceipt }) {
  return (
    <section
      aria-label="Comparison"
      data-screen="comparison"
      className="flex flex-col gap-5 rounded-md border border-border-subtle p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="font-mono text-sm font-semibold tracking-tight">Comparison</h2>
        <p className="text-xs text-subtle">
          Every arm against WAIT at each paired core cell, the per-arm horizon income split, the
          stress cells as a signed strip, and the per-arm small multiples. Nothing here re-derives
          the verdict.
        </p>
      </div>
      <ComparisonTable receipt={receipt} />
      <HeatStrip cells={receipt.cells} failingCells={receipt.failingCells} />
      <ArmSmallMultiples receipt={receipt} />
    </section>
  );
}
