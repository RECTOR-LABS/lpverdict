import Link from "next/link";

/**
 * The typed render states every stored-receipt surface falls back to when
 * the stored payload cannot be honestly rendered (SPEC-UIUX §4, Task 54):
 * a typed status naming what happened, never a partial page fabricated
 * from an unparsed receipt. ReceiptInvalidState is the mandated
 * RECEIPT_INVALID state; the other two cover the transport outcomes of the
 * pages' server-side fetches.
 */

const LINK_CLASS =
  "text-foreground underline decoration-border-subtle underline-offset-2 transition-colors duration-150 ease-out-expo hover:text-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function StateShell({
  screen,
  title,
  children,
}: {
  screen: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-label="Receipt unavailable"
      data-screen={screen}
      className="flex flex-col gap-2 rounded-md border border-border-subtle p-4"
    >
      <h2 className="font-mono text-sm font-semibold tracking-tight">{title}</h2>
      <p className="text-sm text-subtle">{children}</p>
      <Link href="/run" className={LINK_CLASS}>
        Start a new run
      </Link>
    </section>
  );
}

/** The receipt's bytes arrived but do not parse as its schema: nothing from it is rendered. */
export function ReceiptInvalidState() {
  return (
    <StateShell screen="receipt-invalid" title="RECEIPT_INVALID">
      The stored receipt could not be parsed, so nothing from it is rendered: no partial receipt,
      no invented values. Re-run the position to get a fresh receipt.
    </StateShell>
  );
}

/** The store has no row for this snapshot id: share links only replay runs that happened. */
export function ReceiptNotFoundState() {
  return (
    <StateShell screen="receipt-not-found" title="No stored receipt for this snapshot id">
      The snapshot id has no stored receipt. Check the id on the link you followed, or run the
      position again.
    </StateShell>
  );
}

/** The fetch itself failed (non-404 status or network): the receipt is unreachable, not invalid. */
export function ReceiptUnavailableState() {
  return (
    <StateShell screen="receipt-unavailable" title="The stored receipt could not be fetched">
      The receipt service could not complete the request. Nothing is fabricated in its place.
    </StateShell>
  );
}
