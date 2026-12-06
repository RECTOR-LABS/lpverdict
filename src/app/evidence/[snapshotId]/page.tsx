import type { Metadata } from "next";
import Link from "next/link";

import { CgAttribution } from "@/components/attribution";
import {
  ReceiptInvalidState,
  ReceiptNotFoundState,
  ReceiptUnavailableState,
} from "@/components/receipt-states";
import { formatValue } from "@/lib/format";
import { fetchSelf } from "@/lib/self-fetch";
import { SourceManifestSchema, VerdictResponseSchema } from "@/schema/receipt";

export const metadata: Metadata = { title: "Source evidence — LPVerdict" };

/**
 * /evidence/{snapshotId} (SPEC-UIUX §4 screen 10, Task 54): the recorded
 * provenance behind a receipt — server-rendered by fetching GET
 * /api/evidence/{snapshotId} (the stored verdict receipt's SourceManifest:
 * endpoint ledger with timestamps and cursors, RPC context slots, the
 * CoinGecko quota pair, attribution) and GET /api/verdict/{snapshotId} for
 * the receipt's `excludedComponents`, which the manifest does not carry.
 * The manifest is telemetry by construction — it names no credential
 * material — and every value renders verbatim; nothing here re-derives or
 * re-judges the verdict. A payload that fails its schema renders the typed
 * RECEIPT_INVALID state — never a partial ledger.
 *
 * Register (SPEC-UIUX §1a): terminal austerity — mono ledger rows,
 * tabular-nums for slots and quota, token-only ink.
 */

function StateMain({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 py-16">{children}</main>;
}

export default async function EvidencePage({
  params,
}: {
  params: Promise<{ snapshotId: string }>;
}) {
  const { snapshotId } = await params;
  const [manifestFetch, verdictFetch] = await Promise.all([
    fetchSelf(`/api/evidence/${encodeURIComponent(snapshotId)}`),
    fetchSelf(`/api/verdict/${encodeURIComponent(snapshotId)}`),
  ]);
  if (manifestFetch.kind === "not-found" || verdictFetch.kind === "not-found") {
    return (
      <StateMain>
        <ReceiptNotFoundState />
      </StateMain>
    );
  }
  if (manifestFetch.kind === "unavailable" || verdictFetch.kind === "unavailable") {
    return (
      <StateMain>
        <ReceiptUnavailableState />
      </StateMain>
    );
  }

  const manifest = SourceManifestSchema.safeParse(manifestFetch.body);
  const response = VerdictResponseSchema.safeParse(verdictFetch.body);
  if (!manifest.success || !response.success || response.data.class !== "receipt") {
    return (
      <StateMain>
        <ReceiptInvalidState />
      </StateMain>
    );
  }
  const { endpoints, rpcReads, quota } = manifest.data;
  const { snapshotId: receiptId, excludedComponents } = response.data.receipt;

  return (
    <main
      aria-label="Source evidence"
      data-screen="evidence"
      className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-16"
    >
      <header className="flex flex-col gap-1">
        <h1 className="font-mono text-xl font-semibold tracking-tight">Source evidence</h1>
        <p className="text-xs text-subtle">
          Every source read while building receipt{" "}
          <span className="font-mono">{receiptId}</span>: the full provenance behind
          the numbers. Recorded telemetry only: the manifest carries no credentials, keys or
          secrets.
        </p>
      </header>

      <section aria-label="Endpoint ledger" className="flex flex-col gap-2">
        <h2 className="font-mono text-sm font-semibold tracking-tight">Endpoints</h2>
        <ul className="flex flex-col gap-2">
          {endpoints.map((endpoint, index) => (
            <li
              key={index}
              data-slot="endpoint-row"
              className="flex flex-col gap-0.5 rounded-md border border-border-subtle px-3 py-2"
            >
              <span className="break-all font-mono text-xs text-foreground">{endpoint.endpoint}</span>
              {Object.entries(endpoint.params).length > 0 ? (
                <span className="break-all font-mono text-xs text-subtle">
                  {Object.entries(endpoint.params)
                    .map(([key, value]) => `${key}=${value}`)
                    .join(" ")}
                </span>
              ) : null}
              <span className="font-mono text-xs tabular-nums text-subtle">
                fetched {endpoint.fetchedAtUtc}
                {endpoint.cursor !== undefined ? <> · cursor {endpoint.cursor}</> : null}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="RPC reads" className="flex flex-col gap-2">
        <h2 className="font-mono text-sm font-semibold tracking-tight">RPC reads</h2>
        <ul className="flex flex-col gap-1">
          {rpcReads.map((read, index) => (
            <li
              key={index}
              data-slot="rpc-read-row"
              className="flex flex-wrap gap-2 font-mono text-xs"
            >
              <span className="text-foreground">{read.method}</span>
              <span className="text-subtle">slot</span>
              {/* Slot-less reads record null; a dash renders that honestly — never a fabricated 0. */}
              <span className="tabular-nums text-foreground">{read.contextSlot ?? "—"}</span>
              <span className="tabular-nums text-subtle">{read.fetchedAtUtc}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="CoinGecko quota" className="flex flex-col gap-2">
        <h2 className="font-mono text-sm font-semibold tracking-tight">CoinGecko quota</h2>
        <p className="font-mono text-xs tabular-nums">
          {quota.startRemaining === null || quota.endRemaining === null
            ? "not recorded"
            : `${formatValue(quota.startRemaining)} → ${formatValue(quota.endRemaining)} remaining`}
        </p>
      </section>

      <section aria-label="Excluded components" className="flex flex-col gap-2">
        <h2 className="font-mono text-sm font-semibold tracking-tight">Excluded from the model</h2>
        <p className="text-xs text-subtle">What the verdict does not claim to capture:</p>
        <ul className="flex flex-col gap-1">
          {excludedComponents.map((item) => (
            <li key={item} className="text-sm">
              {item}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="Attribution" className="flex flex-col gap-2">
        <h2 className="font-mono text-sm font-semibold tracking-tight">Attribution</h2>
        <CgAttribution />
      </section>

      <aside aria-label="Receipt link" className="text-sm">
        <Link
          href={`/replay/${encodeURIComponent(receiptId)}`}
          className="text-foreground underline decoration-border-subtle underline-offset-2 transition-colors duration-150 ease-out-expo hover:text-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          View the stored receipt
        </Link>
      </aside>
    </main>
  );
}
