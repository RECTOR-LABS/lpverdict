import "dotenv/config";

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GateEvidenceSchema, type GateEvidence } from "../../src/schema/gate";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_EVIDENCE_DIR = path.join(REPO_ROOT, "evidence", "day-1");

// Test seam: points the evidence writer at a scratch directory.
const EVIDENCE_DIR_OVERRIDE = "LPVERDICT_EVIDENCE_DIR";

/**
 * Secret names that must never appear in written evidence. The CoinGecko
 * marker is the header name, the Turso marker the env var name.
 */
const SECRET_MARKERS = ["x-cg-pro-api-key", "TURSO_AUTH_TOKEN"] as const;

/**
 * A https:// URL counts as an RPC URL by its host name only: any host
 * containing "rpc", plus the well-known Solana/gateway hosts that do not.
 * Docs and other https links therefore never trip the sanitizer.
 */
const RPC_HOST_MARKERS = [
  "rpc",
  "api.mainnet-beta.solana.com",
  "api.devnet.solana.com",
  "api.testnet.solana.com",
  ".g.alchemy.com",
  ".quiknode.pro",
] as const;

/**
 * SOLANA_RPC_ALLOWLIST names the permitted RPC origins (comma-separated,
 * empty-string values unset). When set, its host names are authoritative for
 * the RPC-URL check as well: any evidence URL pointing at an allowlisted host
 * is flagged, covering key-in-path providers without enumerating them.
 */
function allowlistHosts(): Set<string> {
  const raw = env("SOLANA_RPC_ALLOWLIST");
  if (raw === undefined) return new Set();
  const hosts = new Set<string>();
  for (const entry of raw.split(",")) {
    const origin = entry.trim();
    if (origin === "") continue;
    try {
      hosts.add(new URL(origin).hostname.toLowerCase());
    } catch {
      throw new Error(`SOLANA_RPC_ALLOWLIST entry is not an origin: "${origin}"`);
    }
  }
  return hosts;
}

function secretViolations(field: string, value: string): string[] {
  const violations: string[] = [];
  const lowered = value.toLowerCase();
  for (const marker of SECRET_MARKERS) {
    if (lowered.includes(marker.toLowerCase())) {
      violations.push(`"${field}" contains secret marker "${marker}"`);
    }
  }
  const rpcHosts = allowlistHosts();
  for (const match of value.matchAll(/https:\/\/[^\s"'<>]+/gi)) {
    try {
      const host = new URL(match[0]).hostname.toLowerCase();
      const isRpcUrl =
        RPC_HOST_MARKERS.some((marker) => host.includes(marker)) || rpcHosts.has(host);
      if (isRpcUrl) {
        violations.push(`"${field}" contains an RPC URL (${host})`);
      }
    } catch {
      // Not a parsable URL, so it cannot be an RPC URL.
    }
  }
  return violations;
}

function sanitize(evidence: GateEvidence): void {
  const fields: Array<[string, string]> = [
    ["gate", evidence.gate],
    ["runAtUtc", evidence.runAtUtc],
    ["verdict", evidence.verdict],
    ["passCriterion", evidence.passCriterion],
    ["measured", evidence.measured],
    ["failAction", evidence.failAction],
    ...evidence.inputs.map((input, index): [string, string] => [`inputs[${index}]`, input]),
  ];
  for (const [field, value] of fields) {
    const violations = secretViolations(field, value);
    if (violations.length > 0) {
      throw new Error(`gate evidence refused: ${violations.join("; ")}`);
    }
  }
}

async function writeEvidence(evidence: GateEvidence): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(evidence.gate)) {
    throw new Error(`invalid gate name for an evidence file: "${evidence.gate}"`);
  }
  const dir = process.env[EVIDENCE_DIR_OVERRIDE] ?? DEFAULT_EVIDENCE_DIR;
  const file = path.join(dir, `${evidence.gate}-${evidence.runAtUtc.slice(0, 10)}.json`);
  await mkdir(dir, { recursive: true });
  await writeFile(file, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
}

/**
 * Runs one gate: executes `fn`, validates its evidence against
 * {@link GateEvidenceSchema}, refuses to write anything containing a secret,
 * writes `evidence/day-1/<gate>-<date>.json`, and returns the verdict. The
 * caller script decides `process.exitCode` — this never exits the process.
 * A throwing gate becomes fail evidence carrying the error message in
 * `measured`; evidence that fails validation is a harness bug and throws.
 */
export async function runGate(
  meta: Omit<GateEvidence, "verdict" | "measured" | "runAtUtc">,
  fn: () => Promise<GateEvidence>,
): Promise<"pass" | "fail"> {
  let raw: GateEvidence;
  try {
    raw = await fn();
  } catch (err) {
    raw = {
      ...meta,
      verdict: "fail",
      runAtUtc: new Date().toISOString(),
      measured: err instanceof Error ? err.message : String(err),
    };
  }
  const evidence = GateEvidenceSchema.parse(raw);
  sanitize(evidence);
  await writeEvidence(evidence);
  return evidence.verdict;
}

/**
 * Reads one environment variable, treating an empty-string value as unset.
 * The `import "dotenv/config"` above loads the symlinked `.env` for every
 * gate script and `scripts/storage/migrate.ts`.
 */
export function env(name: string): string | undefined {
  const value = process.env[name];
  return value === "" ? undefined : value;
}
