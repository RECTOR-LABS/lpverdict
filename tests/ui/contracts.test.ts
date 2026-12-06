import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ImportRejectionReason,
  TerminalFailureCode,
  parseInspectReceipt,
  parseTypedFailure,
  parseVerdictReceipt,
  parseVerdictResponse,
} from "@/schema/receipt";
import { subDec, type Dec } from "@/econ/units";
import { decideVerdict } from "@/econ/verdict";

/**
 * The FE contract fixture set (Task 46, SPEC-FE §8): every later UI test
 * imports these files by name, so the shared zod schemas are the only
 * authority over their shape. A schema change that breaks a fixture fails
 * CI here; a deliberately corrupted temp copy of every fixture must fail
 * parsing, so the guard cannot rot into a shape-agnostic echo.
 */

const RECEIPTS_DIR = path.resolve(import.meta.dirname, "../../fixtures/receipts");
const SCENARIOS_DIR = path.resolve(import.meta.dirname, "../../fixtures/scenarios");

/** Receipts named by SPEC-FE §8 that every later UI task imports directly. */
const RECEIPT_FIXTURES = [
  "uncertain-receipt.json",
  "robust-rebalance-receipt.json",
  "conditional-rebalance-receipt.json",
  "per-arm-infeasible-receipt.json",
  "active-share-warnings-receipt.json",
  "income-split-receipt.json",
  "excluded-reward-receipt.json",
  "replay-receipt.json",
] as const;

/** kebab slug the UI uses in `/run?scenario=<slug>` for a taxonomy member. */
const rejectionSlug = (member: string) => `rejection-${member.toLowerCase().replaceAll("_", "-")}`;
const failureSlug = (member: string) => `failure-${member.toLowerCase().replaceAll("_", "-")}`;

let corruptDir: string;
beforeAll(() => {
  corruptDir = mkdtempSync(path.join(tmpdir(), "lpverdict-contracts-corrupt-"));
});
afterAll(() => {
  rmSync(corruptDir, { recursive: true, force: true });
});

