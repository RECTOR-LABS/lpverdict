"use client";

import { CgAttribution } from "@/components/attribution";
import { CoverageTracker } from "@/components/charts/coverage-tracker";
import { EvidenceDrawer } from "@/components/charts/evidence-drawer";
import { PriceTirChart } from "@/components/charts/price-tir-chart";
import { Badge } from "@/components/tremor/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { addDecimals, formatValue } from "@/lib/format";
import type { Action, LvrState, VerdictReceipt } from "@/schema/receipt";

/**
 * The scenario-economics screen (SPEC-UIUX §4 screen 6): the forward-scenario
 * view over the receipt's paired cells. The horizon line carries the §6.7
 * disclosure when the mandatory seven-day window was unavailable; volume
 * scenarios are labeled observations, never probabilities; per-arm income
 * splits into fees and rewards lines with their exact sum; the price/TIR
 * chart is interval-censored (gaps never interpolated); the evidence drawer
 * per cell carries the pairing fields and the governing formulas; the
 * coverage Tracker strip mirrors the receipt's day windows. Render-only:
 * no verdict, scenario or hash math happens here.
 */

const ACTIONS: Action[] = ["WAIT", "REBALANCE", "REDUCE", "EXIT"];

function SectionHeading({ children }: { children: string }) {
  return <h3 className="font-mono text-sm font-semibold tracking-tight">{children}</h3>;
}

function HorizonLine({
  horizonDays,
  horizonDisclosure,
}: {
  horizonDays: number;
  horizonDisclosure: string | null;
}) {
  const standard = horizonDays === 7 && horizonDisclosure === null;
  return (
    <div className="flex flex-col gap-1 border-b border-border-subtle pb-2">
      <span className="text-sm text-foreground" data-slot="horizon-line">
        {standard ? "Seven-day horizon" : `${horizonDays}-day horizon`}
      </span>
      {horizonDisclosure !== null ? <span className="text-xs text-subtle">{horizonDisclosure}</span> : null}
    </div>
  );
}

