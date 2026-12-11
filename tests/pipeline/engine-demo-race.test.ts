// The landing hands /run?demo=1 to POST /api/verdict whenever the
// demo-candidate chip is unavailable (mint-input.tsx), and the engine's
// PRIMARY demo path used to await deterministicCandidate unbounded — the same
// 60 s platform-kill class Vercel's execution-time-limit email counts, with
// the judge riding a transport error instead of the honest typed failure.
// The demo path now races the walk exactly like the dead-mint fallback
// (BURN_PROOF_WALK_CEILING_MS); this pins that contract. Discovery is mocked
// to the deep-walk class: a promise that never settles.
//
// Timing note: computeVerdict crosses one real async boundary before the race
// (the fixture-file quota read), so plain advanceTimersByTimeAsync can run
// before the race timer exists. vi.waitFor bridges it — real event-loop turns
// while auto-advancing the fake clock.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { runMigrations } from "@/storage/migrate";
import { createStoreForClient } from "@/storage/store";
import { buildDeps } from "@/pipeline/deps";
import { computeVerdict } from "@/pipeline/engine";
import type { VerdictResponse } from "@/schema/receipt";

// Captured before vi.useFakeTimers() replaces the global — the one real-yield
// the test uses to let computeVerdict's fixture-file quota read complete (so
// the race timer registers) before the fake clock is advanced past its
// 40 s ceiling.
const realSetTimeout = setTimeout;

vi.mock("@/pipeline/discovery", () => ({
  deterministicCandidate: () => new Promise(() => {}),
}));

describe("computeVerdict demo path response race", () => {
  let fixtureRoot: string;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    if (fixtureRoot !== undefined) rmSync(fixtureRoot, { recursive: true, force: true });
  });

  it("a deep (never-settling) walk lands the typed DISCOVERY_UNSUPPORTED before the 60 s kill", async () => {
    // Minimal fixture world: quota() is a get("key") served from the scenario
    // dir (zero network), the race fires before any RPC read, and the clock
    // override skips the scenario clock file — everything past the typed
    // failure is unreachable with a never-settling walk.
    fixtureRoot = mkdtempSync(path.join(tmpdir(), "lpverdict-demo-race-"));
    const scenarioDir = path.join(fixtureRoot, "scenarios", "robust-rebalance");
    mkdirSync(scenarioDir, { recursive: true });
    writeFileSync(
      path.join(scenarioDir, "key.json"),
      JSON.stringify({ plan: "analyst", rate_limit_request_per_minute: 400, current_remaining_monthly_calls: 500000 }),
    );
    const client = createClient({ url: ":memory:" });
    const store = createStoreForClient(client);
    await runMigrations(client);
    const deps = buildDeps("robust-rebalance", { store, fixtureRoot, nowUtc: () => "2026-12-12T00:00:00Z" });
    let response: VerdictResponse | undefined;
    let settled = false;
    const pending = computeVerdict({ demo: true }, deps).then((r) => {
      response = r;
      settled = true;
    });
    // Deterministic ordering, not a wall-clock bet: each iteration yields
    // real event-loop turns (letting the quota fixture read complete and the
    // race timer register) and then advances the fake clock past the 40 s
    // ceiling. advanceTimersByTimeAsync is a no-op before the timer exists
    // and again after it fires, so extra iterations are free; the loop exits
    // the moment the race lands the typed failure.
    for (let i = 0; i < 10 && !settled; i++) {
      await new Promise<void>((resolve) => realSetTimeout(resolve, 25));
      await vi.advanceTimersByTimeAsync(40_000);
    }
    await pending;
    expect(response?.class).toBe("typed_failure");
    if (response?.class !== "typed_failure") return;
    expect(response.failure.code).toBe("DISCOVERY_UNSUPPORTED");
  });
});
