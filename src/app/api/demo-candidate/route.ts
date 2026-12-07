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
 * Last successful response payload, keyed by scenario ("" = live). Honest:
 * §2 is deterministic same-inputs→same-output, so the memo serves a
 * deterministic walk over ≤10-min-old state — a fresh walk minutes later
 * sees moved volumes/positions and could pick another candidate, and the
 * staleness-label idea was WAIVED of record on that basis (no landing copy
 * change; the chip prints the selected mint without a freshness qualifier).
 * Serving it also saves the walk's CoinGecko/RPC quota — the Helius free
 * tier is the production bottleneck.
 */
let memo: { scenario: string; payload: unknown; at: number } | null = null;

/** A walk reduced to its response payload shape; `ok:false` is the honest typed no-candidate outcome. */
type WalkOutcome =
  | { ok: true; payload: { ok: true; candidate: Record<string, string>; rejections: unknown[] } }
  | { ok: false; payload: { ok: false; failure: unknown } };

/** Shared cold/expired walk, keyed like `memo`; dedups concurrent GETs so a landing burst runs one walk, not N (N walks on a rate-limited free tier mostly 503). */
let inflight: { scenario: string; walked: Promise<WalkOutcome> } | null = null;

export async function GET(request: Request): Promise<Response> {
  const scenario = new URL(request.url).searchParams.get("scenario") ?? "";
  if (memo !== null && memo.scenario === scenario && Date.now() - memo.at < DEMO_CANDIDATE_TTL_MS) {
    return Response.json(memo.payload);
  }
  try {
    const deps = depsForRequest(request);
    let outcome: WalkOutcome;
    if (inflight !== null && inflight.scenario === scenario) {
      outcome = await inflight.walked;
    } else {
      const walked = deterministicCandidate(discoveryDeps(deps.cg, deps.rpc, deps.nowUtc)).then(
        (result): WalkOutcome =>
          result.ok
            ? {
                ok: true,
                payload: {
                  ok: true,
                  candidate: {
                    poolAddress: result.candidate.pool.poolAddress,
                    positionMint: result.candidate.position.positionMint,
                    activeShare: result.candidate.position.activeShare,
                  },
                  rejections: result.rejections,
                },
              }
            : { ok: false, payload: { ok: false, failure: result.failure } },
      );
      inflight = { scenario, walked };
      outcome = await walked;
    }
    if (!outcome.ok) {
      return Response.json(outcome.payload);
    }
    memo = { scenario, payload: outcome.payload, at: Date.now() };
    return Response.json(outcome.payload);
  } catch (error) {
    // Transport failures (typed 503) and internal errors are never cached —
    // only a successful walk primes the memo.
    return errorResponse(error);
  } finally {
    inflight = null;
  }
}
