/**
 * GET /api/evidence/{snapshotId} (Task 39): the stored verdict receipt's
 * `SourceManifest` — endpoint ledger, RPC context slots, quota pair and
 * the CoinGecko attribution block. The manifest is telemetry only: it
 * carries no credential material, so the response is secret-free by
 * construction.
 */

import { parseVerdictReceipt } from "@/schema/receipt";
import { depsForRequest, errorResponse, notFoundResponse } from "../../_handler";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ snapshotId: string }> },
): Promise<Response> {
  try {
    const { snapshotId } = await context.params;
    const deps = depsForRequest(request);
    const stored = await deps.store.getReceipt(snapshotId, "verdict");
    if (stored === null) {
      return notFoundResponse();
    }
    const receipt = parseVerdictReceipt(JSON.parse(stored.payload));
    return Response.json(receipt.manifest);
  } catch (error) {
    return errorResponse(error);
  }
}
