"use client";

import type { ReactNode } from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { formatValue, fractionToPercent } from "@/lib/format";
import type { Action, ScenarioCell } from "@/schema/receipt";

/**
 * The evidence drawer (SPEC-FE §6.3): one per scenario cell. It surfaces the
 * cell's §6.7 pairing (price, volume quantile, TIR level), the coverage and
 * cost/anomaly levels, endpoint eligibility, and the projected net values,
 * each with a link to its governing formula in SPEC-BE §6 (fee scenarios
 * §6.7, action costs §6.11, net values §6.13). Render-only: every value is
 * a receipt field.
 */

const ACTIONS: Action[] = ["WAIT", "REBALANCE", "REDUCE", "EXIT"];

const SPEC_URL = "https://github.com/RECTOR-LABS/lpverdict/blob/main/docs/SPEC-BE.md";
const FEE_FORMULA_HREF = `${SPEC_URL}#67-volume-scenarios-anomaly-sampling-and-price-sets`;
const COST_FORMULA_HREF = `${SPEC_URL}#611-action-costs`;
const NET_FORMULA_HREF = `${SPEC_URL}#613-action-net-values-at-horizon`;

function FormulaLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-subtle underline decoration-border-subtle underline-offset-2 transition-colors duration-150 ease-out-expo hover:text-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {label}
    </a>
  );
}

function EvidenceRow({
  term,
  children,
}: {
  term: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border-subtle py-1.5 last:border-b-0">
      <dt className="text-sm text-foreground">{term}</dt>
      <dd className="shrink-0 font-mono text-sm tabular-nums text-foreground">{children}</dd>
    </div>
  );
}

export function EvidenceDrawer({ cell }: { cell: ScenarioCell }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Evidence for cell ${cell.price} B/A at volume quantile ${cell.volumeQ}`}
        >
          Evidence
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Cell evidence</DialogTitle>
          <DialogDescription>
            Scenario pairing {cell.price} B/A at volume quantile {cell.volumeQ}. Every value is a receipt
            field; nothing on this screen was computed.
          </DialogDescription>
        </DialogHeader>
        <dl className="flex flex-col">
          <EvidenceRow term="Price">{formatValue(cell.price, "B/A")}</EvidenceRow>
          <EvidenceRow term="Volume quantile (observation)">{cell.volumeQ}</EvidenceRow>
          <EvidenceRow term="TIR level">{cell.tirLevel}</EvidenceRow>
          <EvidenceRow term="Coverage c">{formatValue(fractionToPercent(cell.coverage), "%")}</EvidenceRow>
          <EvidenceRow term="Cost level k">
            {cell.costLevel} <FormulaLink href={COST_FORMULA_HREF} label="§6.11" />
          </EvidenceRow>
          <EvidenceRow term="Anomaly level">{cell.anomalyLevel}</EvidenceRow>
          {ACTIONS.map((action) => (
            <EvidenceRow key={`eligible-${action}`} term={`${action} endpoint`}>
              {cell.endpointEligible[action] ? "eligible" : "not eligible"}
            </EvidenceRow>
          ))}
          {ACTIONS.map((action) => (
            <EvidenceRow key={`net-${action}`} term={`${action} net value`}>
              {formatValue(cell.netValue[action], "B")}{" "}
              <FormulaLink href={NET_FORMULA_HREF} label="§6.13" />
            </EvidenceRow>
          ))}
          {(Object.keys(cell.delta) as Array<keyof typeof cell.delta>).map((action) => (
            <EvidenceRow key={`delta-${action}`} term={`${action} delta vs waiting`}>
              {formatValue(cell.delta[action], "B")}
            </EvidenceRow>
          ))}
          <EvidenceRow term="Fee scenarios">
            <FormulaLink href={FEE_FORMULA_HREF} label="§6.7 pairing discipline" />
          </EvidenceRow>
        </dl>
      </DialogContent>
    </Dialog>
  );
}
