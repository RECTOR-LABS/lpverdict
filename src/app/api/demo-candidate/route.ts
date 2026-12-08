/**
 * GET /api/demo-candidate (Task 39): the §2 discovery walk only — CoinGecko
 * and RPC reads, no verdict, no snapshot. The landing screen prints the demo
 * position mint from this response instead of hard-coding it; both outcomes
 * are 200s (a typed no-candidate failure is an honest empty state, not a
 * transport problem).
 */

import { deterministicCandidate } from "@/pipeline/discovery";
import { discoveryDeps } from "@/pipeline/engine";
import { demoCandidateTtlMs } from "@/lib/demo-candidate-ttl";
import { depsForRequest, errorResponse } from "../_handler";

export const runtime = "nodejs";
// The discovery walk paginates CoinGecko and reads RPC (no verdict, no
// snapshot); it gets the same declared ceiling as POST /api/verdict.
export const maxDuration = 60;

/** Memo TTL for the last successful demo payload (env-gated; default 10 min). */
const DEMO_CANDIDATE_TTL_MS = demoCandidateTtlMs();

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

/** Joiners attach to an in-flight walk no older than this; older slots are
 * abandoned and a fresh walk starts (comfortably under the route's 60 s
 * maxDuration, so a stalled/killed walk cannot wedge the slot forever). */
const WALK_JOIN_CEILING_MS = 30_000;

/** Shared cold/expired walk, keyed like `memo`; dedups concurrent GETs so a landing burst runs one walk, not N (N walks on a rate-limited free tier mostly 503). `token` identifies the slot's owner: only the current slot's walk primes `memo`, and a leader whose walk outlives its slot never re-primes. */
let inflight: {
  scenario: string;
  walked: Promise<WalkOutcome>;
  startedAt: number;
  token: object;
} | null = null;

export async function GET(request: Request): Promise<Response> {
  const scenario = new URL(request.url).searchParams.get("scenario") ?? "";
  if (memo !== null && memo.scenario === scenario && Date.now() - memo.at < DEMO_CANDIDATE_TTL_MS) {
    return Response.json(memo.payload);
  }
  // A joiner within the ceiling mirrors the shared walk's payload; the
  // leader owns memo priming, so the joiner only awaits and responds.
  const shared =
    inflight !== null &&
    inflight.scenario === scenario &&
    Date.now() - inflight.startedAt < WALK_JOIN_CEILING_MS
      ? inflight
      : null;
  let token: object | null = null;
  try {
    if (shared !== null) {
      return Response.json((await shared.walked).payload);
    }
    // A replaced slot's walk may settle long after everyone stopped
    // awaiting it (stalled upstream, maxDuration kill); detach its rejection
    // so it can never surface as unhandled.
    if (inflight !== null) {
      inflight.walked.catch(() => {});
    }
    const deps = depsForRequest(request);
    // L2 — the cross-instance layer in the lane's own store (Turso in
    // production, file-backed locally): a row inside the same TTL serves
    // the stored payload with zero RPC, so one walk per 10 minutes serves
    // all instances under real landing traffic. depsForRequest performs no
    // RPC, so a hit still costs nothing but env reads. A cache-layer
    // failure (absent table, store outage, corrupt row) degrades to the
    // walk — never a 500.
    const cacheKey = scenario === "" ? "live" : scenario;
    let cached: unknown;
    let cacheHit = false;
    let rowAgeMs = Number.NaN;
    try {
      const row = await deps.store.getCandidateCache(cacheKey);
      rowAgeMs = row === null ? Number.NaN : Date.now() - Date.parse(row.updatedUtc);
      if (row !== null && Number.isFinite(rowAgeMs) && rowAgeMs >= 0 && rowAgeMs < DEMO_CANDIDATE_TTL_MS) {
        cached = JSON.parse(row.payload);
        cacheHit = true;
      }
    } catch {
      // Cache read degraded: walk as today.
    }
    if (cacheHit) {
      // The memo inherits the row's age, so L1 expires exactly when the L2
      // row would — combined staleness stays bounded by the one TTL, never
      // TTL + TTL.
      memo = { scenario, payload: cached, at: Date.now() - rowAgeMs };
      return Response.json(cached);
    }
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
    token = {};
    inflight = { scenario, walked, startedAt: Date.now(), token };
    const outcome = await walked;
    // Prime only while this walk still owns the slot: a walk abandoned past
    // the join ceiling (or a leader whose invocation is dying) must not
    // overwrite a memo a newer walk already primed.
    if (outcome.ok && inflight !== null && inflight.token === token) {
      memo = { scenario, payload: outcome.payload, at: Date.now() };
      // Same for the L2 row: only the slot owner writes it, and a store
      // failure degrades silently — the memo still serves this instance.
      try {
        await deps.store.putCandidateCache(cacheKey, JSON.stringify(outcome.payload), new Date().toISOString());
      } catch {
        // Cache write degraded: the response is unaffected.
      }
    }
    return Response.json(outcome.payload);
  } catch (error) {
    // Transport failures (typed 503) and internal errors are never cached —
    // only a successful walk primes the memo.
    return errorResponse(error);
  } finally {
    if (token !== null && inflight !== null && inflight.token === token) {
      inflight = null;
    }
  }
}
