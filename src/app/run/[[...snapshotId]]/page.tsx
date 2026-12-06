import { RunView } from "@/components/pipeline/run-view";

/**
 * The run route (SPEC-UIUX §2): an optional catch-all so both `/run` (fresh
 * run from `?demo=1` / `?positionMint=…` / `?scenario=…`) and `/run/{snapshotId}`
 * (stored-pipeline replay) resolve. The page only parses the URL into props —
 * the client view owns every fetch and every pipeline transition.
 */
export default async function RunPage({
  params,
  searchParams,
}: {
  params: Promise<{ snapshotId?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ snapshotId }, query] = await Promise.all([params, searchParams]);
  const first = (value: string | string[] | undefined): string | undefined => {
    const segment = Array.isArray(value) ? value[0] : value;
    return segment === undefined || segment === "" ? undefined : segment;
  };
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 py-16">
      <RunView
        snapshotId={snapshotId === undefined || snapshotId.length !== 1 ? undefined : snapshotId[0]}
        demo={first(query.demo) === "1"}
        positionMint={first(query.positionMint)}
        scenario={first(query.scenario)}
      />
    </main>
  );
}
