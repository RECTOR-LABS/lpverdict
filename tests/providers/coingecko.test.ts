import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  BudgetExceededError,
  CoinGeckoClient,
  CoinGeckoHttpError,
  CursorFailureError,
} from "@/providers/coingecko";

const TEST_API_KEY = "cg-test-key-never-in-urls";

interface DexesShape {
  data: Array<{ id: string }>;
}

const createdFixtureDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await Promise.all(
    createdFixtureDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function jsonResponse(
  body: unknown,
  init?: { status?: number; headers?: Record<string, string> },
): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
}

async function makeFixtureDir(files: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "lpverdict-cg-fixture-"));
  for (const [name, body] of Object.entries(files)) {
    await writeFile(path.join(dir, name), JSON.stringify(body));
  }
  createdFixtureDirs.push(dir);
  return dir;
}

describe("CoinGeckoClient network mode (stubbed fetch)", () => {
  beforeEach(() => {
    // vitest.config.ts sets LPVERDICT_FIXTURE_DIR globally; network-mode tests
    // neutralize it so the client constructs against the (stubbed) network.
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", "");
  });

  it("serves two identical gets within the TTL with exactly one HTTP call", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ id: "orca" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    const first = await client.get<DexesShape>("networks/solana/dexes");
    const second = await client.get<DexesShape>("networks/solana/dexes");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  // Fake timers drive the cache clock deterministically: advance past the
  // 15s current-data TTL but stay far inside 24h, then watch which endpoint
  // refetches.
  it("expires current composition paths after the 15s TTL", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ id: "pool" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    for (const pathName of ["networks/solana/pools", "networks/solana/dexes/orca/pools"]) {
      await client.get(pathName);
      vi.advanceTimersByTime(16_000); // beyond the 15s current-data TTL
      await client.get(pathName);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      fetchMock.mockClear();
    }
  });

  it("keeps the dexes list cached at the 24h TTL", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ id: "orca" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    await client.get("networks/solana/dexes");
    vi.advanceTimersByTime(60 * 60 * 1000); // 1 hour: past 15s, well within 24h
    await client.get("networks/solana/dexes");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the networks list cached at the 24h TTL", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ id: "solana" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    await client.get("networks");
    vi.advanceTimersByTime(60 * 60 * 1000); // 1 hour: past 15s, well within 24h
    await client.get("networks");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // Real timers by design: the test measures genuine in-flight overlap of a
  // delayed fetch against the semaphore — fake timers would fabricate the
  // overlap they are supposed to expose.
  it("keeps peak in-flight requests at four or fewer with ten parallel gets", async () => {
    let inFlight = 0;
    let peak = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 25);
      await promise;
      inFlight -= 1;
      return jsonResponse({ url: String(input) });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => client.get(`probe/path/${i}`)),
    );

    expect(results).toHaveLength(10);
    expect(peak).toBeGreaterThan(1); // the calls actually overlapped
    expect(peak).toBeLessThanOrEqual(4);
  });

  // Real timers by design: the spec behavior under test is honoring a
  // wall-clock Retry-After delay; faking the clock would not exercise it.
  it("retries a 429 once after the Retry-After delay and succeeds", async () => {
    const callTimes: number[] = [];
    const fetchMock = vi.fn(async () => {
      callTimes.push(Date.now());
      if (callTimes.length === 1) {
        return jsonResponse({ error: "rate limited" }, { status: 429, headers: { "retry-after": "1" } });
      }
      return jsonResponse({ data: [{ id: "orca" }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    const body = await client.get<DexesShape>("networks/solana/dexes");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(callTimes[1] - callTimes[0]).toBeGreaterThanOrEqual(1000);
    expect(body).toEqual({ data: [{ id: "orca" }] });
  });

  it("never retries a 400", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: "bad request" }, { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    const outcome = client.get("networks/solana/dexes");

    await expect(outcome).rejects.toBeInstanceOf(CoinGeckoHttpError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends the key only in the x-cg-pro-api-key header, never in the URL", async () => {
    let requestUrl = "";
    let requestHeaders = new Headers();
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      requestUrl = String(input);
      requestHeaders = new Headers(init?.headers);
      return jsonResponse({ data: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    await client.get("networks/solana/dexes");

    expect(requestUrl).not.toContain(TEST_API_KEY);
    expect(requestHeaders.get("x-cg-pro-api-key")).toBe(TEST_API_KEY);
  });

  it("throws the typed budget error before a third HTTP call", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });
    client.startRunBudget(2);

    await client.get("run/path/one");
    await client.get("run/path/two");
    const third = client.get("run/path/three");

    await expect(third).rejects.toBeInstanceOf(BudgetExceededError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("restarts from a refetched page 1 on a rejected cursor, then surfaces CursorFailureError", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("cursor=")) {
        return jsonResponse({ error: "cursor rejected" }, { status: 400 });
      }
      return jsonResponse({ data: [{ id: "pool-1" }], cursor: "c1" });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    const outcome = client.paginate<{ id: string }>("networks/solana/pools");

    await expect(outcome).rejects.toBeInstanceOf(CursorFailureError);
    // Page 1 was walked twice (cache evicted at the restart), page 2 was
    // attempted once per walk: p1, p2(400), p1, p2(400) — then typed failure.
    const page1Calls = fetchMock.mock.calls.filter(([input]) => !String(input).includes("cursor="));
    expect(page1Calls).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("projects GET /key into the typed quota shape (live-observed field names, 2026-12-06)", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        plan: "Other",
        rate_limit_request_per_minute: 500,
        monthly_call_credit: 500000,
        current_total_monthly_calls: 5536,
        current_remaining_monthly_calls: 494464,
        api_key_rate_limit_request_per_minute: 500,
        api_key_monthly_call_credit: 500000,
        api_key_current_total_monthly_calls: 5536,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    const quota = await client.quota();

    expect(quota).toEqual({
      plan: "Other",
      rateLimitPerMinute: 500,
      monthlyCallCredit: 500000,
      remainingCalls: 494464,
    });
  });

  it("still projects the older /key field shapes as fallbacks", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        plan: "analyst",
        rate_limit_per_minute: 500,
        monthly_call_credit: 500000,
        total_remaining_credit: 497123,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    const quota = await client.quota();

    expect(quota).toEqual({
      plan: "analyst",
      rateLimitPerMinute: 500,
      monthlyCallCredit: 500000,
      remainingCalls: 497123,
    });
  });
});

describe("CoinGeckoClient fixture mode", () => {
  it("serves a get from the fixture directory with zero fetch calls", async () => {
    const fixtureBody = { data: [{ id: "orca" }, { id: "meteora" }] };
    const fixtureDir = await makeFixtureDir({ "networks_solana_dexes.json": fixtureBody });
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", fixtureDir);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    const body = await client.get<DexesShape>("networks/solana/dexes");

    expect(body).toEqual(fixtureBody);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws CursorFailureError when a paginated fixture returns a malformed cursor", async () => {
    const fixtureDir = await makeFixtureDir({
      "networks_solana_pools.json": { data: [{ id: "pool-1" }], cursor: "Pg2" },
      "networks_solana_pools__cursor_Pg2.json": {
        data: [{ id: "pool-2" }],
        cursor: "not@@a valid cursor!!",
      },
    });
    vi.stubEnv("LPVERDICT_FIXTURE_DIR", fixtureDir);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new CoinGeckoClient({ apiKey: TEST_API_KEY });

    const outcome = client.paginate<{ id: string }>("networks/solana/pools");

    await expect(outcome).rejects.toBeInstanceOf(CursorFailureError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
