/**
 * Pipeline dependency assembly (Task 37): the one construction seam the
 * route handlers and tests share.
 *
 * Fixture mode (`LPVERDICT_FIXTURE_DIR` set and non-empty) makes every
 * provider offline: the `scenario` query parameter — honored ONLY in
 * fixture mode — selects `<fixture-root>/scenarios/<name>/` as the
 * providers' fixture directory, where each scenario is a self-contained
 * offline copy of the world (an `rpc/*.json` manifest plus CoinGecko
 * response files). Without fixture mode the parameter is ignored and the
 * providers go live through their env contract (`SOLANA_RPC_URL` +
 * `SOLANA_RPC_ALLOWLIST`, `COINGECKO_API_KEY`, Turso env), with the
 * allowlist enforced inside the RPC client before any call.
 *
 * The fixture-mode clock is the scenario's pinned instant advanced by one
 * second per `buildDeps` call in this process, so a fresh run is honestly a
 * fresh snapshot (ADR-9: a new `dataAsOfUtc` ⇒ a new snapshot id) while
 * every fixture stem stays deterministic and every run stays inside the
 * freshness window its scenario's bars pin. Tests pin `nowUtc` directly
 * when they need tighter control.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { CoinGeckoClient } from "@/providers/coingecko";
import { assertWhirlpoolProgramId } from "@/providers/program-id";
import { RpcClient } from "@/providers/rpc";
import { ImportRejectionReason, VerdictResponseSchema, type VerdictResponse } from "@/schema/receipt";
import { createStore, type SnapshotStore } from "@/storage/store";

/**
 * A malformed fixture `scenario` query parameter (untrusted input). Typed
 * so the route layer maps it to a 400 by `instanceof` — never by matching
 * the message string.
 */
export class InvalidScenarioError extends Error {
  constructor(readonly scenario: string) {
    super(`invalid fixture scenario name: ${scenario}`);
    this.name = "InvalidScenarioError";
  }
}

/**
 * Optional RPC transport-hygiene cap (`RPC_MAX_CONCURRENCY`, positive
 * integer), read here at the composition seam like the other env inputs.
 * Unset or invalid → undefined, i.e. the RPC client gates nothing.
 */
