// Task 63 addendum: the demo-candidate route memoizes the last successful
// payload for DEMO_CANDIDATE_TTL_MS and dedups concurrent cold/expired
// walks. Honesty: §2 is deterministic same-inputs→same-output, so the memo
// serves a deterministic walk over ≤10-min-old state — it exists to spare
// the Helius free tier, not to mask a changing answer.
// The discovery layer is mocked so the test counts walks, not RPC calls.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GET as DemoCandidateGet } from "@/app/api/demo-candidate/route";

const walk = vi.fn();

vi.mock("@/pipeline/discovery", () => ({
  deterministicCandidate: (...args: unknown[]) => walk(...args),
}));

vi.mock("@/app/api/_handler", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  depsForRequest: () => ({ cg: {}, rpc: {}, nowUtc: () => "2026-12-07T00:00:00Z" }),
}));

// The mocks must be registered before the route module loads (and its memo
// state exists), so the per-test import in beforeEach stays dynamic —
// vitest hoists vi.mock calls above static imports regardless of order.

const WALKED = {
  ok: true,
  candidate: {
    pool: { poolAddress: "PoolAddr1111111111111111111111111111111111" },
    position: { positionMint: "MintAddr11111111111111111111111111111111111", activeShare: "0.5" },
  },
  rejections: [{ poolAddress: "TrailAddr11111111111111111111111111111111111", reason: "no_positions" }],
};

function demoRequest(): Request {
  return new Request("https://lpverdict.test/api/demo-candidate");
}

describe("GET /api/demo-candidate TTL memo", () => {
  let GET: typeof DemoCandidateGet;

  beforeEach(async () => {
    vi.resetModules();
    // Re-import per test: the route's memo is module state, and each case
    // needs a cold route. vi.mock factories re-apply on fresh loads.
    ({ GET } = await import("@/app/api/demo-candidate/route"));
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T00:00:00Z"));
    walk.mockReset();
    walk.mockResolvedValue(WALKED);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("walks once on a cold route, then serves the identical payload with zero walks within the TTL", async () => {
    const first = await GET(demoRequest());
    expect(first.status).toBe(200);
    expect(walk).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-12-07T00:09:59Z")); // 1 ms inside the TTL
    const second = await GET(demoRequest());
    expect(second.status).toBe(200);
    expect(walk).toHaveBeenCalledTimes(1);
    expect(await second.json()).toEqual(await first.json());
  });

  it("walks again after the TTL expires", async () => {
    await GET(demoRequest());
    expect(walk).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-12-07T00:10:00Z")); // TTL boundary: expired
    await GET(demoRequest());
    expect(walk).toHaveBeenCalledTimes(2);
  });

  it("keys the memo by scenario, so a fixture request does not serve the live memo", async () => {
    await GET(demoRequest());
    vi.setSystemTime(new Date("2026-12-07T00:01:00Z"));
    await GET(new Request("https://lpverdict.test/api/demo-candidate?scenario=demo"));
    expect(walk).toHaveBeenCalledTimes(2);
  });

  it("runs one walk for concurrent cold GETs — the second joins the in-flight walk", async () => {
    const { promise, resolve } = Promise.withResolvers<typeof WALKED>();
    walk.mockImplementationOnce(() => promise);
    const first = GET(demoRequest());
    const second = GET(demoRequest());
    expect(walk).toHaveBeenCalledTimes(1); // second call joined, no new walk
    resolve(WALKED);
    const [a, b] = await Promise.all([first, second]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(await b.json()).toEqual(await a.json());
    expect(walk).toHaveBeenCalledTimes(1);
  });

  it("abandons a walk past the join ceiling and recovers with a fresh walk", async () => {
    const stuck = Promise.withResolvers<typeof WALKED>();
    walk.mockImplementationOnce(() => stuck.promise);
    const hung = GET(demoRequest());
    hung.catch(() => {}); // the abandoned walk's response never matters
    expect(walk).toHaveBeenCalledTimes(1);

    // Past WALK_JOIN_CEILING_MS the stalled slot is discarded: the next GET
    // walks afresh and responds, even though the first walk never settles.
    vi.setSystemTime(new Date("2026-12-07T00:00:31Z"));
    const fresh = Promise.withResolvers<typeof WALKED>();
    walk.mockImplementationOnce(() => fresh.promise);
    const recovered = GET(demoRequest());
    expect(walk).toHaveBeenCalledTimes(2);
    fresh.resolve(WALKED);
    const recovery = await recovered;
    expect(recovery.status).toBe(200);
    expect(await recovery.json()).toEqual({
      ok: true,
      candidate: {
        poolAddress: WALKED.candidate.pool.poolAddress,
        positionMint: WALKED.candidate.position.positionMint,
        activeShare: WALKED.candidate.position.activeShare,
      },
      rejections: WALKED.rejections,
    });

    // The stale walk's late REJECTION is detached: no crash, and the memo
    // keeps the fresh walk's payload — a third GET stays a cache hit.
    stuck.reject(new Error("stale walk failed late"));
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(new Date("2026-12-07T00:00:32Z"));
    const third = await GET(demoRequest());
    expect(third.status).toBe(200);
    expect(walk).toHaveBeenCalledTimes(2);
  });

  it("discards a stale walk's late success — only the current slot's walk primes the memo", async () => {
    const stale = Promise.withResolvers<typeof WALKED>();
    walk.mockImplementationOnce(() => stale.promise);
    const hung = GET(demoRequest());
    hung.catch(() => {});
    expect(walk).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-12-07T00:00:31Z"));
    const fresh = Promise.withResolvers<typeof WALKED>();
    walk.mockImplementationOnce(() => fresh.promise);
    const recovered = GET(demoRequest());
    expect(walk).toHaveBeenCalledTimes(2);
    fresh.resolve(WALKED);
    expect((await recovered).status).toBe(200);

    // The abandoned walk succeeds late with a different mint; it must not
    // re-prime or overwrite the memo the fresh walk already primed.
    stale.resolve({
      ...WALKED,
      candidate: { pool: WALKED.candidate.pool, position: { ...WALKED.candidate.position, positionMint: "STALE" } },
    });
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(new Date("2026-12-07T00:00:32Z"));
    const third = await GET(demoRequest());
    expect(third.status).toBe(200);
    const body = (await third.json()) as { candidate: { positionMint: string } };
    expect(body.candidate.positionMint).toBe(WALKED.candidate.position.positionMint);
    expect(walk).toHaveBeenCalledTimes(2);
  });
});
