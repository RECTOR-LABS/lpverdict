"use client";

import { Badge } from "@/components/tremor/badge";
import { armStateLegendLine, armStatePlainLabel } from "@/components/verdict/copy";
import type { Action, ArmEconomics, PerArmReason, ReceiptWarning } from "@/schema/receipt";

/**
 * Per-arm states (SPEC-FE §5.3, §6.2): the arm's infeasibility reasons and
 * policy warnings render as named badges INSIDE the arm's row of the
 * comparison table. They are receipt fields, never app-level error
 * screens, and their presence never hides the verdict: the recommendation
 * is derived from the remaining arms and displayed. The badge carries the
 * tint (reason = the arm cannot run, warning = policy-class warning); the
 * row itself never takes a state color.
 */

/**
 * The arm's feasibility reasons: its own record plus whatever the
 * receipt-level `perArmReasons` carries, deduplicated in first-seen order
 * (both sources name the same removals on engine receipts; the union keeps
 * a reason visible if only one of them carries it).
 */
export function armReasonsFor(
  action: Action,
  arm: ArmEconomics,
  perArmReasons: Partial<Record<Action, PerArmReason[]>>,
): PerArmReason[] {
  const reasons: PerArmReason[] = [];
  for (const reason of [...arm.reasons, ...(perArmReasons[action] ?? [])]) {
    if (!reasons.includes(reason)) reasons.push(reason);
  }
  return reasons;
}

export function ArmStates({
  reasons,
  warnings,
}: {
  reasons: PerArmReason[];
  warnings: ReceiptWarning[];
}) {
  if (reasons.length === 0 && warnings.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <div data-slot="arm-states" className="flex flex-wrap gap-1">
        {reasons.map((reason) => (
          <Badge key={reason} variant="error" data-slot="arm-state" data-kind="reason">
            {armStatePlainLabel(reason)}
          </Badge>
        ))}
        {warnings.map((warning) => (
          <Badge key={warning} variant="warning" data-slot="arm-state" data-kind="warning">
            {armStatePlainLabel(warning)}
          </Badge>
        ))}
      </div>
      <details data-slot="arm-detail">
        <summary className="text-xs text-subtle">Why</summary>
        <div className="flex flex-col gap-1">
          {[...reasons, ...warnings].map((code) => (
            <p key={code} className="text-xs text-subtle">
              <span className="font-mono">{code}</span> — {armStateLegendLine(code)}
            </p>
          ))}
        </div>
      </details>
    </div>
  );
}
