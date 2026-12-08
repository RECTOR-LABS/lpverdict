import { afterEach, describe, expect, it, vi } from "vitest";
import { rpcMaxRps, rpcSendIntervalMs } from "@/pipeline/deps";

// Mirror of tests/pipeline/rpc-concurrency-env.test.ts: pins the RPC_MAX_RPS
// env seam — parse coercion and the ceil(1000/rps) interval math — so a
// silent drift (floor instead of ceil, coercion that disables pacing) cannot
// ship. Client-level pacing behavior is covered in tests/providers/rpc.test.ts.
describe("rpcMaxRps env gate", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is undefined when unset or empty", () => {
    vi.stubEnv("RPC_MAX_RPS", "");
    expect(rpcMaxRps()).toBeUndefined();
    expect(rpcSendIntervalMs()).toBeUndefined();
    delete process.env.RPC_MAX_RPS;
    expect(rpcMaxRps()).toBeUndefined();
    expect(rpcSendIntervalMs()).toBeUndefined();
  });

  it("maps positive integer rps to ceil(1000/rps) interval", () => {
    vi.stubEnv("RPC_MAX_RPS", "1");
    expect(rpcSendIntervalMs()).toBe(1000);
    vi.stubEnv("RPC_MAX_RPS", "3");
    expect(rpcSendIntervalMs()).toBe(334);
    vi.stubEnv("RPC_MAX_RPS", "8");
    expect(rpcSendIntervalMs()).toBe(125);
    expect(rpcMaxRps()).toBe(8);
  });

  it("treats invalid values as unset, never 0 or negative", () => {
    for (const invalid of ["0", "-1", "1.5", "NaN", "abc"]) {
      vi.stubEnv("RPC_MAX_RPS", invalid);
      expect(rpcMaxRps()).toBeUndefined();
      expect(rpcSendIntervalMs()).toBeUndefined();
    }
  });
});
