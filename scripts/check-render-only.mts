/**
 * Render-only gate (Task 56, SPEC-FE §1/§8): the client never computes
 * verdicts, scenario math or hashes — every number on screen is a receipt
 * field and hashes stay opaque strings. This gate walks the client graph at
 * SOURCE level: from every file whose directive prologue opens with
 * `"use client"` (leading comments allowed), it
 * resolves relative and `@/`-alias imports transitively and fails when any
 * path resolves into the economics kernel (`<root>/econ/**`) or when a
 * hash-assembly/scenario-math symbol binds inside the client graph.
 *
 * Symbol grep (SPEC-FE §8: `createHash|sha256|canonicalJson|netValue|
 * decideVerdict|hashScope`) runs at BINDING positions only — an imported
 * binding or a local declaration. Reading the receipt FIELD `netValue`
 * (`cell.netValue[action]`) is the sanctioned render-only data flow: the
 * value crossed the §4 receipt boundary as a stored string, and a substring
 * scan would flag the app's own render path.
 *
 * The built bundle is never consulted here: kernel detection stays
 * source-level (the secret-hygiene bundle grep is the separate, bundle-level
 * check of SPEC-FE §10 and lives in the test suites).
 *
 * Usage: node scripts/check-render-only.mts [root]   (default: `src`)
 * The `@/` alias resolves against the audited root itself — tsconfig maps
 * `@/*` to `src/*`, and a bait root (the suites' temp fixture) maps `@/`
 * into itself, so one resolver serves both.
 *
 * Exit codes: 0 clean, 1 violation, 2 usage error. Runs under plain `node`
 * (erasable-only TypeScript — no enums, no parameter properties) with zero
 * dependencies.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_EXTENSIONS: string[] = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/**
 * The directive must open the file's directive prologue: leading comments
 * and whitespace are fine (the vendored Tremor sources carry a license
 * header), any other statement before it is not a client entry.
 */
function hasClientDirective(text: string): boolean {
  let rest = text;
  for (;;) {
    rest = rest.replace(/^[ \t\r\n]+/, "");
    if (rest.startsWith("//")) {
      const nl = rest.indexOf("\n");
      if (nl === -1) return false;
      rest = rest.slice(nl + 1);
      continue;
    }
    if (rest.startsWith("/*")) {
      const end = rest.indexOf("*/");
      if (end === -1) return false;
      rest = rest.slice(end + 2);
      continue;
    }
    break;
  }
  return /^["']use client["'][ \t]*;?/.test(rest);
}

/** Same specifier surface as the security suite's import scan; `from "…"` also covers `export … from "…"`. */
const IMPORT_PATTERN = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;

/** SPEC-FE §8 markers: hash assembly + scenario-math symbols. */
const KERNEL_SYMBOLS: readonly string[] = [
  "createHash",
  "sha256",
  "canonicalJson",
  "netValue",
  "decideVerdict",
  "hashScope",
];

/** Binding positions only (import clause or declaration) — see doc comment. */
function kernelBindingPattern(symbol: string): RegExp {
  return new RegExp(
    `(?:\\bimport\\s+(?:type\\s+)?(?:\\{[^}]*\\b${symbol}\\b[^}]*\\}|\\*\\s+as\\s+${symbol}\\b|${symbol}\\s+from)` +
      `|\\b(?:function|const|let|class)\\s+${symbol}\\b)`,
  );
}

const KERNEL_BINDINGS: ReadonlyArray<[symbol: string, pattern: RegExp]> = KERNEL_SYMBOLS.map((symbol) => [
  symbol,
  kernelBindingPattern(symbol),
]);

function isSourceFile(file: string): boolean {
  return SOURCE_EXTENSIONS.includes(path.extname(file));
}

/** Is the file a client entry: its directive prologue opens with `"use client"`. */
function isClientEntry(file: string): boolean {
  return hasClientDirective(readFileSync(file, "utf8"));
}

/** Every compiled source file under `root`, deterministically ordered. */
function collectSourceFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name));
      } else if (entry.isFile() && isSourceFile(entry.name)) {
        files.push(path.join(dir, entry.name));
      }
    }
  };
  walk(root);
  return files.sort();
}

/**
 * Resolves a specifier against the audited root; null = outside the graph
 * (bare package specifier, non-source asset such as CSS, or unresolvable).
 */
function resolveSpecifier(specifier: string, fromFile: string, root: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) {
    base = path.join(root, specifier.slice(2));
  } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return null;
  }
  const candidates: string[] = [base];
  for (const ext of SOURCE_EXTENSIONS) {
    candidates.push(base + ext, path.join(base, `index${ext}`));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile() && isSourceFile(candidate)) return candidate;
  }
  return null;
}

interface Violation {
  file: string;
  kind: "kernel-path" | "kernel-symbol";
  detail: string;
}

function walkClientGraph(root: string): { entryCount: number; graphCount: number; violations: Violation[] } {
  const entries = collectSourceFiles(root).filter(isClientEntry);
  const econRoot = path.join(root, "econ");
  const violations: Violation[] = [];

  const inGraph = new Set<string>(entries);
  const queue: string[] = [...entries];

  while (queue.length > 0) {
    const file = queue.shift()!;
    const text = readFileSync(file, "utf8");

    for (const match of text.matchAll(IMPORT_PATTERN)) {
      const resolved = resolveSpecifier(match[1], file, root);
      if (resolved === null) continue;
      if (resolved.startsWith(econRoot + path.sep)) {
        violations.push({
          file: path.relative(root, file),
          kind: "kernel-path",
          detail: `${match[1]} -> ${path.relative(root, resolved)}`,
        });
        // The kernel's own internals are not client code — the edge is the
        // violation; do not descend into it.
        continue;
      }
      if (!inGraph.has(resolved)) {
        inGraph.add(resolved);
        queue.push(resolved);
      }
    }

    for (const [symbol, pattern] of KERNEL_BINDINGS) {
      if (pattern.test(text)) {
        violations.push({ file: path.relative(root, file), kind: "kernel-symbol", detail: symbol });
      }
    }
  }

  return { entryCount: entries.length, graphCount: inGraph.size, violations };
}

function main(argv: string[]): number {
  if (argv.length > 1) {
    console.error("usage: node scripts/check-render-only.mts [root]");
    return 2;
  }
  const root = path.resolve(argv[0] ?? "src");
  const rootStat = statSync(root, { throwIfNoEntry: false });
  if (rootStat === undefined) {
    console.error(`check-render-only: root not found: ${root}`);
    return 2;
  }
  if (!rootStat.isDirectory()) {
    console.error(`check-render-only: root is not a directory: ${root}`);
    return 2;
  }

  const { entryCount, graphCount, violations } = walkClientGraph(root);
  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(
        violation.kind === "kernel-path"
          ? `${violation.file}: client graph reaches the kernel: ${violation.detail}`
          : `${violation.file}: kernel symbol binds in the client graph: ${violation.detail}`,
      );
    }
    console.error(
      "check-render-only: the client renders receipts only — no kernel code in the client graph (SPEC-FE §1, §8)",
    );
    return 1;
  }
  console.log(`check-render-only: clean (${entryCount} client entries, ${graphCount} files in the client graph)`);
  return 0;
}

/* Run only as a script — importing the module must not scan. */
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
