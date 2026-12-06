import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fixtureTermsConfig } from "../../scripts/gates/g9-fixture-terms";

// The G9 record (ADR-9, ruling (c) of record 2026-12-06): fixtures stay
// unpublished, keyless replay is NOT claimed, and the keyless-replay
// limitation IS disclosed. Task 62's README claim and Task 63's pre-flip
// scan read exactly this shape.
describe("fixtureTermsConfig", () => {
  it("is the ADR-9 docs default: unpublished, keyless replay unclaimed, limitation disclosed", () => {
    expect(fixtureTermsConfig()).toEqual({
      fixturePublished: false,
      keylessReplayClaimed: false,
      limitationDisclosed: true,
    });
  });

  it("reads the committed config written by the gate", () => {
    const repoRoot = resolve(import.meta.dirname, "../..");
    const config = JSON.parse(readFileSync(resolve(repoRoot, "config/fixture-terms.json"), "utf8"));
    expect(config).toEqual(fixtureTermsConfig());
  });
});
