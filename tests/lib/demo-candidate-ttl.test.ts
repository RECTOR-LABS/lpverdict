import { describe, expect, it } from "vitest";
import { DEMO_CANDIDATE_TTL_DEFAULT_MS, demoCandidateTtlMs } from "@/lib/demo-candidate-ttl";

describe("demoCandidateTtlMs", () => {
  it("defaults to 10 minutes when the env is unset or empty", () => {
    expect(DEMO_CANDIDATE_TTL_DEFAULT_MS).toBe(10 * 60 * 1000);
    expect(demoCandidateTtlMs({})).toBe(DEMO_CANDIDATE_TTL_DEFAULT_MS);
    expect(demoCandidateTtlMs({ DEMO_CANDIDATE_TTL_MS: "" })).toBe(DEMO_CANDIDATE_TTL_DEFAULT_MS);
  });

  it("honors a positive integer override", () => {
    expect(demoCandidateTtlMs({ DEMO_CANDIDATE_TTL_MS: "604800000" })).toBe(604800000);
    expect(demoCandidateTtlMs({ DEMO_CANDIDATE_TTL_MS: "1" })).toBe(1);
  });

  it("treats invalid values as the default, never as 0 or negative", () => {
    for (const invalid of ["0", "-1", "1.5", "NaN", "abc"]) {
      expect(demoCandidateTtlMs({ DEMO_CANDIDATE_TTL_MS: invalid })).toBe(DEMO_CANDIDATE_TTL_DEFAULT_MS);
    }
  });
});
