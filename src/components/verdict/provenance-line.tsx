"use client";

import {
  Table,
  TableBody,
  TableCell,
  TableRow,
} from "@/components/ui/table";
import { rewardExclusionNote } from "@/components/verdict/income-category-bar";
import { formatValue } from "@/lib/format";
import type { VerdictReceipt } from "@/schema/receipt";

/**
 * The arithmetic provenance line (SPEC-UIUX §1a signature moment): a
 * right-aligned mini table (all cells tabular-nums) that traces the
 * headline's derivation — the position value now, protocol-confirmed fees
 * carried into the horizon, modeled rewards, execution costs, then the HODL
 * and passive-LP baselines — each line citing its source, so the headline
 * number is visibly derived, not asserted. Every value is a receipt field
 * through `formatValue`; nothing is summed, scaled or derived here.
 */

type Receipt = VerdictReceipt;
type Cell = Receipt["cells"][number];

interface ProvenanceRowSpec {
  label: string;
  source: string;
  value: string;
}

/** The rows, in derivation order; values are pre-rendered receipt fields. */
function provenanceRows(receipt: Receipt, cell: Cell): ProvenanceRowSpec[] {
  const arm = receipt.arms[receipt.selectedAction];
  const costs = arm.costsByLevel[cell.costLevel].total;
  return [
    {
      label: "Position value now",
      source: "position close quote; fees owed protocol-confirmed",
      value: formatValue(receipt.current.totalValueB, "B"),
    },
    {
      label: "Fees over horizon",
      source: `pool fee tier × observed volume (q${cell.volumeQ})`,
      value: formatValue(cell.feeIncome[receipt.selectedAction], "B"),
    },
    {
      label: "Modeled rewards",
      source: "pool emissions valued at usdAsOf",
      value:
        cell.rewardExcluded === undefined
          ? formatValue(cell.rewardIncome[receipt.selectedAction], "B")
          : rewardExclusionNote(cell.rewardExcluded),
    },
    {
      label: "Execution costs",
      source: `TIR ${cell.tirLevel} × cost level ${cell.costLevel}`,
      value: formatValue(costs, "B"),
    },
    {
      label: "HODL baseline",
      source: "the same deposit held in token B",
      value: formatValue(receipt.baselines.hodlValue, "B"),
    },
    {
      label: "Passive-LP baseline",
      source: "before fees, rewards and costs",
      value: formatValue(receipt.baselines.passiveValue, "B"),
    },
  ];
}

export function ProvenanceLine({ receipt, cell }: { receipt: Receipt; cell: Cell }) {
  const rows = provenanceRows(receipt, cell);
  return (
    <section
      aria-label="Arithmetic provenance"
      data-slot="provenance"
      className="flex flex-col gap-2"
    >
      <h3 className="font-mono text-sm font-semibold tracking-tight">Arithmetic provenance</h3>
      <div className="self-end">
        <Table>
          <TableBody>
            {rows.map((row, index) => (
              <TableRow
                key={row.label}
                className="animate-fade-in motion-reduce:animate-none"
                style={{ animationDelay: `${index * 80}ms` }}
              >
                <TableCell>
                  <div className="flex flex-col">
                    <span className="text-sm text-foreground">{row.label}</span>
                    <span className="font-mono text-xs text-subtle">{row.source}</span>
                  </div>
                </TableCell>
                <TableCell className="text-right font-mono text-sm tabular-nums text-foreground">
                  {row.value}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
