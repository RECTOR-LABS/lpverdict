// Loads the symlinked .env for every gate script that imports this lib.
// scripts/storage/migrate.ts (Tasks 23/28) reads the same .env only once it
// adds its own `import "dotenv/config"` or imports this lib — the plan's
// "Task 2 dotenv loading" for migrate.ts holds only through such an import.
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
 * Secret names that must never appear with a value in written evidence. The
 * CoinGecko marker is the header name, the Turso marker the env var name.
 */
const SECRET_MARKERS = ["x-cg-pro-api-key", "TURSO_AUTH_TOKEN"] as const;

/**
 * A https:// URL counts as an RPC URL by its host name only: any host
 * containing "rpc", plus the configured Solana/gateway hosts that do not
 * (SOLANA_RPC_URL and SOLANA_RPC_ALLOWLIST entries — the operator config is
 * authoritative). Docs and other https links never trip the sanitizer.
 */
const RPC_HOST_MARKERS = [
  "rpc",
  "api.mainnet-beta.solana.com",
  "api.devnet.solana.com",
  "api.testnet.solana.com",
  ".g.alchemy.com",
  ".quiknode.pro",
] as const;

const URL_PATTERN = /https:\/\/[^\s"'<>]+/gi;
const SECRETISH_PARAM_NAME = /\b(key|token|secret|password|signature)\b/i;
const PATH_SECRET_SEGMENT = /(?:^|\/)[A-Za-z0-9_-]{24,}(?=\/|$)/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const GATE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Hosts named by operator config: SOLANA_RPC_URL itself and every
 * comma-separated SOLANA_RPC_ALLOWLIST origin (empty-string values unset).
 * Covers key-in-path providers without enumerating them. Malformed config
 * throws naming the variable — config errors must not silently weaken the
 * sanitizer.
 */
function configuredRpcHosts(): Set<string> {
  const hosts = new Set<string>();
  const addOrigin = (envName: string, raw: string): void => {
    const origin = raw.trim();
    try {
      hosts.add(new URL(origin).hostname.toLowerCase());
    } catch {
      // Credential-bearing variable: name the variable, never the value.
      throw new Error(`${envName} is not a URL/origin`);
    }
  };
  const rpcUrl = env("SOLANA_RPC_URL");
  if (rpcUrl !== undefined) addOrigin("SOLANA_RPC_URL", rpcUrl);
  const allowlist = env("SOLANA_RPC_ALLOWLIST");
  if (allowlist !== undefined) {
    for (const entry of allowlist.split(",")) {
      if (entry.trim() !== "") addOrigin("SOLANA_RPC_ALLOWLIST", entry);
    }
  }
  return hosts;
}

function isRpcHost(host: string, rpcHosts: Set<string>): boolean {
  return RPC_HOST_MARKERS.some((marker) => host.includes(marker)) || rpcHosts.has(host);
}

/**
 * True when a URL carries secret-shaped content: embedded userinfo, a
 * key/token-shaped query parameter, or — for RPC hosts — an unstructured
 * long path segment (key-in-path providers).
 */
function credentialBearingUrl(url: URL, rpcHosts: Set<string>): boolean {
  if (url.username !== "" || url.password !== "") return true;
  for (const name of url.searchParams.keys()) {
    if (SECRETISH_PARAM_NAME.test(name)) return true;
  }
  return (
    isRpcHost(url.hostname.toLowerCase(), rpcHosts) && PATH_SECRET_SEGMENT.test(url.pathname)
  );
}

/**
 * Redacts one evidence string and collects refusal violations as a side
 * effect. Value-bearing secrets (marker name plus value, credential-bearing
 * URL) land in `violations` and the caller throws — nothing is written.
 * Occurrences that merely name a marker are redacted ("TURSO_AUTH_TOKEN is
 * not set" → "[TURSO_AUTH_TOKEN] is not set", RPC URLs → "[RPC_URL host]")
 * so fail evidence always lands without leaking a value.
 */
function sanitizeValue(
  field: string,
  value: string,
  violations: string[],
  rpcHosts: Set<string>,
): string {
  let out = value;
  for (const marker of SECRET_MARKERS) {
    const source = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Optional closing quote/bracket before the separator: serialized
    // "name + value" forms ("TURSO_AUTH_TOKEN": "…", headers={"x": "…"})
    // are value-bearing too.
    if (new RegExp(`${source}["'\\]]?\\s*[:=]\\s*\\S`, "i").test(value)) {
      violations.push(`"${field}" carries a value for secret "${marker}"`);
    }
    out = out.replace(new RegExp(source, "gi"), `[${marker}]`);
  }
  out = out.replace(URL_PATTERN, (url) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      // Not a parsable URL, so it cannot be an RPC URL.
      return url;
    }
    const host = parsed.hostname.toLowerCase();
    if (credentialBearingUrl(parsed, rpcHosts)) {
      violations.push(`"${field}" carries a credential-bearing URL (${host})`);
      return url;
    }
    if (isRpcHost(host, rpcHosts)) {
      return `[RPC_URL ${host}]`;
    }
    return url;
  });
  return out;
}

