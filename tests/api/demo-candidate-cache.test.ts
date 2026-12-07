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
});
