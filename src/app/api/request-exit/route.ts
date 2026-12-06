/**
 * POST /api/request-exit (Task 39): the explicit, separate request-EXIT
 * acknowledgment (SPEC-FE §9 Flow D). It stores its own receipt with its
 * own `requestExitReceiptHash` — the §4 scope is the model version plus
 * the snapshot it attests, so the hash is deterministic and a repeat
 * request returns the stored receipt unchanged — and it never mutates the
 * stored verdict.
 */

import { z } from "zod";

import { MODEL_VERSION } from "@/econ/verdict";
import { hashScope } from "@/lib/hash";
import { canonicalJson, type JsonValue } from "@/lib/canonical";
import { RequestExitReceiptSchema } from "@/schema/receipt";
import { depsForRequest, errorResponse, notFoundResponse, parseJsonBody } from "../_handler";

export const runtime = "nodejs";

const RequestExitBodySchema = z.object({
  snapshotId: z.string().min(1),
});

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await parseJsonBody(request, RequestExitBodySchema);
    const deps = depsForRequest(request);
    if ((await deps.store.getSnapshot(body.snapshotId)) === null) {
      return notFoundResponse();
    }
    const stored = await deps.store.getReceipt(body.snapshotId, "request-exit");
    if (stored !== null) {
      return Response.json(RequestExitReceiptSchema.parse(JSON.parse(stored.payload)));
    }
    const requestExitReceiptHash = hashScope({ modelVersion: MODEL_VERSION, snapshotId: body.snapshotId });
    const receipt = RequestExitReceiptSchema.parse({
      snapshotId: body.snapshotId,
      requestExitReceiptHash,
      createdAtUtc: deps.nowUtc(),
    });
    await deps.store.putReceipt(
      body.snapshotId,
      "request-exit",
      requestExitReceiptHash,
      canonicalJson(receipt as unknown as JsonValue),
    );
    return Response.json(receipt);
  } catch (error) {
    return errorResponse(error);
  }
}
