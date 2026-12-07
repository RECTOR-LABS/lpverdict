// Task 63 micro-fix #2: the demo-candidate route's L2 cache — the lane's
// own store (Turso in production, file-backed locally), one row per
// scenario key ("live" live) — so one walk per DEMO_CANDIDATE_TTL_MS serves
// all instances; the per-instance memo stays as L1. The store is mocked at
// the depsForRequest seam (the route reaches it through deps.store), so the
// tests assert cache reads/writes and walk counts, never RPC.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GET as DemoCandidateGet } from "@/app/api/demo-candidate/route";

const walk = vi.fn();

vi.mock("@/pipeline/discovery", () => ({
  deterministicCandidate: (...args: unknown[]) => walk(...args),
}));

const store = {
  getCandidateCache: vi.fn<() => Promise<{ payload: string; updatedUtc: string } | null>>(),
  putCandidateCache: vi.fn<() => Promise<void>>(),
};

vi.mock("@/app/api/_handler", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  depsForRequest: () => ({ cg: {}, rpc: {}, nowUtc: () => "2026-12-07T00:00:00Z", store }),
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

const PAYLOAD = {
  ok: true,
  candidate: {
    poolAddress: WALKED.candidate.pool.poolAddress,
    positionMint: WALKED.candidate.position.positionMint,
    activeShare: WALKED.candidate.position.activeShare,
  },
  rejections: WALKED.rejections,
};

function demoRequest(scenario = ""): Request {
  const suffix = scenario === "" ? "" : `?scenario=${scenario}`;
  return new Request(`https://lpverdict.test/api/demo-candidate${suffix}`);
}

describe("GET /api/demo-candidate L2 store cache", () => {
  let GET: typeof DemoCandidateGet;

  beforeEach(async () => {
    vi.resetModules();
    ({ GET } = await import("@/app/api/demo-candidate/route"));
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T00:01:00Z"));
    walk.mockReset();
    walk.mockResolvedValue(WALKED);
    store.getCandidateCache.mockReset();
    store.putCandidateCache.mockReset();
    store.putCandidateCache.mockResolvedValue();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("serves a within-TTL row with zero walks and no upsert", async () => {
    store.getCandidateCache.mockResolvedValue({
      payload: JSON.stringify(PAYLOAD),
      updatedUtc: "2026-12-07T00:00:30Z", // 30 s old, inside the 10-min TTL
    });
    const response = await GET(demoRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(PAYLOAD);
    expect(walk).not.toHaveBeenCalled();
    expect(store.putCandidateCache).not.toHaveBeenCalled();
  });

  it("ages the memo by the row's age — combined staleness never exceeds one TTL", async () => {
    // Row is 9 min old at request time; the memo must inherit that age, so
    // everything expires 1 min later (not 10 min after the L2 hit).
    store.getCandidateCache.mockResolvedValue({
      payload: JSON.stringify(PAYLOAD),
      updatedUtc: "2026-12-06T23:52:00Z",
    });
    const first = await GET(demoRequest());
    expect(first.status).toBe(200);
    expect(walk).not.toHaveBeenCalled();

    // 1 ms before the row's TTL boundary: still a zero-walk cache hit.
    vi.setSystemTime(new Date("2026-12-07T00:01:59.999Z")); // row age 09:59.999
    const withinTtl = await GET(demoRequest());
    expect(withinTtl.status).toBe(200);
    expect(walk).not.toHaveBeenCalled();

    // 1 ms past it: both layers are stale — a fresh walk runs and upserts.
    vi.setSystemTime(new Date("2026-12-07T00:02:00.001Z")); // row age 10:00.001
    const expired = await GET(demoRequest());
    expect(expired.status).toBe(200);
    expect(walk).toHaveBeenCalledTimes(1);
    expect(store.putCandidateCache).toHaveBeenCalledTimes(1);
  });

  it("walks on an expired row and upserts the fresh payload", async () => {
    store.getCandidateCache.mockResolvedValue({
      payload: JSON.stringify(PAYLOAD),
      updatedUtc: "2026-12-06T23:50:00Z", // 11 min old: past the TTL
    });
    const response = await GET(demoRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(PAYLOAD);
    expect(walk).toHaveBeenCalledTimes(1);
    expect(store.putCandidateCache).toHaveBeenCalledTimes(1);
    expect(store.putCandidateCache).toHaveBeenCalledWith("live", JSON.stringify(PAYLOAD), expect.any(String));
  });

  it("walks on an absent row", async () => {
    store.getCandidateCache.mockResolvedValue(null);
    const response = await GET(demoRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(PAYLOAD);
    expect(walk).toHaveBeenCalledTimes(1);
    expect(store.putCandidateCache).toHaveBeenCalledTimes(1);
  });

  it("degrades to a normal walk when the store throws on read and on write", async () => {
    store.getCandidateCache.mockRejectedValue(new Error("store read failed"));
    store.putCandidateCache.mockRejectedValue(new Error("store write failed"));
    const response = await GET(demoRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(PAYLOAD);
    expect(walk).toHaveBeenCalledTimes(1);
  });

  it("keys rows by scenario — a fixture request reads and writes its own key", async () => {
    store.getCandidateCache.mockResolvedValue(null);
    await GET(demoRequest("demo"));
    expect(store.getCandidateCache).toHaveBeenCalledWith("demo");
    expect(store.putCandidateCache).toHaveBeenCalledWith("demo", expect.any(String), expect.any(String));
  });
});
