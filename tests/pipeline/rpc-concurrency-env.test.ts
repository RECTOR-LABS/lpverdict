import { afterEach, describe, expect, it, vi } from "vitest";

import { rpcMaxConcurrency } from "@/pipeline/deps";

describe("rpcMaxConcurrency env gate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns undefined when the env is unset or empty", () => {
    vi.stubEnv("RPC_MAX_CONCURRENCY", "");
    expect(rpcMaxConcurrency()).toBeUndefined();
  });

  it("parses a positive integer", () => {
    vi.stubEnv("RPC_MAX_CONCURRENCY", "3");
    expect(rpcMaxConcurrency()).toBe(3);
  });

  it("treats invalid values (0, -1, 1.5, abc) as unset", () => {
    for (const invalid of ["0", "-1", "1.5", "abc"]) {
      vi.stubEnv("RPC_MAX_CONCURRENCY", invalid);
      expect(rpcMaxConcurrency()).toBeUndefined();
    }
  });
});
