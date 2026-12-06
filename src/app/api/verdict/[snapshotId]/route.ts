/**
 * GET /api/verdict/{snapshotId} (Task 39): stored-receipt replay. The §4
 * mandate is that replay re-derives the hashes from the stored snapshot —
 * `replayVerdict` proves that and returns the stored receipt — so an
 * integrity failure is a loud 500, a missing row a 404, and the receipt
 * itself the `{ class: "receipt", receipt }` shape the run view parses as
 * a `VerdictResponse`.
 */

import { replayVerdict } from "@/pipeline/engine";
import { depsForRequest, errorResponse, notFoundResponse } from "../../_handler";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ snapshotId: string }> },
): Promise<Response> {
  try {
    const { snapshotId } = await context.params;
    const deps = depsForRequest(request);
    if (
      (await deps.store.getSnapshot(snapshotId)) === null ||
      (await deps.store.getReceipt(snapshotId, "verdict")) === null
    ) {
      return notFoundResponse();
    }
    const receipt = await replayVerdict(snapshotId, deps);
    return Response.json({ class: "receipt", receipt });
  } catch (error) {
    return errorResponse(error);
  }
}
