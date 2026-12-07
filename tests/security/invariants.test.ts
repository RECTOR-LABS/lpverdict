/*
 * Security invariants (Task 40, SPEC-BE §11): the default runtime is
 * inspection-only — no private-key input, no signing, no transaction
 * submission — and secrets stay server-side, header-only. The suite pins:
 *
 *  1. the no-broadcast gate (`scripts/check-no-broadcast.mts`) exits 0 on
 *     the current tree and flags broadcast literals through an injected
 *     path list (a bait fixture that never compiles);
 *  2. the runtime module graph imports no private-key/signer material;
 *  3. every env name the server reads is declared in `.env.example` (plus
 *     the integration-injected Turso names) and every documented server
 *     var is actually consumed — the local `.env` is checked by name only,
 *     values are never read into this suite's output;
 *  4. receipt payloads (the zod schemas are the single source of truth for
 *     receipt JSON) carry no owner PII beyond public addresses and no
 *     secret-shaped keys;
 *  5. the route surface stays `nodejs`-runtime with a declared `maxDuration`
 *     on every route that runs pipeline work;
 *  6. a malformed fixture `scenario` name is the typed `InvalidScenarioError`,
 *     mapped to 400 — never a message string-match;
 *  7. the client bundle stays render-only and secret-free (Task 56, SPEC-FE
 *     §8/§10): the source-level walker keeps the `"use client"` import graph
 *     out of the economics kernel, no source ships an inline event handler,
 *     and the built `.next/static` output carries no env-var-shaped patterns.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as landingPageModule from "@/app/page";
import * as legendPageModule from "@/app/legend/page";
import * as notFoundPageModule from "@/app/not-found";
import { depsForRequest, HttpError } from "@/app/api/_handler";
import { buildDeps, InvalidScenarioError } from "@/pipeline/deps";
import {
  ArmEconomicsSchema,
  BaselinesSchema,
  CurrentEconomicsSchema,
  DiscoveryRecordSchema,
  InspectReceiptSchema,
  InspectRejectedSchema,
  LvrStateSchema,
  MintStateSchema,
  PoolStateSchema,
  PositionStateSchema,
  RequestExitReceiptSchema,
  RewardModelingStateSchema,
  ScenarioCellSchema,
  SourceManifestSchema,
  TypedFailureSchema,
  VerdictReceiptSchema,
  VerdictResponseSchema,
} from "@/schema/receipt";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SRC_ROOT = path.join(REPO_ROOT, "src");
const API_ROOT = path.join(SRC_ROOT, "app", "api");
const BAIT_DIR = path.join(SRC_ROOT, "__fixtures__");
const BAIT = path.join(BAIT_DIR, "bait.ts.txt");

const SOURCE_EXTENSIONS: string[] = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/** The suite's own walk of the compiled source tree (independent of the gate's). */
function sourceFiles(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE_EXTENSIONS.includes(path.extname(entry.name)))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

/** Inert bait: the `.ts.txt` suffix keeps it out of the compiler, the linter and the default scan. */
const BAIT_SOURCE = `// Inert bait for the no-broadcast gate: never compiled, never imported.
// The security suite scans it through an injected path list and expects a
// hit on the literal below.
export function bait(): void {
  void sendTransaction;
}
`;

/* ───────────────────────── no-broadcast gate ───────────────────────── */

