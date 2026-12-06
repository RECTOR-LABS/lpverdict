import Link from "next/link";

/**
 * The typed-rejection legend link (SPEC-UIUX §4 screen 1): one click from the
 * input to the plain-language definitions of every verdict term and typed
 * state (§5).
 */
export function RejectionLegendLink() {
  return (
    <Link
      href="/legend"
      className="text-sm text-subtle underline decoration-border-subtle underline-offset-2 transition-colors duration-150 ease-out-expo hover:text-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      Plain-language legend: verdict terms and typed states
    </Link>
  );
}