export function rpcMaxConcurrency(): number | undefined {
  const raw = process.env.RPC_MAX_CONCURRENCY;
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/**
 * Optional RPC transport pacing (`RPC_MAX_RPS`, positive integer): the
 * maximum sustained send rate in requests/second. Unset or invalid →
 * undefined, i.e. the RPC client paces nothing.
 */
export function rpcMaxRps(): number | undefined {
  const raw = process.env.RPC_MAX_RPS;
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** `RPC_MAX_RPS` → minimum milliseconds between RPC send starts. */
export function rpcSendIntervalMs(): number | undefined {
  const rps = rpcMaxRps();
  return rps === undefined ? undefined : Math.ceil(1000 / rps);
}

export interface Deps {
  cg: CoinGeckoClient;
  rpc: RpcClient;
  store: SnapshotStore;
  /** The selected fixture scenario; null in live mode. */
  fixtureScenario: string | null;
  /**
   * A `rejection-*`/`failure-*` slug's bound response (Task 46): served
   * directly instead of running the pipeline, so the UI's axe sweep reaches
   * the rejection and terminal-failure screens. Null everywhere else.
   */
  fixtureResponse: VerdictResponse | null;
  /** The run clock (ISO-8601 UTC) stamped into snapshots and receipts. */
  nowUtc(): string;
}

export interface DepsOverrides {
  /** Test seam: an already-open store (e.g. `:memory:` with migrations applied). */
  store?: SnapshotStore;
  /** Test seam: a pinned clock; wins over the fixture-mode run clock. */
  nowUtc?: () => string;
  /** Test seam: the fixture root; wins over `LPVERDICT_FIXTURE_DIR`. */
  fixtureRoot?: string;
}

/** Fixture mode is exactly the env contract: set and non-empty (Task 2's rule). */
function fixtureRootOf(overrides?: DepsOverrides): string | null {
  if (overrides?.fixtureRoot !== undefined) {
    return overrides.fixtureRoot === "" ? null : overrides.fixtureRoot;
  }
  const value = process.env.LPVERDICT_FIXTURE_DIR;
  return value !== undefined && value !== "" ? value : null;
}

/** A scenario name is a directory segment, nothing else (untrusted query input). */
function sanitizeScenarioName(scenarioParam: string | null | undefined): string | null {
  if (scenarioParam === undefined || scenarioParam === null || scenarioParam === "") return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(scenarioParam) || scenarioParam.includes("..")) {
    throw new InvalidScenarioError(scenarioParam);
  }
  return scenarioParam;
}

let fixtureRunOrdinal = 0;
const FIXTURE_CLOCK_STEP_MS = 1_000;

/**
 * The run clock of a fixture run: the scenario pins its base instant, and
 * successive `buildDeps` calls advance one second so every fresh run
 * carries a fresh `dataAsOfUtc` without moving any fixture stem
 * unpredictably (one second stays inside the freshness window the
 * scenario's bars pin and never crosses a UTC-day boundary).
 */
export function fixtureRunClock(baseUtc: string): () => string {
  const ordinal = fixtureRunOrdinal++;
  return () => new Date(Date.parse(baseUtc) + ordinal * FIXTURE_CLOCK_STEP_MS).toISOString();
}

/** The shape of a bound import-rejection fixture file (`{ reason }`). */
const BoundRejectionSchema = z.object({ reason: ImportRejectionReason });

/** Slug prefixes served directly as their bound response (Task 46). */
const DIRECT_RESPONSE_SLUGS = [
  {
    pattern: /^rejection-([a-z0-9-]+)$/,
    kind: "rejection",
    dir: path.join("receipts", "import-rejections"),
  },
  {
    pattern: /^failure-([a-z0-9-]+)$/,
    kind: "typed_failure",
    dir: path.join("receipts", "typed-failures"),
  },
] as const;

/**
 * Resolves a `rejection-*`/`failure-*` scenario slug to the §8 response its
 * bound receipts fixture represents: the slug's kebab tail is the taxonomy
 * member (`rejection-non-orca-position` → `NON_ORCA_POSITION`), and the
 * fixture file is the canonical receipt fixture every UI test imports by
 * name. Any other scenario name binds nothing. A missing bound file is
 * untrusted-input territory (it surfaces as `InvalidScenarioError`,
 * route-mapped to 400); an unreadable one is an authoring defect and
 * throws plainly, like a drifted fixture shape below.
 */
function boundDirectResponse(fixtureRoot: string, scenario: string): VerdictResponse | null {
  for (const slug of DIRECT_RESPONSE_SLUGS) {
    const match = slug.pattern.exec(scenario);
    if (match === null) continue;
    const member = match[1].toUpperCase().replaceAll("-", "_");
    const rel = path.join(slug.dir, `${member}.json`);
    const file = path.join(fixtureRoot, rel);
    let raw: string;
    let parsed: unknown;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      // The slug is well-formed user input; a missing file is untrusted-input
      // territory, so it takes the typed 400 path, never a catch-all 500.
      throw new InvalidScenarioError(scenario);
    }
    try {
      parsed = JSON.parse(raw);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`fixture scenario ${scenario} binds an unreadable response file ${rel} (${message})`);
    }
    // Boundary parse: the bound file is repo-controlled JSON, but its shape
    // is contract, not assumption — a drifted fixture fails loudly here.
    const response =
      slug.kind === "rejection"
        ? { class: "rejection", reason: BoundRejectionSchema.parse(parsed).reason }
        : { class: "typed_failure", failure: parsed };
    return VerdictResponseSchema.parse(response);
  }
  return null;
}