/** Runs the gate as its script; explicit file arguments are the injected path list. */
function runChecker(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, ["scripts/check-no-broadcast.mts", ...args], {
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

describe("no-broadcast gate", () => {
  beforeAll(() => {
    // Written before every test in this file so the CLI's default scan is
    // observed WITH the bait present — proving `.ts.txt` stays unscanned.
    mkdirSync(BAIT_DIR, { recursive: true });
    writeFileSync(BAIT, BAIT_SOURCE, "utf8");
  });

  afterAll(() => {
    rmSync(BAIT, { force: true });
    try {
      rmSync(BAIT_DIR); // throws if other fixtures ever share the directory
    } catch {
      /* directory not ours alone — leave it */
    }
  });

  it("exits 0 on the current tree with the bait present", () => {
    const run = runChecker([]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("clean");
  });

  it("flags the bait through an injected path list and passes a clean file", () => {
    const clean = path.join(BAIT_DIR, "clean.ts.txt");
    writeFileSync(clean, "export function clean(): number {\n  return 1;\n}\n", "utf8");
    try {
      const cleanRun = runChecker([clean]);
      expect(cleanRun.status).toBe(0);
      const baitRun = runChecker([BAIT]);
      expect(baitRun.status).toBe(1);
      expect(baitRun.stderr).toContain("bait.ts.txt");
      expect(baitRun.stderr).toContain("sendTransaction");
    } finally {
      rmSync(clean, { force: true });
    }
  });
});

/* ─────────────── import scan: no signer material in the graph ─────────────── */

const BANNED_SPECIFIER =
  /(@solana\/web3\.js|keypair|signer|private[-_]?key|secret[-_]?key|tweetnacl|ed25519|secp256k1|wallet[-_]?adapter)/i;
const IMPORT_PATTERN = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;

describe("runtime module graph", () => {
  it("imports no private-key or signer material anywhere under src/", () => {
    const files = sourceFiles(SRC_ROOT);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    const specifiers = new Set<string>();
    for (const file of files) {
      for (const match of readFileSync(file, "utf8").matchAll(IMPORT_PATTERN)) {
        const specifier = match[1];
        specifiers.add(specifier);
        if (BANNED_SPECIFIER.test(specifier)) offenders.push(`${file}: ${specifier}`);
      }
    }
    expect(offenders).toEqual([]);
    // The sanctioned pairing is read/simulate-only `@solana/kit` (SPEC-BE §1);
    // seeing it proves the scan actually crossed the module graph.
    expect(specifiers).toContain("@solana/kit");
  });
});

/* ───────────────────── env-name hygiene (names only) ───────────────────── */

/** Integration-injected names (Vercel Marketplace Turso) beyond `.env.example`. */
const TURSO_INJECTED: string[] = ["TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"];
const SECRET_ENV_NAMES = ["COINGECKO_API_KEY", "SOLANA_RPC_URL", "SOLANA_RPC_ALLOWLIST", ...TURSO_INJECTED];
const ENV_NAME_PATTERNS = [
  /\bprocess\.env\.([A-Z][A-Z0-9_]*)/g,
  /\bprocess\.env\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g,
  /\b(?:requiredEnv|envValue|optionalEnv|getEnv|readEnv)\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
];

/** Returns variable NAMES only — values of any env file are never surfaced. */
function parseEnvNames(text: string): string[] {
  return [...text.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map((match) => match[1]);
}

function declaredEnvNames(): { example: Set<string>; declared: Set<string> } {
  const example = new Set(parseEnvNames(readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8")));
  const declared = new Set([...example, ...TURSO_INJECTED]);
  return { example, declared };
}

describe("env-name hygiene", () => {
  it("reads only declared env names (example set + integration-injected Turso)", () => {
    const { declared } = declaredEnvNames();
    const undeclared: string[] = [];
    for (const file of sourceFiles(SRC_ROOT)) {
      const text = readFileSync(file, "utf8");
      for (const pattern of ENV_NAME_PATTERNS) {
        for (const match of text.matchAll(pattern)) {
          if (!declared.has(match[1])) undeclared.push(`${file}: ${match[1]}`);
        }
      }
    }
    expect(undeclared).toEqual([]);
  });

  it("consumes every documented server env var (no dead entries outside NEXT_PUBLIC_*)", () => {
    const { example, declared } = declaredEnvNames();
    const used = new Set<string>();
    for (const file of sourceFiles(SRC_ROOT)) {
      const text = readFileSync(file, "utf8");
      for (const pattern of ENV_NAME_PATTERNS) {
        for (const match of text.matchAll(pattern)) used.add(match[1]);
      }
    }
    // NEXT_PUBLIC_* is the browser bundle's contract, not server code; the
    // Turso names arrive through the marketplace integration either way.
    const unused = [...example].filter((name) => !name.startsWith("NEXT_PUBLIC_") && !used.has(name));
    expect(unused).toEqual([]);
    expect(declared.size).toBeGreaterThanOrEqual(example.size);
  });

  it("keeps every secret read out of client modules", () => {
    const clientReaders: string[] = [];
    for (const file of sourceFiles(SRC_ROOT)) {
      const text = readFileSync(file, "utf8");
      if (!/^\s*["']use client["']/m.test(text)) continue;
      for (const pattern of ENV_NAME_PATTERNS) {
        for (const match of text.matchAll(pattern)) {
          if (SECRET_ENV_NAMES.includes(match[1])) clientReaders.push(`${file}: ${match[1]}`);
        }
      }
    }
    expect(clientReaders).toEqual([]);
  });

  it("declares no local .env name outside the documented set (name-only check)", () => {
    const localEnv = path.join(REPO_ROOT, ".env");
    if (!existsSync(localEnv)) return; // CI and fresh clones have no local secrets
    const { declared } = declaredEnvNames();
    const unexpected = parseEnvNames(readFileSync(localEnv, "utf8")).filter((name) => !declared.has(name));
    expect(unexpected).toEqual([]);
  });
});

/* ─────────── receipt payloads: no owner PII beyond public addresses ─────────── */

type ZodDef = {
  type?: unknown;
  shape?: Record<string, unknown>;
  innerType?: unknown;
  element?: unknown;
  valueType?: unknown;
  options?: unknown;
  left?: unknown;
  right?: unknown;
  items?: unknown;
  getter?: unknown;
};
type SchemaNode = { def?: ZodDef };

/** Every object key reachable in a zod schema tree (the receipt contract's field set). */
function schemaKeys(schema: unknown): string[] {
  const keys = new Set<string>();
  const seen = new Set<unknown>();
  const visit = (node: unknown): void => {
    const def = (node as SchemaNode | undefined)?.def;
    if (!def || seen.has(node)) return;
    seen.add(node);
    if (def.type === "object" && def.shape) {
      for (const [key, child] of Object.entries(def.shape)) {
        keys.add(key);
        visit(child);
      }
    }
    const children: unknown[] = [];
    for (const value of [def.innerType, def.element, def.valueType, def.options, def.left, def.right]) {
      if (Array.isArray(value)) children.push(...value);
      else if (value !== undefined) children.push(value);
    }
    if (Array.isArray(def.items)) children.push(...def.items);
    if (typeof def.getter === "function") children.push((def.getter as () => unknown)());
    for (const child of children) visit(child);
  };
  visit(schema);
  return [...keys].sort();
}

// Identity PII only: an on-chain receipt legitimately names addresses and
// public token metadata. `state` (modeling state) and `token` (tokenDeltas)
// are deliberately absent — they name non-PII receipt fields.
const PII_KEY_PATTERN =
  /\b(email|e_mail|phone|tel|mobile|ssn|passport|birth|dob|user_agent|first_name|last_name|full_name|user_name|display_name|nickname|geolocation|latitude|longitude|ip|ip_addr|address_line|mailing)\b/;
const SECRET_KEY_PATTERN = /\b(secret|password|passwd|passphrase|api_key|apikey|credential|private_key|auth_token|bearer)\b/;

/** Rejected receipt keys, checked against the snake_cased key form. */
function rejectedReceiptKeys(name: string, schema: unknown): string[] {
  const offenders: string[] = [];
  for (const key of schemaKeys(schema)) {
    const normalized = key
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/-/g, "_")
      .toLowerCase();
    if (PII_KEY_PATTERN.test(normalized) || SECRET_KEY_PATTERN.test(normalized)) offenders.push(`${name}.${key}`);
  }
  return offenders;
}

const RECEIPT_SCHEMAS: ReadonlyArray<[name: string, schema: unknown]> = [
  ["MintStateSchema", MintStateSchema],
  ["PoolStateSchema", PoolStateSchema],
  ["PositionStateSchema", PositionStateSchema],
  ["RewardModelingStateSchema", RewardModelingStateSchema],
  ["DiscoveryRecordSchema", DiscoveryRecordSchema],
  ["CurrentEconomicsSchema", CurrentEconomicsSchema],
  ["BaselinesSchema", BaselinesSchema],
  ["LvrStateSchema", LvrStateSchema],
  ["ArmEconomicsSchema", ArmEconomicsSchema],
  ["ScenarioCellSchema", ScenarioCellSchema],
  ["TypedFailureSchema", TypedFailureSchema],
  ["InspectRejectedSchema", InspectRejectedSchema],
  ["SourceManifestSchema", SourceManifestSchema],
  ["VerdictReceiptSchema", VerdictReceiptSchema],
  ["InspectReceiptSchema", InspectReceiptSchema],
  ["RequestExitReceiptSchema", RequestExitReceiptSchema],
  ["VerdictResponseSchema", VerdictResponseSchema],
];

describe("receipt payload hygiene", () => {
  it("carries no PII-shaped or secret-shaped key in any receipt schema", () => {
    expect(RECEIPT_SCHEMAS.flatMap(([name, schema]) => rejectedReceiptKeys(name, schema))).toEqual([]);
  });

  it("carries identity only as public addresses: owner is an address string, walletMode an enum", () => {
    expect(schemaKeys(PositionStateSchema)).toContain("owner");
    // zod v4 internals: an object schema's `def.shape[key].def.type` names the leaf type.
    const shape = (PositionStateSchema as SchemaNode).def?.shape;
    expect((shape?.owner as SchemaNode | undefined)?.def?.type).toBe("string");
    expect(schemaKeys(DiscoveryRecordSchema)).toContain("walletMode");
    const discoveryShape = (DiscoveryRecordSchema as SchemaNode).def?.shape;
    expect((discoveryShape?.walletMode as SchemaNode | undefined)?.def?.type).toBe("enum");
  });
});

/* ──────────── route surface: nodejs runtime + pipeline maxDuration ──────────── */

/** Routes that run pipeline work declare a platform ceiling (Task 39 carry). */
const PIPELINE_ROUTE_PATTERN = /api\/(verdict\/route|inspect\/route|demo-candidate\/route)\.ts$/;

describe("route surface", () => {
  it("declares runtime nodejs on every route and maxDuration on every pipeline route", async () => {
    const routeFiles = readdirSync(API_ROOT, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name === "route.ts")
      .map((entry) => path.join(entry.parentPath, entry.name));
    expect(routeFiles.length).toBeGreaterThanOrEqual(6); // the Task 39 route set

    const missingRuntime: string[] = [];
    const pipelineFiles = routeFiles.filter((file) => PIPELINE_ROUTE_PATTERN.test(file));
    expect(pipelineFiles).toHaveLength(3);
    for (const file of routeFiles) {
      // Exception to static imports: the route modules are discovered by
      // walking src/app/api at runtime — there is no author-time specifier.
      const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
      if (mod.runtime !== "nodejs") missingRuntime.push(file);
      if (PIPELINE_ROUTE_PATTERN.test(file)) {
        expect(typeof mod.maxDuration).toBe("number");
        expect(mod.maxDuration as number).toBeGreaterThanOrEqual(1);
      }
    }
    expect(missingRuntime).toEqual([]);
  });
});

/* ──────────────── typed scenario rejection (Task 39 review carry) ──────────────── */

describe("fixture scenario rejection", () => {
  it("buildDeps rejects a malformed scenario name with the typed error", () => {
    expect(() => buildDeps("../escape", { fixtureRoot: path.join(REPO_ROOT, "fixtures") })).toThrow(
      InvalidScenarioError,
    );
  });

  it("a well-formed but nonexistent scenario name is the typed error too (400, not a catch-all 500)", () => {
    try {
      buildDeps("routes-main", { fixtureRoot: "/nonexistent/lpverdict-fixtures" });
      expect.unreachable("expected the typed invalid-scenario error");
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidScenarioError);
    }
  });

  it("depsForRequest maps the typed error to a 400 HttpError", () => {
    const request = new Request(`https://lpverdict.test/api/demo-candidate?scenario=${encodeURIComponent("../escape")}`);
    expect(() => depsForRequest(request)).toThrow(HttpError);
    try {
      depsForRequest(request);
    } catch (error) {
      expect((error as HttpError).status).toBe(400);
    }
  });
});

/* ───────────── client bundle hygiene (Task 56, SPEC-FE §8/§10) ───────────── */

const STATIC_ROOT = path.join(REPO_ROOT, ".next", "static");
const WALKER = path.join(REPO_ROOT, "scripts", "check-render-only.mts");

/** Runs the render-only walker as its script; the positional argument is the audited root. */
function runRenderOnly(args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [WALKER, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as { status: number | null; stdout: string; stderr: string };
    return { status: failure.status ?? -1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

// Lowercase attribute forms only: React's synthetic `onClick={…}` prop is
// component code, not an inline HTML event handler — the §10 grep targets
// the markup forms a nonce policy would block.
const INLINE_HANDLER_PATTERN = /\b(?:onclick|onerror|onload)=/;

/** Env-var-shaped patterns (SPEC-FE §10) — never bare tokens like `RPC`. */
const SECRET_BUNDLE_PATTERNS: ReadonlyArray<[name: string, pattern: RegExp]> = [
  ["process.env.", /process\.env\./],
  ["COINGECKO_", /COINGECKO_/],
  ["HELIUS_", /HELIUS_/],
  ["RPC_URL", /RPC_URL/],
];

/** Secret-pattern scan of one file set; mirrored by the e2e lane's bundle gate. */
function secretPatternOffenders(files: string[]): string[] {
  const offenders: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const [name, pattern] of SECRET_BUNDLE_PATTERNS) {
      if (pattern.test(text)) offenders.push(`${file}: ${name}`);
    }
  }
  return offenders;
}

describe("client bundle hygiene", () => {
  it("ships no inline event handler anywhere under src/", () => {
    const files = sourceFiles(SRC_ROOT);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      if (INLINE_HANDLER_PATTERN.test(readFileSync(file, "utf8"))) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it("client bundle imports no kernel code (render-only walker)", () => {
    const run = runRenderOnly([SRC_ROOT]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("clean");
  });

  it("the walker flags a bait client file importing kernel code", () => {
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
      const run = runRenderOnly([baitRoot]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("bait.tsx");
      expect(run.stderr).toContain("econ");
    } finally {
      rmSync(baitRoot, { recursive: true, force: true });
    }
  });

  it("the built client bundle carries no secret-shaped patterns", (ctx) => {
    // CI runs `test` before `build`, so the vitest lane only has a bundle to
    // scan after a local/earlier build; the e2e job builds first (the
    // Playwright webServer) and asserts the same grep against a fresh one.
    ctx.skip(!existsSync(STATIC_ROOT), "requires a production build (.next/static); run pnpm build first");
    const files = readdirSync(STATIC_ROOT, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name));
    expect(files.length).toBeGreaterThan(0);
    expect(secretPatternOffenders(files)).toEqual([]);
  });

  it("the CSP-covered pages render per request: force-dynamic on /, /legend, /_not-found", () => {
    // A per-request nonce cannot exist in build-time HTML, so a prerendered
    // page's bootstrap scripts are unnonced and `strict-dynamic` leaves it
    // unhydrated (Task 56 review Critical 1, controller ruling: force-dynamic
    // on all three). Pinning the module exports catches the class: any new
    // prerenderable page route joins this list.
    const pages: ReadonlyArray<[file: string, dynamic: unknown]> = [
      ["src/app/page.tsx", landingPageModule.dynamic],
      ["src/app/legend/page.tsx", legendPageModule.dynamic],
      ["src/app/not-found.tsx", notFoundPageModule.dynamic],
    ];
    for (const [file, dynamic] of pages) {
      expect(dynamic, file).toBe("force-dynamic");
    }
  });

  it("the walker terminates on a // prologue line without trailing newline", () => {
    const baitRoot = mkdtempSync(path.join(tmpdir(), "lpverdict-render-only-eol-"));
    try {
      mkdirSync(path.join(baitRoot, "src"), { recursive: true });
      // A prologue ending in a line comment with no trailing newline has no
      // "\n" to skip to — the parser used to spin forever on it.
      writeFileSync(path.join(baitRoot, "src", "comment-only.tsx"), "// trailing comment, no newline", "utf8");
      const run = runRenderOnly([baitRoot]);
      expect(run.status).toBe(0);
      expect(run.stdout).toContain("0 client entries");
    } finally {
      rmSync(baitRoot, { recursive: true, force: true });
    }
  });
});
