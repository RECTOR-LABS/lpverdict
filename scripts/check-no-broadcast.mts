/**
 * No-broadcast gate (Task 40, SPEC-BE §11): the default runtime is
 * inspection-only — no private-key input, no signing, no transaction
 * submission. This gate scans compiled source under `src/` for the
 * broadcast/signing literals and exits non-zero on any hit, so a call site
 * cannot land unnoticed. Comments are not exempt: keeping the literals out
 * of `src/` entirely keeps the gate a plain scan.
 *
 * Wired as the first half of `pnpm test`. The security suite asserts the
 * gate through its injected-path-list mode: an explicit file argument (the
 * never-compiled `.ts.txt` bait) is scanned verbatim and must be flagged.
 *
 * Runs under plain `node` (erasable-only TypeScript — no enums, no
 * parameter properties) with zero dependencies.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Case-insensitive so compound camelCase entry points cannot slip the
// substrings through: `partiallySignTransaction` carries `signTransaction`,
// `signAndSendTransaction` carries `sendTransaction`.
const BROADCAST_PATTERN =
  /sendTransaction|sendRawTransaction|signTransaction|Keypair\.fromSeed|Keypair\.fromSecretKey|PRIVATE_KEY/i;

/** Only compiled source is walked by default; `.ts.txt` bait fixtures stay inert. */
const SOURCE_EXTENSIONS: string[] = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const SKIPPED_DIRECTORIES: string[] = ["node_modules", ".next", ".git"];

interface BroadcastHit {
  file: string;
  line: number;
  matched: string;
}

/** Every compiled source file under `root`, deterministically ordered. */
function collectSourceFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.includes(entry.name)) walk(path.join(dir, entry.name));
      } else if (entry.isFile() && SOURCE_EXTENSIONS.includes(path.extname(entry.name))) {
        files.push(path.join(dir, entry.name));
      }
    }
  };
  walk(root);
  return files.sort();
}

/**
 * Resolves the path list: an explicit file argument is scanned verbatim
 * whatever its extension — the injected-path-list mode the security suite
 * exercises with the never-compiled `.ts.txt` bait — while directories are
 * walked as compiled source.
 */
function collectScanTargets(roots: string[]): string[] {
  const files: string[] = [];
  for (const root of roots) {
    if (statSync(root).isFile()) {
      files.push(root);
      continue;
    }
    files.push(...collectSourceFiles(root));
  }
  return files.sort();
}

/** Scans exactly the files given, one hit record per matching line. */
function scanFiles(files: string[]): BroadcastHit[] {
  const hits: BroadcastHit[] = [];
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split("\n");
    for (let index = 0; index < lines.length; index++) {
      const matched = lines[index].match(BROADCAST_PATTERN);
      if (matched !== null) hits.push({ file, line: index + 1, matched: matched[0] });
    }
  }
  return hits;
}

function main(roots: string[]): number {
  const files = roots.length > 0 ? collectScanTargets(roots) : collectSourceFiles("src");
  const hits = scanFiles(files);
  if (hits.length > 0) {
    for (const hit of hits) console.error(`${hit.file}:${hit.line}: broadcast/signing literal "${hit.matched}"`);
    console.error("check-no-broadcast: the default runtime must stay inspection-only (SPEC-BE §11)");
    return 1;
  }
  console.log(`check-no-broadcast: clean (${files.length} source files)`);
  return 0;
}

/* Run only as a script — importing the module (the security suite) must not scan. */
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