/**
 * Builds the pipeline's providers and store. Throws `InvalidScenarioError`
 * (route-mapped to 400) on a malformed scenario name, a nonexistent
 * fixture scenario directory, or an unreadable bound response file;
 * provider construction
 * failures (missing env, non-allowlisted RPC URL) throw per their own
 * contracts.
 */
export function buildDeps(scenarioParam?: string | null, overrides: DepsOverrides = {}): Deps {
  // Boot assertion (SPEC-BE §1, binding T3/T37 ruling): every construction
  // path re-pins the Whirlpool program ID before any provider is built.
  assertWhirlpoolProgramId();
  const fixtureRoot = fixtureRootOf(overrides);
  if (fixtureRoot !== null) {
    // Fixture mode: zero network calls; the scenario directory is the world.
    const scenario = sanitizeScenarioName(scenarioParam);
    if (scenario !== null) {
      const bound = boundDirectResponse(fixtureRoot, scenario);
      if (bound !== null) {
        return {
          cg: new CoinGeckoClient({ apiKey: "fixture-mode-key-never-sent", fixtureDir: fixtureRoot }),
          rpc: RpcClient.fromEnv({ fixtureDir: fixtureRoot, maxConcurrency: rpcMaxConcurrency(), minSendIntervalMs: rpcSendIntervalMs() }),
          store: overrides.store ?? createStore(),
          fixtureScenario: scenario,
          fixtureResponse: bound,
          // The bound path runs no pipeline and stamps no snapshot, so it
          // reads no scenario clock — a root without now-utc.json serves
          // bound slugs fine. The clock stays overridable for tests.
          nowUtc: overrides.nowUtc ?? (() => new Date().toISOString()),
        };
      }
    }
    const fixtureDir = scenario === null ? fixtureRoot : path.join(fixtureRoot, "scenarios", scenario);
    if (scenario !== null && !existsSync(fixtureDir)) {
      throw new InvalidScenarioError(scenario);
    }
    const cg = new CoinGeckoClient({ apiKey: "fixture-mode-key-never-sent", fixtureDir });
    const rpc = RpcClient.fromEnv({ fixtureDir, maxConcurrency: rpcMaxConcurrency(), minSendIntervalMs: rpcSendIntervalMs() });
    const nowUtc = overrides.nowUtc ?? fixtureRunClock(readScenarioClock(fixtureDir));
    return {
      cg,
      rpc,
      store: overrides.store ?? createStore(),
      fixtureScenario: scenario,
      fixtureResponse: null,
      nowUtc,
    };
  }

  // Live mode: the scenario parameter is ignored, never leaked.
  void scenarioParam;
  return {
    cg: new CoinGeckoClient({ apiKey: requiredEnv("COINGECKO_API_KEY") }),
    rpc: RpcClient.fromEnv({ maxConcurrency: rpcMaxConcurrency(), minSendIntervalMs: rpcSendIntervalMs() }),
    store: overrides.store ?? createStore(),
    fixtureScenario: null,
    fixtureResponse: null,
    nowUtc: overrides.nowUtc ?? (() => new Date().toISOString()),
  };
}

/** Each scenario pins its own base instant; a missing pin is an authoring defect. */
function readScenarioClock(fixtureDir: string): string {
  const clockFile = path.join(fixtureDir, "now-utc.json");
  let parsed: { nowUtc?: unknown };
  try {
    parsed = JSON.parse(readFileSync(clockFile, "utf8")) as { nowUtc?: unknown };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`fixture scenario clock unreadable at ${clockFile} (${message})`);
  }
  if (typeof parsed.nowUtc !== "string" || Number.isNaN(Date.parse(parsed.nowUtc))) {
    throw new Error(`fixture scenario clock at ${clockFile} does not carry an ISO nowUtc`);
  }
  return parsed.nowUtc;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`missing required env ${name}`);
  }
  return value;
}
