/**
 * GET /api/demo-candidate (Task 39): the §2 discovery walk only — CoinGecko
 * and RPC reads, no verdict, no snapshot. The landing screen prints the demo
 * position mint from this response instead of hard-coding it; both outcomes
 * are 200s (a typed no-candidate failure is an honest empty state, not a
 * transport problem).
 */

import { deterministicCandidate } from "@/pipeline/discovery";
import { discoveryDeps } from "@/pipeline/engine";
import { depsForRequest, errorResponse } from "../_handler";

export const runtime = "nodejs";
// The discovery walk paginates CoinGecko and reads RPC (no verdict, no
// snapshot); it gets the same declared ceiling as POST /api/verdict.
export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  try {
    const deps = depsForRequest(request);
    const walked = await deterministicCandidate(discoveryDeps(deps.cg, deps.rpc, deps.nowUtc));
    if (!walked.ok) {
      return Response.json({ ok: false, failure: walked.failure });
    }
    return Response.json({
      ok: true,
      candidate: {
        poolAddress: walked.candidate.pool.poolAddress,
        positionMint: walked.candidate.position.positionMint,
        activeShare: walked.candidate.position.activeShare,
      },
      rejections: walked.rejections,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
