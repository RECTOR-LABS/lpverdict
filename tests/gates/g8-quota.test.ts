import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CoinGeckoQuota } from "../../src/providers/coingecko";
import {
  quotaGateVerdict,
  walletModeConfig,
  lvrModeConfig,
  RATIFIED_AT_UTC,
} from "../../scripts/gates/g8-quota";

// The G8 quota verdict rule (ruling (d): confirm Analyst quota live) fails
// closed: every unparseable count collapses to 0 in CoinGeckoClient.quota(),
// so a magnitude check per field is the whole gate — a zero remaining credit
// means the run-time quota is exhausted, and a shapeless response must never
// pass a live gate.
const base: CoinGeckoQuota = {
  plan: "analyst",
  rateLimitPerMinute: 500,
  monthlyCallCredit: 500000,
  remainingCalls: 123456,
};

describe("quotaGateVerdict", () => {
  it("passes a real Analyst-shaped quota", () => {
    expect(quotaGateVerdict(base)).toEqual({ pass: true, reasons: [] });
  });

  it("fails when the response names no plan", () => {
    const verdict = quotaGateVerdict({ ...base, plan: "" });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.some((reason) => reason.includes("plan"))).toBe(true);
  });

  it("fails below the Analyst rate-limit floor", () => {
    const verdict = quotaGateVerdict({ ...base, rateLimitPerMinute: 30 });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.some((reason) => reason.includes("Analyst floor"))).toBe(true);
  });

  it("fails below the Analyst monthly-credit floor", () => {
    const verdict = quotaGateVerdict({ ...base, monthlyCallCredit: 10_000 });
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.some((reason) => reason.includes("Analyst floor"))).toBe(true);
  });

  it("passes at or above the floors (an upgrade keeps the gate green)", () => {
    expect(quotaGateVerdict({ ...base, rateLimitPerMinute: 1000, monthlyCallCredit: 1_000_000 })).toEqual({
      pass: true,
      reasons: [],
    });
  });

  it("passes the CoinGecko 'Other' tier label when the magnitudes carry the Analyst signature", () => {
    // Live observation 2026-12-06: /key labels this key's tier "Other" while
    // returning the Analyst magnitudes — the label alone must not fail the gate.
    expect(quotaGateVerdict({ ...base, plan: "Other" })).toEqual({ pass: true, reasons: [] });
  });

  it("fails on an exhausted or missing remaining credit", () => {
    for (const remainingCalls of [0, Number.NaN, -1]) {
      const verdict = quotaGateVerdict({ ...base, remainingCalls });
      expect(verdict.pass).toBe(false);
      expect(verdict.reasons.some((reason) => reason.includes("remaining"))).toBe(true);
    }
  });

  it("fails on a zero or missing monthly credit", () => {
    for (const monthlyCallCredit of [0, Number.NaN]) {
      const verdict = quotaGateVerdict({ ...base, monthlyCallCredit });
      expect(verdict.pass).toBe(false);
      expect(verdict.reasons.some((reason) => reason.includes("monthly call credit"))).toBe(true);
    }
  });

  it("collects every failing field, not just the first", () => {
    const verdict = quotaGateVerdict({ plan: "", rateLimitPerMinute: 0, monthlyCallCredit: 0, remainingCalls: 0 });
    expect(verdict.reasons).toHaveLength(4);
  });
});

describe("ruling-derived configs (RECTOR rulings bundle of record 2026-12-06)", () => {
  it("wallet mode is the DR-1 docs default: third-party demo position, owner as presumed fee payer", () => {
    expect(walletModeConfig()).toEqual({
      mode: "third_party_owner_as_fee_payer",
      ratifiedAtUtc: RATIFIED_AT_UTC,
      ruledBy: "rector",
    });
  });

  it("LVR is enabled-with-coverage (ADR-11 row 7)", () => {
    expect(lvrModeConfig()).toEqual({ enabled: true });
  });

  it("reads the committed configs written by the live gate", () => {
    const repoRoot = resolve(import.meta.dirname, "../..");
    const wallet = JSON.parse(readFileSync(resolve(repoRoot, "config/wallet-mode.json"), "utf8"));
    const lvr = JSON.parse(readFileSync(resolve(repoRoot, "config/lvr-mode.json"), "utf8"));
    expect(wallet).toEqual(walletModeConfig());
    expect(lvr).toEqual(lvrModeConfig());
  });
});
