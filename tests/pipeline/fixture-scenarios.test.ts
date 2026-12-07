import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildDeps, InvalidScenarioError } from "@/pipeline/deps";
import { computeVerdict } from "@/pipeline/engine";

/**
 * The bound scenario slugs (Task 46): a `rejection-*`/`failure-*` slug
 * serves its bound receipts fixture directly — buildDeps resolves it, the
 * engine returns it without running the pipeline, and Task 57's axe sweep
 * reaches the rejection and terminal-failure screens. The 18-member slug
 * table against the committed fixture set is pinned by
 * tests/ui/contracts.test.ts; these cases cover the serving mechanism on a
 * hermetic root.
 */

let fixtureRoot: string;

const FAILURE_FILE = {
  code: "SNAPSHOT_UNSTABLE",
  measured: "|ΔL_other|/L_other = 2.41%",
  threshold: "2%",
  next: "Re-run the analysis; the pool state changed between snapshot passes.",
};

beforeAll(() => {
  fixtureRoot = mkdtempSync(path.join(tmpdir(), "lpverdict-bound-slugs-"));
  mkdirSync(path.join(fixtureRoot, "receipts", "import-rejections"), { recursive: true });
  mkdirSync(path.join(fixtureRoot, "receipts", "typed-failures"), { recursive: true });
  writeFileSync(
    path.join(fixtureRoot, "receipts", "import-rejections", "NON_ORCA_POSITION.json"),
    JSON.stringify({ reason: "NON_ORCA_POSITION" }),
  );
  writeFileSync(
    path.join(fixtureRoot, "receipts", "typed-failures", "SNAPSHOT_UNSTABLE.json"),
    JSON.stringify(FAILURE_FILE),
  );
  writeFileSync(path.join(fixtureRoot, "now-utc.json"), JSON.stringify({ nowUtc: "2026-12-06T01:00:00.000Z" }));
  // A minimal world scenario: slugs bind responses, world names bind dirs.
  mkdirSync(path.join(fixtureRoot, "scenarios", "robust-rebalance"), { recursive: true });
  writeFileSync(
    path.join(fixtureRoot, "scenarios", "robust-rebalance", "now-utc.json"),
    JSON.stringify({ nowUtc: "2026-12-06T01:00:00.000Z" }),
  );
});

afterAll(() => {
  rmSync(fixtureRoot, { recursive: true, force: true });
});

function depsFor(scenario: string | null) {
  return buildDeps(scenario, { fixtureRoot });
}

describe("bound rejection/failure scenario slugs", () => {
  it("a rejection slug serves its bound rejection response without a pipeline run", async () => {
    const deps = depsFor("rejection-non-orca-position");
    expect(deps.fixtureScenario).toBe("rejection-non-orca-position");
    expect(deps.fixtureResponse).toEqual({ class: "rejection", reason: "NON_ORCA_POSITION" });
    expect(await computeVerdict({ demo: true }, deps)).toEqual({
      class: "rejection",
      reason: "NON_ORCA_POSITION",
    });
  });

  it("a failure slug serves its bound typed failure response", async () => {
    expect(await computeVerdict({ demo: true }, depsFor("failure-snapshot-unstable"))).toEqual({
      class: "typed_failure",
      failure: FAILURE_FILE,
    });
  });

  it("a world scenario name binds nothing", () => {
    const deps = depsFor("robust-rebalance");
    expect(deps.fixtureScenario).toBe("robust-rebalance");
    expect(deps.fixtureResponse).toBeNull();
  });

  it("no scenario binds nothing", () => {
    expect(depsFor(null).fixtureResponse).toBeNull();
  });

  it("a slug whose bound file is missing throws the typed 400-class error", () => {
    expect(() => depsFor("rejection-adaptive-fee-pool")).toThrow(InvalidScenarioError);
    expect(() => depsFor("rejection-adaptive-fee-pool")).not.toThrow(/internal_error/);
  });

  it("a well-formed but nonexistent world scenario name throws the typed 400-class error", () => {
    expect(() => depsFor("scenario-does-not-exist")).toThrow(InvalidScenarioError);
  });

  it("the committed fixture tree serves bound slugs without a root clock read", async () => {
    // The Playwright app points LPVERDICT_FIXTURE_DIR at the repo's
    // fixtures/ — which carries no root now-utc.json. The bound path must
    // serve against exactly that shape, with no clock override.
    const committedRoot = path.resolve(import.meta.dirname, "../../fixtures");
    const rejection = await computeVerdict(
      { demo: true },
      buildDeps("rejection-non-orca-position", { fixtureRoot: committedRoot }),
    );
    expect(rejection).toEqual({ class: "rejection", reason: "NON_ORCA_POSITION" });
    const failure = await computeVerdict(
      { demo: true },
      buildDeps("failure-snapshot-unstable", { fixtureRoot: committedRoot }),
    );
    expect(failure.class).toBe("typed_failure");
    if (failure.class !== "typed_failure") return;
    expect(failure.failure.code).toBe("SNAPSHOT_UNSTABLE");
  });

  it("the committed fixture tree pins a root clock for the no-scenario demo path", () => {
    const committedRoot = path.resolve(import.meta.dirname, "../../fixtures");
    const deps = buildDeps(null, { fixtureRoot: committedRoot });
    expect(deps.fixtureScenario).toBeNull();
    expect(deps.fixtureResponse).toBeNull();
    expect(Number.isNaN(Date.parse(deps.nowUtc()))).toBe(false);
  });
});
