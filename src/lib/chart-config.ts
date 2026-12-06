import type { ChartConfig } from "@/components/ui/chart";
import type { Action } from "@/schema/receipt";

/**
 * The chromatic lock (SPEC-UIUX §1b): the four arms hold the fixed
 * `chart-1…4` series slots and the baselines hold `chart-5`, through one
 * shared ChartConfig for every surface that plots an arm. Series colors
 * ride the theme tokens — never a literal — so an arm is chromatically
 * identical everywhere it renders, dark or light. Task 55's shortcut
 * registry maps the `1`–`4` digits through this same constant.
 */

export type ArmChartKey = "chart-1" | "chart-2" | "chart-3" | "chart-4";

const armChartKeys = {
  WAIT: "chart-1",
  REBALANCE: "chart-2",
  REDUCE: "chart-3",
  EXIT: "chart-4",
} as const satisfies Record<Action, ArmChartKey>;

export const ARM_CHART_KEYS: Readonly<Record<Action, ArmChartKey>> = Object.freeze(armChartKeys);

/** The four arms in their fixed chromatic order: WAIT, REBALANCE, REDUCE, EXIT. */
export const ARM_ACTIONS = Object.keys(ARM_CHART_KEYS) as Action[];

export const BASELINE_CHART_KEY = "chart-5" as const;

export const ARM_CHART_CONFIG: Readonly<ChartConfig> = Object.freeze({
  WAIT: { label: "WAIT", color: `var(--${armChartKeys.WAIT})` },
  REBALANCE: { label: "REBALANCE", color: `var(--${armChartKeys.REBALANCE})` },
  REDUCE: { label: "REDUCE", color: `var(--${armChartKeys.REDUCE})` },
  EXIT: { label: "EXIT", color: `var(--${armChartKeys.EXIT})` },
  baselines: { label: "Baselines", color: `var(--${BASELINE_CHART_KEY})` },
} satisfies ChartConfig);
