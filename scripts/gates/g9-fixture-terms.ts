// Gate G9 (Task 35, ADR-9): records the fixture-terms ruling of read —
// fixtures stay UNPUBLISHED, keyless replay is NOT claimed, and the
// keyless-replay limitation IS disclosed (RECTOR ruling of record
// 2026-12-06, leg 9, docs default). Raw CoinGecko responses are never
// published; every committed fixture is synthesized. Publication would
// require verified terms with CoinGecko support and is out of scope unless
// RECTOR amends the ruling; Task 62's README states the limitation and
// Task 63's pre-flip scan enforces the no-raw-recording rule downstream.
//
// Offline gate: no network call. Importing this module is side-effect free
// (tests import its helpers); the gate body runs only when the script is
// executed directly.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { GateEvidence } from "../../src/schema/gate";
import { runGate } from "./lib";

export interface FixtureTermsConfig {
  fixturePublished: boolean;
  keylessReplayClaimed: boolean;
  limitationDisclosed: boolean;
}

export function fixtureTermsConfig(): FixtureTermsConfig {
  return { fixturePublished: false, keylessReplayClaimed: false, limitationDisclosed: true };
}

export function writeFixtureTermsConfig(): string {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const file = resolve(repoRoot, "config/fixture-terms.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(fixtureTermsConfig(), null, 2)}\n`, "utf8");
  return "config/fixture-terms.json";
}

const meta: Omit<GateEvidence, "verdict" | "measured" | "runAtUtc"> = {
  gate: "g9-fixture-terms",
  passCriterion:
    "config/fixture-terms.json written from the ADR-9 docs-default ruling of record: fixtures unpublished, keyless replay not claimed, keyless-replay limitation disclosed",
  failAction:
    "STOP: the fixture-terms record is missing or disagrees with the ADR-9 ruling — Task 62's README claims and Task 63's pre-flip scan cannot proceed until the ruling is recorded",
  inputs: [
    "RECTOR rulings bundle of record 2026-12-06: (c) G9/ADR-9 fixture terms — unpublished with the keyless-replay limitation disclosed",
    "ADR-9: raw CoinGecko responses are never published",
  ],
};

async function recordFixtureTerms(): Promise<GateEvidence> {
  const runAtUtc = new Date().toISOString();
  const written = writeFixtureTermsConfig();
  const config = fixtureTermsConfig();
  const measured =
    `${written} = ${JSON.stringify(config)} — fixture unpublished with the keyless-replay ` +
    "limitation disclosed (README disclosure lands with Task 62); publication after verified " +
    "terms would be a RECTOR plan amendment and has not been ruled";
  return { ...meta, runAtUtc, verdict: "pass", measured };
}

const INVOKED_DIRECTLY = (() => {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (INVOKED_DIRECTLY) {
  const verdict = await runGate(meta, recordFixtureTerms);
  console.log(`g9-fixture-terms: ${verdict}`);
  if (verdict === "fail") {
    process.exitCode = 1;
  }
}
