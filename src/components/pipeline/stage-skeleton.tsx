import { RUN_DEADLINE_SECONDS, PIPELINE_STAGES } from "@/lib/state-machine";

/**
 * The in-flight pipeline view (SPEC-FE §3/§4): the stage order as an
 * indeterminate record — server-side stage breadcrumbs are not observable
 * over the frozen §8 contract — plus elapsed time against the bounded 90s
 * deadline, so waiting reads as bounded, not hung. Purely presentational:
 * no timer here ever changes the pipeline phase.
 */
export function StageSkeleton({ elapsedSeconds }: { elapsedSeconds: number }) {
  return (
    <section
      aria-label="Pipeline progress"
      aria-busy="true"
      className="flex flex-col gap-3 rounded-md border border-border bg-card p-4"
    >
      <p className="flex items-center gap-2 text-sm">
        <span aria-hidden="true" className="size-1.5 motion-safe:animate-pulse rounded-full bg-emphasis" />
        Running the pipeline: one blocking pass; the receipt carries every measured value.
      </p>
      <ol aria-label="Stages" className="flex flex-wrap gap-x-3 gap-y-1">
        {PIPELINE_STAGES.map((stage) => (
          <li key={stage} className="font-mono text-xs text-subtle">
            {stage}
          </li>
        ))}
      </ol>
      <p className="text-sm text-subtle">
        Elapsed{" "}
        <span className="font-mono tabular-nums text-foreground">{elapsedSeconds}s</span> of{" "}
        {RUN_DEADLINE_SECONDS}s bound
      </p>
    </section>
  );
}
