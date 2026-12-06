// Gate G8 (Task 35): live Analyst-quota verification — the ruling-(d) run-time
// confirm — plus the DR-1 wallet-mode and ADR-11 row-7 LVR ruling configs.
//
// The quota leg runs GET /key against the CoinGecko Pro API (the key travels
// only in the x-cg-pro-api-key header, never the URL) and records the real
// quota numbers — plan name and the three counts; the key value itself is
// never printed. The config legs write the RECTOR ruling of record
// (2026-12-06, leg 9, docs defaults): (a) wallet mode = read-only
// third-party demo position, owner as presumed fee payer (ADR-7), and
// (e) LVR enabled-with-coverage (ADR-11 row 7). Ruling (b) ratified
// config/policy.json as committed — no threshold changed; ruling (f) keeps
// devnet out of scope and is recorded in the task report only.
//
// Importing this module is side-effect free (tests import its helpers); the
// gate body runs only when the script is executed directly.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CoinGeckoClient, type CoinGeckoQuota } from "../../src/providers/coingecko";
import type { GateEvidence } from "../../src/schema/gate";
import { env, runGate } from "./lib";

/** Quota leg: a single GET /key with retry margin inside the typical-run budget. */
const RUN_BUDGET_CALLS = 5;

/** Ruling (a) of record: RECTOR, 2026-12-06 (leg 9, docs defaults), ADR-7. */
const WALLET_MODE_RULING = "third_party_owner_as_fee_payer" as const;
/** The ruling bundle's ratification instant of record. */
export const RATIFIED_AT_UTC = "2026-12-06T10:53:00Z";

export interface WalletModeConfig {
  mode: "third_party_owner_as_fee_payer" | "rector_funded_wallet";
  ratifiedAtUtc: string;
  ruledBy: "rector";
}

/** Ruling (e) of record: ADR-11 row 7 — LVR enabled-with-coverage. */
export interface LvrModeConfig {
  enabled: boolean;
}

/**
 * The Analyst entitlement signature (ruling (d): confirm Analyst quota live).
 * CoinGecko's /key labels this key's tier "Other"; the magnitudes are the
 * Analyst plan's (500 requests/min, 500,000 calls/month, verified live
 * 2026-12-06), so the verdict checks the floors, not the display label.
 */
export const ANALYST_RATE_LIMIT_PER_MINUTE = 500;
export const ANALYST_MONTHLY_CALL_CREDIT = 500_000;

export function walletModeConfig(ratifiedAtUtc: string = RATIFIED_AT_UTC): WalletModeConfig {
  return { mode: WALLET_MODE_RULING, ratifiedAtUtc, ruledBy: "rector" };
}

export function lvrModeConfig(): LvrModeConfig {
  return { enabled: true };
}

/**
 * G6 rewardGateVerdict precedent: the verdict rule is an exported pure
 * function and fails closed. `CoinGeckoClient.quota()` collapses every
 * unparseable field to 0, so "positive" covers present, parseable and
 * non-negative in one magnitude check per count; the rate limit and monthly
 * credit must additionally meet the Analyst floors (ruling (d)).
 */
export function quotaGateVerdict(quota: CoinGeckoQuota): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (quota.plan === "") {
    reasons.push("quota response names no plan — GET /key did not return the quota shape");
  }
  // `x >= floor` negated (not `x < floor`): NaN fails the comparison and
  // must fail the gate — asNumber normally collapses it to 0, but the rule
  // stands on its own.
  if (!(quota.rateLimitPerMinute >= ANALYST_RATE_LIMIT_PER_MINUTE)) {
    reasons.push(
      `rate limit ${quota.rateLimitPerMinute}/min is below the Analyst floor ` +
        `${ANALYST_RATE_LIMIT_PER_MINUTE}/min — quota shape unusable or tier downgraded`,
    );
  }
  if (!(quota.monthlyCallCredit >= ANALYST_MONTHLY_CALL_CREDIT)) {
    reasons.push(
      `monthly call credit ${quota.monthlyCallCredit} is below the Analyst floor ` +
        `${ANALYST_MONTHLY_CALL_CREDIT} — plan entitlement unusable or tier downgraded`,
    );
  }
  if (!(quota.remainingCalls > 0)) {
    reasons.push("remaining call credit missing or zero — the run-time quota is exhausted");
  }
  return { pass: reasons.length === 0, reasons };
}

