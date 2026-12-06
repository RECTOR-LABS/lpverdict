/**
 * The persistent financial disclaimer (SPEC-UIUX §7): rendered by the root
 * layout beneath every screen, verbatim.
 */
export function DisclaimerFooter() {
  return (
    <footer className="border-t border-border-subtle">
      <p className="mx-auto w-full max-w-md px-4 py-5 text-center text-xs text-subtle">
        Analytical tool, not investment advice. No funds are moved. Inspection is not execution.
      </p>
    </footer>
  );
}
