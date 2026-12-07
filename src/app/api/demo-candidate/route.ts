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

/** Memo TTL for the last successful demo payload (10 minutes, const). */
const DEMO_CANDIDATE_TTL_MS = 10 * 60 * 1000;

/**
 * Last successful response payload, keyed by scenario ("" = live). Honest by
 * construction: `deterministicCandidate` is deterministic by name — within
 * the TTL the cached payload is the same mint a fresh walk would return, so
 * serving it saves the walk's CoinGecko/RPC quota (the Helius free tier is
 * the production bottleneck) without aging the landing chip beyond truth.
 * The ≤10-min-staleness label idea was WAIVED of record: §2 determinism
 * makes a ≤10-min-old result truthful, so the landing copy is unchanged.
 */
let memo: { scenario: string; payload: unknown; at: number } | null = null;

export async function GET(request: Request): Promise<Response> {
  const scenario = new URL(request.url).searchParams.get("scenario") ?? "";
  if (memo !== null && memo.scenario === scenario && Date.now() - memo.at < DEMO_CANDIDATE_TTL_MS) {
    return Response.json(memo.payload);
  }
  try {
    const deps = depsForRequest(request);
    const walked = await deterministicCandidate(discoveryDeps(deps.cg, deps.rpc, deps.nowUtc));
    if (!walked.ok) {
      return Response.json({ ok: false, failure: walked.failure });
    }
    const payload = {
      ok: true,
      candidate: {
        poolAddress: walked.candidate.pool.poolAddress,
        positionMint: walked.candidate.position.positionMint,
        activeShare: walked.candidate.position.activeShare,
      },
      rejections: walked.rejections,
    };
    memo = { scenario, payload, at: Date.now() };
    return Response.json(payload);
  } catch (error) {
    // Transport failures (typed 503) and internal errors are never cached —
    // only a successful walk primes the memo.
    return errorResponse(error);
  }
}
