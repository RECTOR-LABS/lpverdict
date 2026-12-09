"use client";

import { CircleCheck, CircleSlash, TriangleAlert } from "lucide-react";

import { CgAttribution } from "@/components/attribution";
import { Badge } from "@/components/tremor/badge";
import { armStatePlainLabel } from "@/components/verdict/copy";
import { formatValue } from "@/lib/format";
import type { PoolState, VerdictReceipt } from "@/schema/receipt";
import type { CurrentEconomics } from "@/schema/receipt";

/**
 * The current-economics screen (SPEC-UIUX §4 screen 5): the observed state
 * of the position and its pool, exactly as the receipt recorded it. Every
 * value is a receipt field, rendered verbatim through the shared
 * `formatValue` pair with a unit and a source label (labels left, numbers
 * right, tabular numerals). Nothing is projected, derived or scaled here —
 * protocol-confirmed fees are the only fees on this screen, and an UNKNOWN
 * exposure renders as the literal UNKNOWN, never as a falsified 0%.
 *
 * Register (SPEC-UIUX §1a): dark terminal austerity: mono-forward
 * tabular numerals, hairline row dividers, hue only as status tints, and
 * the in-range state carried by text plus icon so it never reads by color
 * alone. CoinGecko attribution sits beside every CoinGecko-derived block.
 */

type TokenRisk = VerdictReceipt["tokenRisk"];

/** One observed value: label + source on the left, unit-labeled number right. */
function ValueRow({ label, source, value }: { label: string; source: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border-subtle py-1.5 last:border-b-0">
      <div className="flex min-w-0 flex-col">
        <span className="text-sm text-foreground">{label}</span>
        <span className="font-mono text-xs text-subtle">{source}</span>
      </div>
      <span className="shrink-0 font-mono text-sm tabular-nums text-foreground" data-slot="current-value">
        {value}
      </span>
    </div>
  );
}

function SectionHeading({ children }: { children: string }) {
  return <h3 className="font-mono text-sm font-semibold tracking-tight">{children}</h3>;
}

/** Exposure renders verbatim; UNKNOWN is the receipt's own absence marker. */
function exposureValue(exposure: CurrentEconomics["exposureAPct"]): string {
  return exposure === "UNKNOWN" ? "UNKNOWN" : formatValue(exposure, "%");
}

function RangeState({ inRange }: { inRange: boolean }) {
  return (
    <span
      data-slot="range-state"
      className={
        inRange
          ? "inline-flex items-center gap-1.5 font-mono text-sm tabular-nums text-tint-success-label"
          : "inline-flex items-center gap-1.5 font-mono text-sm tabular-nums text-tint-warning-label"
      }
    >
      {inRange ? <CircleCheck aria-hidden className="size-4" /> : <CircleSlash aria-hidden className="size-4" />}
      {inRange ? "In range" : "Out of range"}
    </span>
  );
}

function PoolIdentity({ pool }: { pool: PoolState }) {
  return (
    <section aria-label="Pool identity" className="flex flex-col gap-2">
      <SectionHeading>Pool identity</SectionHeading>
      <ValueRow label="Pool address" source="pool account" value={pool.address} />
      <ValueRow label="DEX" source="pool account" value={pool.dexId} />
      <ValueRow
        label="Fee tier"
        source="pool account"
        value={`${formatValue(String(pool.feeRateHundredthsBp))} bp × tick spacing ${formatValue(String(pool.tickSpacing))}`}
      />
      <ValueRow label="Pool active liquidity (raw)" source="pool account" value={formatValue(pool.liquidityPool, "raw")} />
      <ValueRow
        label="Token A mint"
        source="pool account"
        value={`${pool.mints.a.address} (${formatValue(String(pool.mints.a.decimals))} dp)`}
      />
      <ValueRow
        label="Token B mint"
        source="pool account"
        value={`${pool.mints.b.address} (${formatValue(String(pool.mints.b.decimals))} dp)`}
      />
      <CgAttribution />
    </section>
  );
}

function TokenRiskContext({ tokenRisk }: { tokenRisk: TokenRisk }) {
  return (
    <section aria-label="Token risk context" className="flex flex-col gap-2">
      <SectionHeading>Token risk context</SectionHeading>
      {tokenRisk === null ? (
        <p className="text-sm text-subtle">No token-risk context was returned for this run.</p>
      ) : (
        <>
          <ValueRow label="Token A address" source="token info endpoint" value={tokenRisk.address} />
          <p className="text-sm text-foreground">{tokenRisk.holderContext}</p>
          <CgAttribution />
        </>
      )}
    </section>
  );
}

