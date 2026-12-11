// Cross-model follow-up (Vercel execution-time-limit email, 32 hits / 7 days):
// the demo-candidate leader used to await the discovery walk unbounded — a
// deep walk (multi-hour class at a paced free-tier key) died at the route's
// 60 s maxDuration and the judge's landing got a transport error, with the
// memo/cache never primed. The route now races the walk (mirroring the
// verdict route's burn-proof race) and lands the honest typed no-candidate
// outcome BEFORE the platform kill. These tests pin that contract.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GET as DemoCandidateGet } from "@/app/api/demo-candidate/route";

const walk = vi.fn();

vi.mock("@/pipeline/discovery", () => ({
  deterministicCandidate: (...args: unknown[]) => walk(...args),
}));

vi.mock("@/app/api/_handler", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  depsForRequest: () => ({ cg: {}, rpc: {}, nowUtc: () => "2026-12-12T00:00:00Z" }),
}));

// The mocks must be registered before the route module loads, and the route
// holds memo/inflight MODULE state — each test needs a cold module, which is
// why the per-test import in beforeEach stays dynamic (static import would
// share one warm module across tests and the state resets would be void).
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

describe("GET /api/demo-candidate response race", () => {
  let GET: typeof DemoCandidateGet;

  beforeEach(async () => {
    vi.resetModules();
    ({ GET } = await import("@/app/api/demo-candidate/route"));
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T00:00:00Z"));
    walk.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("a deep (never-settling) walk lands the honest typed 200 before the 60 s platform kill", async () => {
    walk.mockReturnValue(new Promise(() => {}));
    const pending = GET(demoRequest());
    await vi.advanceTimersByTimeAsync(45_000);
    const res = await pending;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, failure: { code: "DISCOVERY_UNSUPPORTED" } });
    expect(walk).toHaveBeenCalledTimes(1);
  });

  it("a joiner inside the ceiling shares the slot and lands the same typed 200 with one walk total", async () => {
    walk.mockReturnValue(new Promise(() => {}));
    const leader = GET(demoRequest());
    await vi.advanceTimersByTimeAsync(5_000);
    const joiner = GET(demoRequest());
    await vi.advanceTimersByTimeAsync(40_000);
    const [leaderRes, joinerRes] = await Promise.all([leader, joiner]);
    expect(leaderRes.status).toBe(200);
    expect(joinerRes.status).toBe(200);
    const typed = { ok: false, failure: { code: "DISCOVERY_UNSUPPORTED" } };
    expect(await leaderRes.json()).toEqual(typed);
    expect(await joinerRes.json()).toEqual(typed);
    expect(walk).toHaveBeenCalledTimes(1);
  });

  it("a fast walk is unaffected: ok payload, memo primed, TTL serves it with zero extra walks", async () => {
    walk.mockResolvedValue(WALKED);
    const first = await GET(demoRequest());
    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body.ok).toBe(true);
    expect(body.candidate.positionMint).toBe("MintAddr11111111111111111111111111111111111");
    vi.setSystemTime(new Date("2026-12-12T00:09:59Z")); // 1 ms inside the TTL
    const second = await GET(demoRequest());
    expect(second.status).toBe(200);
    expect(walk).toHaveBeenCalledTimes(1);
  });

  it("a slow walk that settles after the ceiling never primes the memo", async () => {
    const { promise, resolve: resolveWalk } = Promise.withResolvers<unknown>();
    walk.mockReturnValue(promise);
    const pending = GET(demoRequest());
    await vi.advanceTimersByTimeAsync(45_000);
    const res = await pending;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, failure: { code: "DISCOVERY_UNSUPPORTED" } });
    // The walk finally settles — but the slot was lost with the response, so
    // the outcome must not prime the memo for the next landing.
    resolveWalk(WALKED);
    vi.setSystemTime(new Date("2026-12-12T00:01:00Z"));
    await vi.advanceTimersByTimeAsync(0);
    await GET(demoRequest());
    expect(walk).toHaveBeenCalledTimes(2);
  });
});
