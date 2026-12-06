import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Render-only invariant and bundle hygiene (Task 56, SPEC-FE §1/§8/§10):
 * the client never computes verdicts, scenario math or hashes — every number
 * on screen is a receipt field and hashes stay opaque strings.
 *
 * The gate is `scripts/check-render-only.mts`, a SOURCE-level walk: from
 * every file whose first token is `"use client"` it resolves relative and
 * `@/`-alias imports transitively and fails when any path resolves into the
 * economics kernel (`src/econ/**`) or a kernel symbol binds inside the
 * client graph. This file runs it against the real tree and against a bait
 * fixture in a temp dir (the never-compiled counterpart of the security
 * suite's `.ts.txt` bait: here the bait must actually resolve, so it is a
 * real module graph under a temp root).
 *
 * The secret-hygiene bundle grep (SPEC-FE §10: `.next/static` carries no
 * env-var-shaped patterns) also lives here because this is the only lane
 * that builds first — the webServer's `pnpm build && pnpm start` guarantees
 * a fresh bundle, whereas CI runs the vitest suite before `pnpm build`
 * (where the same named check honestly skips). It mirrors — deliberately,
 * independently — the security-suite test of the same name.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const WALKER = path.join(REPO_ROOT, "scripts", "check-render-only.mts");
const SRC_ROOT = path.join(REPO_ROOT, "src");
const STATIC_ROOT = path.join(REPO_ROOT, ".next", "static");

/** Env-var-shaped patterns (SPEC-FE §10) — never bare tokens like `RPC`. */
const SECRET_BUNDLE_PATTERNS: ReadonlyArray<[name: string, pattern: RegExp]> = [
  ["process.env.", /process\.env\./],
  ["COINGECKO_", /COINGECKO_/],
  ["HELIUS_", /HELIUS_/],
  ["RPC_URL", /RPC_URL/],
];

function runWalker(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [WALKER, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      // execFileSync forwards a child's stderr to the terminal unless every
      // stream is piped explicitly — the suite's output must stay pristine.
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as { status: number | null; stdout: string; stderr: string };
    return { status: failure.status ?? -1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

test.describe("render-only invariant (SPEC-FE §8)", () => {
  test("client bundle imports no kernel code", () => {
    const run = runWalker([SRC_ROOT]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("clean");
  });

  test("a client file importing kernel code fails the walk", () => {
    const baitRoot = mkdtempSync(path.join(tmpdir(), "lpverdict-render-only-bait-"));
    try {
      mkdirSync(path.join(baitRoot, "client"), { recursive: true });
      mkdirSync(path.join(baitRoot, "econ"), { recursive: true });
      writeFileSync(
        path.join(baitRoot, "client", "bait.tsx"),
        [
          '"use client";',
          'import { unitsB } from "@/econ/units";',
          "",
          "export const bait = unitsB;",
          "",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(path.join(baitRoot, "econ", "units.ts"), "export const unitsB = 1;\n", "utf8");
      const run = runWalker([baitRoot]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("bait.tsx");
      expect(run.stderr).toContain("econ");
    } finally {
      rmSync(baitRoot, { recursive: true, force: true });
    }
  });

  test("the built client bundle carries no secret-shaped patterns", () => {
    // The webServer has just built: a fresh `.next/static` is guaranteed here.
    expect(existsSync(STATIC_ROOT), ".next/static exists after the webServer build").toBe(true);
    const files = readdirSync(STATIC_ROOT, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name));
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const [name, pattern] of SECRET_BUNDLE_PATTERNS) {
        if (pattern.test(text)) offenders.push(`${file}: ${name}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