function writeJsonConfig(relPath: string, value: unknown): string {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const file = resolve(repoRoot, relPath);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return relPath;
}

/** Writes the ruling-derived configs and returns the paths written. */
export function writeRulingConfigs(): string[] {
  writeJsonConfig("config/wallet-mode.json", walletModeConfig());
  writeJsonConfig("config/lvr-mode.json", lvrModeConfig());
  return ["config/wallet-mode.json", "config/lvr-mode.json"];
}

const meta: Omit<GateEvidence, "verdict" | "measured" | "runAtUtc"> = {
  gate: "g8-quota",
  passCriterion:
    "GET /key live returns the quota shape with the Analyst signature — plan labeled, rate limit ≥ 500/min and monthly credit ≥ 500,000 (CoinGecko labels this tier \"Other\"; the magnitudes are the Analyst plan), remaining credit > 0 — with config/wallet-mode.json (DR-1: third-party demo position, owner as presumed fee payer, ADR-7) and config/lvr-mode.json (ADR-11 row 7: enabled-with-coverage) written from the RECTOR ruling of record",
  failAction:
    "STOP: the CoinGecko quota is unverified or exhausted — quota-dependent gates and runs cannot proceed until the Analyst plan is confirmed live; the ruling configs remain records of record and stand once the quota is restored",
  inputs: [
    "pro-api.coingecko.com GET /key (quota)",
    "COINGECKO_API_KEY (header only, never URL)",
    "RECTOR rulings bundle of record 2026-12-06: (a) DR-1 wallet mode, (b) thresholds ratified as committed, (e) LVR enabled-with-coverage",
  ],
};

async function verifyQuotaLive(): Promise<GateEvidence> {
  const runAtUtc = new Date().toISOString();
  // A live gate must not answer from fixture mode: the dispatch command
  // unsets LPVERDICT_FIXTURE_DIR, and the gate refuses a run where it is set.
  if (env("LPVERDICT_FIXTURE_DIR") !== undefined) {
    throw new Error("g8 is a live gate: unset LPVERDICT_FIXTURE_DIR (dispatch command: env -u LPVERDICT_FIXTURE_DIR)");
  }
  const client = new CoinGeckoClient({ apiKey: env("COINGECKO_API_KEY") ?? "" });
  client.startRunBudget(RUN_BUDGET_CALLS);
  const quota = await client.quota();
  const { pass, reasons } = quotaGateVerdict(quota);
  const configs = writeRulingConfigs();
  const measured = pass
    ? `quota live: plan=${quota.plan} (CoinGecko's tier label; the Analyst signature is the magnitude pair ` +
      `${quota.rateLimitPerMinute}/min ≥ ${ANALYST_RATE_LIMIT_PER_MINUTE}/min and ` +
      `${quota.monthlyCallCredit} monthly credit ≥ ${ANALYST_MONTHLY_CALL_CREDIT}); ` +
      `remaining_calls=${quota.remainingCalls}; ` +
      `ruling configs written: ${configs.join(", ")} (wallet mode ${WALLET_MODE_RULING}, LVR enabled-with-coverage); ` +
      "thresholds: config/policy.json ratified as committed (ruling b — no amendment)"
    : `quota verification failed: ${reasons.join("; ")}`;
  return { ...meta, runAtUtc, verdict: pass ? "pass" : "fail", measured };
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
  const verdict = await runGate(meta, verifyQuotaLive);
  console.log(`g8-quota: ${verdict}`);
  if (verdict === "fail") {
    process.exitCode = 1;
  }
}