function RewardStates({ current }: { current: CurrentEconomics }) {
  return (
    <section aria-label="Reward modeling states" className="flex flex-col gap-2">
      <SectionHeading>Reward modeling</SectionHeading>
      {current.rewardStates.map((reward) => (
        <div key={reward.mint} className="flex flex-col gap-1 border-b border-border-subtle pb-2 last:border-b-0">
          <div className="flex items-center justify-between gap-4">
            <span className="min-w-0 break-all font-mono text-xs text-foreground">{reward.mint}</span>
            <Badge variant={reward.state === "modeled" ? "success" : "warning"}>{reward.state}</Badge>
          </div>
          <ValueRow label="Emissions" source="reward ledger" value={formatValue(reward.emissionsPerSecond, "tokens/s")} />
          <ValueRow label="Vault balance (raw)" source="reward vault" value={formatValue(reward.vaultBalanceRaw, "raw")} />
          <ValueRow
            label="USD price"
            source="CoinGecko at usdAsOf"
            value={reward.priceUsd === null ? "no trusted USD price" : formatValue(reward.priceUsd, "USD")}
          />
          {reward.reason !== null && reward.reason !== undefined ? (
            <p className="text-sm text-subtle">{reward.reason}</p>
          ) : null}
        </div>
      ))}
    </section>
  );
}

function PolicyFlags({ current }: { current: CurrentEconomics }) {
  return (
    <section aria-label="Policy flags" className="flex flex-col gap-2">
      <SectionHeading>Policy flags</SectionHeading>
      {current.warnings.length === 0 ? (
        <p className="text-sm text-subtle">None</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {current.warnings.map((warning) => (
            <li key={warning} className="flex items-center gap-1.5">
              <TriangleAlert aria-hidden className="size-4 text-tint-warning-label" />
              <span className="text-xs text-foreground">{armStatePlainLabel(warning)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function CurrentEconomics({
  current,
  pool,
  tokenRisk,
}: {
  current: CurrentEconomics;
  pool: PoolState;
  tokenRisk: TokenRisk;
}) {
  return (
    <section
      aria-label="Current economics"
      data-screen="current-economics"
      className="flex flex-col gap-5 rounded-md border border-border-subtle p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="font-mono text-sm font-semibold tracking-tight">Current economics</h2>
        <p className="text-xs text-subtle">
          Observed state only: every value is a receipt field. No projected income appears here.
        </p>
      </div>

      <section aria-label="Position state" className="flex flex-col gap-2">
        <SectionHeading>Position</SectionHeading>
        <ValueRow label="Token A amount" source="position token account" value={formatValue(current.amountA, "A")} />
        <ValueRow
          label="Token A exposure"
          source="receipt: share of position value"
          value={exposureValue(current.exposureAPct)}
        />
        <ValueRow label="Token B amount" source="position token account" value={formatValue(current.amountB, "B")} />
        <ValueRow
          label="Token B exposure"
          source="receipt: share of position value"
          value={exposureValue(current.exposureBPct)}
        />
        <ValueRow label="Pool price" source="pool account" value={formatValue(current.priceP0, "B/A")} />
        <ValueRow label="Range lower bound" source="position range at P0" value={formatValue(current.lowerBound, "B/A")} />
        <ValueRow label="Range upper bound" source="position range at P0" value={formatValue(current.upperBound, "B/A")} />
        <div className="flex items-baseline justify-between gap-4 border-b border-border-subtle py-1.5 last:border-b-0">
          <div className="flex min-w-0 flex-col">
            <span className="text-sm text-foreground">Range state</span>
            <span className="font-mono text-xs text-subtle">pool price vs position range</span>
          </div>
          <RangeState inRange={current.inRange} />
        </div>
        <ValueRow
          label="Fees owed (protocol-confirmed)"
          source="position account"
          value={formatValue(current.feesOwedCurrent, "B")}
        />
        <ValueRow label="Principal value" source="receipt: close-quote valuation" value={formatValue(current.principalValueB, "B")} />
        <ValueRow label="Total value" source="receipt: close-quote valuation" value={formatValue(current.totalValueB, "B")} />
        <ValueRow
          label="Active-liquidity share"
          source="receipt: position share of pool"
          value={formatValue(current.activeShare, "%")}
        />
        <ValueRow
          label="Inventory A (close quote, raw)"
          source="position-derived: Orca close quote"
          value={formatValue(current.inventory.closeQuoteA, "raw")}
        />
        <ValueRow
          label="Inventory B (close quote, raw)"
          source="position-derived: Orca close quote"
          value={formatValue(current.inventory.closeQuoteB, "raw")}
        />
        <ValueRow
          label="Declared top-up"
          source="declared at run start"
          value={
            current.declaredTopUp === null
              ? "None declared"
              : `${formatValue(current.declaredTopUp.a, "A")} + ${formatValue(current.declaredTopUp.b, "B")}`
          }
        />
      </section>

      <PoolIdentity pool={pool} />
      <TokenRiskContext tokenRisk={tokenRisk} />
      {current.rewardStates.length > 0 ? <RewardStates current={current} /> : null}
      <PolicyFlags current={current} />
    </section>
  );
}