function LvrLine({ lvr }: { lvr: LvrState }) {
  if (lvr.state === "suppressed") {
    return (
      <div className="flex flex-col gap-1 border-b border-border-subtle pb-2">
        <span className="text-sm text-tint-warning-label" data-slot="lvr-line">
          LVR not included
        </span>
        {lvr.reason !== undefined ? <span className="text-xs text-subtle">{lvr.reason}</span> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1 border-b border-border-subtle pb-2">
      <span className="text-sm text-foreground" data-slot="lvr-line">
        LVR diagnostic observed (not in verdict math)
        {lvr.rateBPerSecond !== undefined ? `: ${formatValue(lvr.rateBPerSecond, "B/s")}` : ""}
      </span>
    </div>
  );
}

function VolumeScenarios() {
  return (
    <section aria-label="Volume scenarios" className="flex flex-col gap-2">
      <SectionHeading>Volume scenarios</SectionHeading>
      <div className="flex items-center gap-2">
        <Badge>q25</Badge>
        <Badge>q50</Badge>
        <Badge>q75</Badge>
      </div>
      <p className="text-xs text-subtle">Historical volume observations, not probabilities.</p>
      <CgAttribution />
    </section>
  );
}

function CoreScenarioCells({ cells }: { cells: VerdictReceipt["cells"] }) {
  return (
    <section aria-label="Core scenario cells" className="flex flex-col gap-2">
      <SectionHeading>Core scenario cells</SectionHeading>
      <p className="text-xs text-subtle">
        Per-arm projected horizon income: fees and rewards lines with their sum. Net values, deltas and endpoint
        eligibility live in the evidence drawer of each cell.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Price (B/A)</TableHead>
            <TableHead>Volume q</TableHead>
            <TableHead>Arm</TableHead>
            <TableHead className="text-right">Fees (B)</TableHead>
            <TableHead className="text-right">Rewards (B)</TableHead>
            <TableHead className="text-right">Income (B)</TableHead>
            <TableHead>Evidence</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {cells.map((cell) =>
            ACTIONS.map((action, index) => (
              <TableRow key={`${cell.price}|${action}`}>
                {index === 0 ? (
                  <TableCell rowSpan={ACTIONS.length}>{formatValue(cell.price, "B/A")}</TableCell>
                ) : null}
                {index === 0 ? <TableCell rowSpan={ACTIONS.length}>{cell.volumeQ}</TableCell> : null}
                <TableCell>{action}</TableCell>
                <TableCell className="text-right font-mono tabular-nums" data-slot="scenario-fees">
                  {formatValue(cell.feeIncome[action], "B")}
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums" data-slot="scenario-rewards">
                  {cell.rewardExcluded !== undefined
                    ? `rewards excluded: ${cell.rewardExcluded}`
                    : formatValue(cell.rewardIncome[action], "B")}
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums" data-slot="scenario-income">
                  {cell.rewardExcluded !== undefined
                    ? "not summed"
                    : formatValue(addDecimals(cell.feeIncome[action], cell.rewardIncome[action]), "B")}
                </TableCell>
                {index === 0 ? (
                  <TableCell rowSpan={ACTIONS.length}>
                    <EvidenceDrawer cell={cell} />
                  </TableCell>
                ) : null}
              </TableRow>
            )),
          )}
        </TableBody>
      </Table>
      <CgAttribution />
    </section>
  );
}

function FailingCells({ names }: { names: string[] }) {
  return (
    <section aria-label="Failing cells" className="flex flex-col gap-1">
      <SectionHeading>Failing cells</SectionHeading>
      <ul className="flex flex-col gap-1 font-mono text-xs tabular-nums">
        {names.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
    </section>
  );
}

function AnomalyProvenance({ anomaly }: { anomaly: VerdictReceipt["anomaly"] }) {
  return (
    <section aria-label="Anomaly sample provenance" className="flex flex-col gap-2">
      <SectionHeading>Anomaly sample</SectionHeading>
      {anomaly.tradesValidated === 0 ? (
        <p className="text-sm text-subtle">No anomaly sample was validated for this run.</p>
      ) : (
        <>
          <p className="font-mono text-sm tabular-nums">{anomaly.tradesValidated} trades validated</p>
          <p className="text-xs text-subtle">
            Sampled fraction {anomaly.fraction ?? "unavailable"}, notional mismatch{" "}
            {formatValue(anomaly.notionalMismatchPct, "%")}.
          </p>
          <p className="text-xs text-foreground">
            {anomaly.supported
              ? "Sample supported the OHLCV volumes."
              : `Sample unsupported: ${anomaly.reasons.join("; ")}`}
          </p>
        </>
      )}
      <CgAttribution />
    </section>
  );
}

export function ScenarioEconomics({ receipt }: { receipt: VerdictReceipt }) {
  const coreCells = receipt.cells.filter((cell) => cell.core);
  return (
    <section
      aria-label="Scenario economics"
      data-screen="scenario-economics"
      className="flex flex-col gap-5 rounded-md border border-border-subtle p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="font-mono text-sm font-semibold tracking-tight">Scenario economics</h2>
        <p className="text-xs text-subtle">
          Forward scenarios at the run horizon; every value is a receipt field. Nothing here observes the chain.
        </p>
      </div>
      <HorizonLine horizonDays={receipt.horizonDays} horizonDisclosure={receipt.horizonDisclosure} />
      <LvrLine lvr={receipt.lvr} />
      <VolumeScenarios />
      <PriceTirChart
        series={receipt.priceSeries}
        lowerBound={receipt.current.lowerBound}
        upperBound={receipt.current.upperBound}
        counts={receipt.seriesCounts}
      />
      {coreCells.length > 0 ? <CoreScenarioCells cells={coreCells} /> : null}
      {receipt.failingCells.length > 0 ? <FailingCells names={receipt.failingCells} /> : null}
      <AnomalyProvenance anomaly={receipt.anomaly} />
      <section aria-label="Coverage by day" className="flex flex-col gap-2">
        <SectionHeading>Coverage</SectionHeading>
        <CoverageTracker days={receipt.coverageDays} />
      </section>
    </section>
  );
}
