/**
 * POST /api/inspect (Task 39): the single inspection of one stored run.
 * The body carries the snapshot id and an advisory action; the server
 * selects the target. `runInspection`'s outcomes map directly: receipt or
 * typed failure at 200 (a typed failure is evidence, never an error to
 * suppress), the spent/mismatch rejections at 409 in the `InspectRejected`
 * shape, a missing run at 404, and the stored verdict is never mutated.
 */

import { z } from "zod";

import { runInspection } from "@/pipeline/inspect";
import { Action, InspectRejectedSchema } from "@/schema/receipt";
import { depsForRequest, errorResponse, notFoundResponse, parseJsonBody } from "../_handler";

export const runtime = "nodejs";
// The inspection re-runs snapshot work (≤3 attempts within a 90 s window,
// SPEC-BE §5) plus the simulation; a platform timeout here would spend the
// one-per-run inspection budget mid-flight, so the declared ceiling is
// wider than the verdict route's plan-pinned 60.
export const maxDuration = 120;

const InspectBodySchema = z.object({
  snapshotId: z.string().min(1),
  action: Action.optional(),
});

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await parseJsonBody(request, InspectBodySchema);
    const deps = depsForRequest(request);
    if (
      (await deps.store.getSnapshot(body.snapshotId)) === null ||
      (await deps.store.getReceipt(body.snapshotId, "verdict")) === null
    ) {
      return notFoundResponse();
    }
    const result = await runInspection(body.snapshotId, body.action ?? null, deps);
    // The two rejected codes are a 409 in the InspectRejected shape; the
    // failure enum never overlaps them, so the schema is an exact test.
    if (InspectRejectedSchema.safeParse(result).success) {
      return Response.json(result, { status: 409 });
    }
    return Response.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