/** Writes a corrupted temp copy of a fixture and returns the copy's path. */
function corruptedCopy(rel: string, corrupt: (fixture: unknown) => unknown): string {
  const fixture: unknown = JSON.parse(readFileSync(path.join(RECEIPTS_DIR, rel), "utf8"));
  const file = path.join(corruptDir, rel.replaceAll("/", "__"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(corrupt(structuredClone(fixture))));
  return file;
}

/** Drops one top-level key — the universal corruption for object fixtures. */
function drop(key: string): (fixture: unknown) => unknown {
  return (fixture) => {
    const clone = fixture as Record<string, unknown>;
    delete clone[key];
    return clone;
  };
}

describe("FE contract fixtures parse with the shared zod schemas", () => {
  it("every import rejection fixture carries its reason", () => {
    for (const reason of ImportRejectionReason.options) {
      const fixture = readFileSync(path.join(RECEIPTS_DIR, "import-rejections", `${reason}.json`), "utf8");
      expect(JSON.parse(fixture), `import-rejections/${reason}.json`).toEqual({ reason });
    }
  });

  it("every typed failure fixture parses as a TypedFailure", () => {
    for (const code of TerminalFailureCode.options) {
      const fixture = readFileSync(path.join(RECEIPTS_DIR, "typed-failures", `${code}.json`), "utf8");
      const parsed = parseTypedFailure(JSON.parse(fixture));
      expect(parsed.code, `typed-failures/${code}.json`).toBe(code);
      expect(parsed.next).toMatch(/\S/);
    }
  });

  it("the named §8 typed-failure fixture parses as a TypedFailure", () => {
    const fixture = readFileSync(path.join(RECEIPTS_DIR, "reward-valuation-unsupported.json"), "utf8");
    expect(parseTypedFailure(JSON.parse(fixture)).code).toBe("REWARD_VALUATION_UNSUPPORTED");
  });

  it("every named verdict receipt fixture parses as a VerdictReceipt", () => {
    for (const name of RECEIPT_FIXTURES) {
      const fixture = readFileSync(path.join(RECEIPTS_DIR, name), "utf8");
      const receipt = parseVerdictReceipt(JSON.parse(fixture));
      expect(receipt.modelVersion, name).toBe("lpverdict-orca-clmm-v1");
    }
  });

  it("every receipt cell derives its deltas from its netValue records", () => {
    for (const name of RECEIPT_FIXTURES) {
      const fixture = readFileSync(path.join(RECEIPTS_DIR, name), "utf8");
      const receipt = parseVerdictReceipt(JSON.parse(fixture));
      for (const cell of receipt.cells) {
        for (const action of ["REBALANCE", "REDUCE", "EXIT"] as const) {
          expect(cell.delta[action], `${name} @ ${cell.price} delta.${action}`).toBe(
            subDec(cell.netValue[action] as Dec, cell.netValue.WAIT as Dec),
          );
        }
      }
    }
  });

  it("every receipt's verdict fields re-derive from its cells under the §6.14 rule", () => {
    for (const name of RECEIPT_FIXTURES) {
      const fixture = readFileSync(path.join(RECEIPTS_DIR, name), "utf8");
      const receipt = parseVerdictReceipt(JSON.parse(fixture));
      const decision = decideVerdict({
        cells: receipt.cells,
        perArmReasons: receipt.perArmReasons,
        // evaluatePolicy raises ACTIVE_SHARE_UNSUPPORTED exactly when it
        // blocks (verdict.ts), so the receipt's warnings carry the policy.
        policy: {
          warnings: receipt.warnings,
          rebalanceBlocked: receipt.warnings.includes("ACTIVE_SHARE_UNSUPPORTED"),
        },
        policyExitAllowed: false,
      });
      expect(`${decision.outcome}/${decision.confidence}`, name).toBe(
        `${receipt.outcome}/${receipt.confidence}`,
      );
      expect(decision.selectedAction, name).toBe(receipt.selectedAction);
      expect(decision.inspectTarget, name).toBe(receipt.inspectTarget);
      expect(decision.failingCells, name).toEqual(receipt.failingCells);
    }
  });

  it("every verdict receipt fixture joins the §8 response union", () => {
    for (const name of RECEIPT_FIXTURES) {
      const fixture = readFileSync(path.join(RECEIPTS_DIR, name), "utf8");
      const response = { class: "receipt", receipt: JSON.parse(fixture) };
      expect(() => parseVerdictResponse(response), name).not.toThrow();
    }
  });

  it("the inspect receipt parses as an InspectReceipt", () => {
    const fixture = readFileSync(path.join(RECEIPTS_DIR, "inspect-exit-receipt.json"), "utf8");
    expect(() => parseInspectReceipt(JSON.parse(fixture))).not.toThrow();
  });

  it("a corrupted temp copy of every fixture fails parsing", () => {
    for (const reason of ImportRejectionReason.options) {
      const rel = path.join("import-rejections", `${reason}.json`);
      const copy = corruptedCopy(rel, (fixture) => ({ ...(fixture as object), reason: "NOT_A_REASON" }));
      expect(() => ImportRejectionReason.parse(JSON.parse(readFileSync(copy, "utf8")).reason)).toThrow();
    }
    for (const code of TerminalFailureCode.options) {
      const copy = corruptedCopy(path.join("typed-failures", `${code}.json`), drop("next"));
      expect(() => parseTypedFailure(JSON.parse(readFileSync(copy, "utf8")))).toThrow();
    }
    for (const name of RECEIPT_FIXTURES) {
      const copy = corruptedCopy(name, drop("outcome"));
      expect(() => parseVerdictReceipt(JSON.parse(readFileSync(copy, "utf8")))).toThrow();
    }
    // The §8-named standalone typed failure corrupts like its typed-failures
    // sibling, so the duplicate cannot drift unguarded.
    const namedFailure = corruptedCopy("reward-valuation-unsupported.json", drop("next"));
    expect(() => parseTypedFailure(JSON.parse(readFileSync(namedFailure, "utf8")))).toThrow();
    const inspect = corruptedCopy("inspect-exit-receipt.json", drop("slot"));
    expect(() => parseInspectReceipt(JSON.parse(readFileSync(inspect, "utf8")))).toThrow();
  });

  it("every rejection/failure scenario slug binds a fixture it can serve", () => {
    const bound = new Map<string, { rel: string; kind: "rejection" | "typed_failure" }>();
    for (const reason of ImportRejectionReason.options) {
      bound.set(rejectionSlug(reason), { rel: path.join("import-rejections", `${reason}.json`), kind: "rejection" });
    }
    for (const code of TerminalFailureCode.options) {
      bound.set(failureSlug(code), { rel: path.join("typed-failures", `${code}.json`), kind: "typed_failure" });
    }
    expect(bound.size).toBe(18);
    for (const [slug, binding] of bound) {
      const fixture = readFileSync(path.join(RECEIPTS_DIR, binding.rel), "utf8");
      const parsed = JSON.parse(fixture) as Record<string, unknown>;
      const response =
        binding.kind === "rejection"
          ? { class: "rejection", reason: parsed.reason }
          : { class: "typed_failure", failure: parsed };
      expect(() => parseVerdictResponse(response), slug).not.toThrow();
    }
  });

  it("the four UI scenario worlds are complete fixture-mode dirs", () => {
    for (const name of ["robust-rebalance", "uncertain", "per-arm-infeasible", "insufficient-history"]) {
      const dir = path.join(SCENARIOS_DIR, name);
      const clock = JSON.parse(readFileSync(path.join(dir, "now-utc.json"), "utf8")) as { nowUtc?: unknown };
      expect(Number.isNaN(Date.parse(clock.nowUtc as string)), name).toBe(false);
      expect(readdirSync(path.join(dir, "rpc")).length, name).toBeGreaterThan(0);
      expect(readdirSync(dir).some((entry) => entry.startsWith("onchain_")), name).toBe(true);
    }
  });
});
