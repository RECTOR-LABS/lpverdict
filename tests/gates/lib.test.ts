import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env, runGate } from "../../scripts/gates/lib";
import type { GateEvidence } from "../../src/schema/gate";

let evidenceDir: string;
const evidenceDirs: string[] = [];
let allowlistBefore: string | undefined;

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
  evidenceDir = path.join(tmpdir(), `lpverdict-gates-${randomUUID()}`);
  evidenceDirs.push(evidenceDir);
  mkdirSync(evidenceDir, { recursive: true });
  process.env.LPVERDICT_EVIDENCE_DIR = evidenceDir;
  allowlistBefore = process.env.SOLANA_RPC_ALLOWLIST;
});

afterEach(() => {
  delete process.env.LPVERDICT_EVIDENCE_DIR;
  if (allowlistBefore === undefined) delete process.env.SOLANA_RPC_ALLOWLIST;
  else process.env.SOLANA_RPC_ALLOWLIST = allowlistBefore;
  vi.restoreAllMocks();
});

afterAll(() => {
  for (const dir of evidenceDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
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

  it("throws and writes nothing when a field carries a value for a secret marker", async () => {
    const coingeckoLeak: GateEvidence = {
      ...passingEvidence(),
      measured: "request sent with x-cg-pro-api-key: cgk_live_4f9d2c8e header",
    };
    const tursoLeak: GateEvidence = {
      ...passingEvidence(),
      failAction: "Roll TURSO_AUTH_TOKEN=eyJhbGciOiJIUzI1NiJ9 fake and rerun",
    };
    const jsonLeak: GateEvidence = {
      ...passingEvidence(),
      measured: 'config rejected: {"x-cg-pro-api-key":"cgk_live_4f9d2c8e"}',
    };

    await expect(runGate(meta, async () => coingeckoLeak)).rejects.toThrow(
      /x-cg-pro-api-key/,
    );
    await expect(runGate(meta, async () => tursoLeak)).rejects.toThrow(/TURSO_AUTH_TOKEN/);
    await expect(runGate(meta, async () => jsonLeak)).rejects.toThrow(/x-cg-pro-api-key/);
    expect(readdirSync(evidenceDir)).toHaveLength(0);
  });

  it("throws and writes nothing on credential-bearing URLs", async () => {
    const queryKey: GateEvidence = {
      ...passingEvidence(),
      measured: "endpoint https://mainnet.helius-rpc.com/?api-key=k unreachable",
    };
    const pathKey: GateEvidence = {
      ...passingEvidence(),
      inputs: [
        "GET https://solana-mainnet.g.alchemy.com/v2/A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6",
      ],
    };
    process.env.SOLANA_RPC_ALLOWLIST = "https://solana-mainnet.core.chainstack.com";
    const allowlistedHost: GateEvidence = {
      ...passingEvidence(),
      measured: "rpc call to https://solana-mainnet.core.chainstack.com/v1?api-key=k",
    };

    await expect(runGate(meta, async () => queryKey)).rejects.toThrow(/credential-bearing/);
    await expect(runGate(meta, async () => pathKey)).rejects.toThrow(/credential-bearing/);
    await expect(runGate(meta, async () => allowlistedHost)).rejects.toThrow(
      /credential-bearing/,
    );
    expect(readdirSync(evidenceDir)).toHaveLength(0);
  });

  it("redacts a name-only marker mention so fail evidence still lands", async () => {
    const result = await runGate(meta, async () => {
      throw new Error("TURSO_AUTH_TOKEN is not set");
    });

    expect(result).toBe("fail");
    const files = readdirSync(evidenceDir);
    expect(files).toHaveLength(1);
    const parsed = JSON.parse(readFileSync(path.join(evidenceDir, files[0]), "utf8"));
    expect(parsed.verdict).toBe("fail");
    expect(parsed.measured).toBe("[TURSO_AUTH_TOKEN] is not set");
  });

  it("redacts name-only CoinGecko mentions in passing evidence", async () => {
    const evidence: GateEvidence = {
      ...passingEvidence(),
      measured: "request sent with x-cg-pro-api-key header",
    };

    const result = await runGate(meta, async () => evidence);
    expect(result).toBe("pass");
    const files = readdirSync(evidenceDir);
    expect(files).toHaveLength(1);
    const parsed = JSON.parse(readFileSync(path.join(evidenceDir, files[0]), "utf8"));
    expect(parsed.measured).toBe("request sent with [x-cg-pro-api-key] header");
  });

  it("redacts a credential-less allowlisted RPC URL and keeps the host name", async () => {
    process.env.SOLANA_RPC_ALLOWLIST = "https://solana-mainnet.core.chainstack.com";
    const evidence: GateEvidence = {
      ...passingEvidence(),
      measured: "rpc call to https://solana-mainnet.core.chainstack.com/v1 failed",
    };

    const result = await runGate(meta, async () => evidence);
    expect(result).toBe("pass");
    const files = readdirSync(evidenceDir);
    expect(files).toHaveLength(1);
    const parsed = JSON.parse(readFileSync(path.join(evidenceDir, files[0]), "utf8"));
    expect(parsed.measured).toBe(
      "rpc call to [RPC_URL solana-mainnet.core.chainstack.com] failed",
    );
  });

  it("passes non-RPC https URLs through unchanged", async () => {
    process.env.SOLANA_RPC_ALLOWLIST = "https://mainnet.helius-rpc.com";
    const docsUrl = "https://docs.orca.so/whirlpools";
    const evidence: GateEvidence = {
      ...passingEvidence(),
      measured: `per ${docsUrl} the quote API returned 200 for pool whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`,
    };

    const result = await runGate(meta, async () => evidence);
    expect(result).toBe("pass");
    const files = readdirSync(evidenceDir);
    expect(files).toHaveLength(1);
    const parsed = JSON.parse(readFileSync(path.join(evidenceDir, files[0]), "utf8"));
    expect(parsed.measured).toContain(docsUrl);
  });

  it("throws and writes nothing when evidence fails the schema", async () => {
    const broken = { ...passingEvidence(), failAction: 42 } as unknown as GateEvidence;

    await expect(runGate(meta, async () => broken)).rejects.toThrow();
    expect(readdirSync(evidenceDir)).toHaveLength(0);
  });

  it("throws and writes nothing on a non-ISO runAtUtc date", async () => {
    const escaping = { ...passingEvidence(), runAtUtc: "../../../x" };

    await expect(runGate(meta, async () => escaping)).rejects.toThrow(/runAtUtc/);
    expect(readdirSync(evidenceDir)).toHaveLength(0);
  });

  it("rejects a malformed SOLANA_RPC_ALLOWLIST entry", async () => {
    process.env.SOLANA_RPC_ALLOWLIST = "https://ok.example.com,not-an-origin";

    await expect(runGate(meta, async () => passingEvidence())).rejects.toThrow(
      /SOLANA_RPC_ALLOWLIST/,
    );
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
