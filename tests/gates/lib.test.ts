import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env, runGate } from "../../scripts/gates/lib";
import type { GateEvidence } from "../../src/schema/gate";

let evidenceDir: string;

const meta = {
  gate: "rpc-finalized",
  passCriterion: "getSlot(finalized) - accountContextSlot <= 2",
  failAction: "Fix the RPC commitment configuration and rerun the gate",
  inputs: ["solana-cli 1.18", "worktree commit 02181f1"],
};

function passingEvidence(): GateEvidence {
  return {
    ...meta,
    verdict: "pass",
    runAtUtc: "2026-12-04T18:00:00.000Z",
    measured: "delta = 0 slots, within the allowed 2",
  };
}

beforeEach(() => {
  evidenceDir = path.join(tmpdir(), `lpverdict-gates-${process.pid}-${Date.now()}`);
  mkdirSync(evidenceDir, { recursive: true });
  process.env.LPVERDICT_EVIDENCE_DIR = evidenceDir;
});

afterEach(() => {
  delete process.env.LPVERDICT_EVIDENCE_DIR;
  vi.restoreAllMocks();
});

afterAll(() => {
  rmSync(evidenceDir, { recursive: true, force: true });
});

describe("runGate", () => {
  it("writes the evidence file and returns pass for a passing gate", async () => {
    const result = await runGate(meta, async () => passingEvidence());

    expect(result).toBe("pass");
    const files = readdirSync(evidenceDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^rpc-finalized-\d{4}-\d{2}-\d{2}\.json$/);

    const parsed = JSON.parse(readFileSync(path.join(evidenceDir, files[0]), "utf8"));
    expect(parsed).toEqual(passingEvidence());
  });

  it("returns fail and writes fail evidence with the error message for a throwing gate", async () => {
    const result = await runGate(meta, async () => {
      throw new Error("slot drift 5 > 2");
    });

    expect(result).toBe("fail");
    const files = readdirSync(evidenceDir);
    expect(files).toHaveLength(1);

    const parsed = JSON.parse(readFileSync(path.join(evidenceDir, files[0]), "utf8"));
    expect(parsed.gate).toBe(meta.gate);
    expect(parsed.passCriterion).toBe(meta.passCriterion);
    expect(parsed.failAction).toBe(meta.failAction);
    expect(parsed.inputs).toEqual(meta.inputs);
    expect(parsed.verdict).toBe("fail");
    expect(parsed.measured).toBe("slot drift 5 > 2");
    expect(typeof parsed.runAtUtc).toBe("string");
  });

  it("throws and writes nothing when measured contains a CoinGecko key header name", async () => {
    const leak: GateEvidence = {
      ...passingEvidence(),
      measured: "request sent with x-cg-pro-api-key header",
    };

    await expect(runGate(meta, async () => leak)).rejects.toThrow(/x-cg-pro-api-key/);
    expect(readdirSync(evidenceDir)).toHaveLength(0);
  });

  it("throws and writes nothing when evidence fails the schema", async () => {
    const broken = { ...passingEvidence(), failAction: 42 } as unknown as GateEvidence;

    await expect(runGate(meta, async () => broken)).rejects.toThrow();
    expect(readdirSync(evidenceDir)).toHaveLength(0);
  });

  it("returns instead of exiting the process when a gate fails", async () => {
    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);

    const result = await runGate(meta, async () => {
      throw new Error("pool price mismatch");
    });

    expect(result).toBe("fail");
    expect(exitSpy).not.toHaveBeenCalled();
  });
});

describe("env", () => {
  it("treats an empty-string value as unset", () => {
    process.env.LPVERDICT_TEST_PROBE = "";
    expect(env("LPVERDICT_TEST_PROBE")).toBeUndefined();

    process.env.LPVERDICT_TEST_PROBE = "set";
    expect(env("LPVERDICT_TEST_PROBE")).toBe("set");

    delete process.env.LPVERDICT_TEST_PROBE;
    expect(env("LPVERDICT_TEST_PROBE")).toBeUndefined();
  });
});

describe("evidence storage", () => {
  it("keeps the day-1 evidence directory in the repo", () => {
    expect(existsSync(path.resolve(__dirname, "../../evidence/day-1"))).toBe(true);
  });
});
