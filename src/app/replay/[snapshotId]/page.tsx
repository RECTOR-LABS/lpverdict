import type { Metadata } from "next";
import Link from "next/link";

import { CgAttribution } from "@/components/attribution";
import {
  ReceiptInvalidState,
  ReceiptNotFoundState,
  ReceiptUnavailableState,
} from "@/components/receipt-states";
import { ComparisonSection } from "@/components/verdict/comparison-table";
import { VerdictHero } from "@/components/verdict/verdict-hero";
import { fetchSelf } from "@/lib/self-fetch";
import { VerdictResponseSchema } from "@/schema/receipt";

export const metadata: Metadata = { title: "Replay — LPVerdict" };

/**
 * /replay/{snapshotId} (SPEC-UIUX §4 screen 9, Task 54): the stored receipt
 * as a share link — server-rendered by fetching GET /api/verdict/{snapshotId}
 * (Task 39), whose handler re-derives both hashes from the stored snapshot,
 * so what renders under the replay banner is the re-derived receipt with its
 * hashes and model version displayed verbatim. The ADR-12.3 honesty pattern
 * guards it: a receipt whose `freshUntilUtc` has passed renders "verdict
 * expired — re-verify" with a re-run control and disables the follow-on
 * actions, instead of letting a stale number be acted on; the verdict itself
 * stays on screen (stale, not hidden). A payload that fails the receipt
 * schema renders the typed RECEIPT_INVALID state — never a partial page.
 *
 * Register (SPEC-UIUX §1a): reserved-slot confirm-disable honesty,
 * unchanged-hash framing, mono-forward verbatim identifiers.
 */

function StateMain({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 py-16">{children}</main>;
}

export default async function ReplayPage({
  params,
}: {
  params: Promise<{ snapshotId: string }>;
}) {
  const { snapshotId } = await params;
  const fetched = await fetchSelf(`/api/verdict/${encodeURIComponent(snapshotId)}`);
  if (fetched.kind === "not-found") {
    return (
      <StateMain>
        <ReceiptNotFoundState />
      </StateMain>
    );
  }
  if (fetched.kind === "unavailable") {
    return (
      <StateMain>
        <ReceiptUnavailableState />
      </StateMain>
    );
  }

  const parsed = VerdictResponseSchema.safeParse(fetched.body);
  if (!parsed.success || parsed.data.class !== "receipt") {
    return (
      <StateMain>
        <ReceiptInvalidState />
      </StateMain>
    );
  }
  const receipt = parsed.data.receipt;

  // The honesty boundary (ADR-12.3): fresh exactly while now ≤ freshUntilUtc;
  // an unparseable freshUntilUtc fails closed into the expired state.
  const expired = !(Date.now() <= Date.parse(receipt.freshUntilUtc));

  return (
    <main
      aria-label="Replay"
      data-screen="replay"
      className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-16"
    >
      <h1 className="font-mono text-xl font-semibold tracking-tight">Replay</h1>
      <p
        data-slot="replay-banner"
        className="rounded-md border border-border-subtle px-3 py-2 text-xs text-subtle"
      >
        Replay: the stored receipt for <span className="font-mono">{receipt.snapshotId}</span>;
        hashes re-derived from the stored snapshot and displayed unchanged.
      </p>
      <section aria-label="Receipt identity" className="flex flex-col gap-1">
        <p className="font-mono text-xs text-subtle">
          model <span className="text-foreground">{receipt.modelVersion}</span>
        </p>
        <p className="break-all font-mono text-xs text-subtle">
          evaluationHash <span className="text-foreground">{receipt.evaluationHash}</span>
        </p>
        <p className="break-all font-mono text-xs text-subtle">
          verdictHash <span className="text-foreground">{receipt.verdictHash}</span>
        </p>
      </section>
      {expired ? (
        <section
          aria-label="Verdict expired"
          data-slot="verdict-expired"
          role="status"
          className="flex flex-col gap-2 rounded-md border border-border-subtle p-4"
        >
          <h2 className="font-mono text-sm font-semibold tracking-tight">
            verdict expired: re-verify
          </h2>
          <p className="text-sm text-subtle">
            This receipt is past its 90-second freshness window: its numbers describe the pool as
            it was, not as it is. Follow-on actions are disabled until the verdict is re-verified.
          </p>
          <Link
            href="/run"
            className="w-fit text-sm text-foreground underline decoration-border-subtle underline-offset-2 transition-colors duration-150 ease-out-expo hover:text-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Re-run
          </Link>
        </section>
      ) : null}
      <VerdictHero receipt={receipt} />
      <ComparisonSection receipt={receipt} />
      <section aria-label="Follow-on actions" className="flex flex-col gap-2">
        <h2 className="font-mono text-sm font-semibold tracking-tight">Follow-on actions</h2>
        {expired ? (
          <span aria-disabled="true" data-slot="follow-on-inspect" className="text-sm text-subtle">
            Inspect this verdict
          </span>
        ) : (
          <Link
            href={`/run/${encodeURIComponent(receipt.snapshotId)}`}
            data-slot="follow-on-inspect"
            className="w-fit text-sm text-foreground underline decoration-border-subtle underline-offset-2 transition-colors duration-150 ease-out-expo hover:text-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Inspect this verdict
          </Link>
        )}
      </section>
      <CgAttribution />
    </main>
  );
}