function sanitize(evidence: GateEvidence): GateEvidence {
  const violations: string[] = [];
  // Operator config is validated eagerly: a malformed SOLANA_RPC_URL or
  // SOLANA_RPC_ALLOWLIST entry refuses every write, URL or not.
  const rpcHosts = configuredRpcHosts();
  const clean = (field: string, value: string): string =>
    sanitizeValue(field, value, violations, rpcHosts);
  const redacted: GateEvidence = {
    ...evidence,
    gate: clean("gate", evidence.gate),
    runAtUtc: clean("runAtUtc", evidence.runAtUtc),
    // "pass"/"fail" can never carry a marker or URL — no sanitizing needed.
    verdict: evidence.verdict,
    passCriterion: clean("passCriterion", evidence.passCriterion),
    measured: clean("measured", evidence.measured),
    failAction: clean("failAction", evidence.failAction),
    inputs: evidence.inputs.map((input, index) => clean(`inputs[${index}]`, input)),
  };
  if (violations.length > 0) {
    throw new Error(`gate evidence refused: ${violations.join("; ")}`);
  }
  return redacted;
}

async function writeEvidence(evidence: GateEvidence): Promise<void> {
  if (!GATE_NAME.test(evidence.gate)) {
    throw new Error(`invalid gate name for an evidence file: "${evidence.gate}"`);
  }
  const date = evidence.runAtUtc.slice(0, 10);
  if (!ISO_DATE.test(date)) {
    throw new Error(`invalid runAtUtc for an evidence file: "${evidence.runAtUtc}"`);
  }
  const dir = env(EVIDENCE_DIR_OVERRIDE) ?? DEFAULT_EVIDENCE_DIR;
  const file = path.join(dir, `${evidence.gate}-${date}.json`);
  await mkdir(dir, { recursive: true });
  await writeFile(file, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
}

/**
 * Runs one gate: executes `fn`, validates its evidence against
 * {@link GateEvidenceSchema}, redacts name-only secret mentions and refuses
 * value-bearing secrets, writes `evidence/day-1/<gate>-<date>.json`, and
 * returns the verdict. The caller script decides `process.exitCode` — this
 * never exits the process. A throwing gate becomes fail evidence carrying
 * the error message in `measured`; evidence that fails validation is a
 * harness bug and throws.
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
  const evidence = sanitize(GateEvidenceSchema.parse(raw));
  await writeEvidence(evidence);
  return evidence.verdict;
}

/**
 * Reads one environment variable, treating an empty-string value as unset.
 * The `import "dotenv/config"` above loads the symlinked `.env` for gate
 * scripts (see the note there for migrate.ts).
 */
export function env(name: string): string | undefined {
  const value = process.env[name];
  return value === "" ? undefined : value;
}
