// KPI card in the Tremor Raw idiom (https://github.com/tremorlabs/tremor)
// Derived from Tremor, licensed under the Apache License, Version 2.0.

import { cn } from "@/lib/utils";
import { formatDelta, formatValue, type DeltaDirection } from "@/lib/format";

import { Card } from "@/components/ui/card";

const deltaLabelClasses: Record<DeltaDirection, string> = {
  success: "text-tint-success-label",
  error: "text-tint-error-label",
  warning: "text-tint-warning-label",
  neutral: "text-subtle",
};

interface KpiCardProps {
  label: string;
  value: string;
  unit?: string;
  /** Decimal delta string, classified by formatDelta. */
  delta?: string;
  className?: string;
}

export function KpiCard({ label, value, unit, delta, className }: KpiCardProps) {
  const formattedDelta = delta === undefined ? null : formatDelta(delta);
  return (
    <Card className={cn("gap-2 py-4", className)}>
      <span className="text-sm text-subtle">{label}</span>
      <span className="flex items-baseline gap-2.5">
        <span className="font-mono text-2xl tabular-nums text-emphasis">
          {formatValue(value, unit)}
        </span>
        {formattedDelta ? (
          <span
            className={cn(
              "font-mono text-sm font-medium tabular-nums",
              deltaLabelClasses[formattedDelta.direction],
            )}
          >
            {formattedDelta.text}
          </span>
        ) : null}
      </span>
    </Card>
  );
}
