import { createClient } from "@libsql/client";
import { describe, expect, it } from "vitest";

import { runMigrations } from "@/storage/migrate";
import { createStoreForClient } from "@/storage/store";
import { buildDeps } from "@/pipeline/deps";
import { computeVerdict } from "@/pipeline/engine";
import { evaluatePolicy, exposureShares } from "@/econ/policy";
import { parseVerdictReceipt } from "@/schema/receipt";
import type { Dec } from "@/econ/units";

/**
 * The exposure/activeShare UNIT-BASIS pin (controller-required, post-T49):
 * §6.10 rules "exposure percentages are xP/V_LP" against PERCENT-form
 * thresholds (99.5% single-token gate, 10% active-share warn). The policy
 * comparison is fraction-vs-fraction and stays that way — the ×100 lives at
 * the RECEIPT EXPORT BOUNDARY only, so `exposureAPct`/`exposureBPct` are
 * percent-form strings ("62.4251" meaning 62.4251%) and the warnings stay
 * coherent with them. A partial fix (emission scaled, comparison rescaled or
 * vice versa) flips exactly one of the two halves below.
 *
 * Both layers are driven through the real code paths — `evaluatePolicy` and
 * `exposureShares` for the gates, the real pipeline over the committed
 * robust-rebalance world for the receipt fields. No warning is hand-mocked.
 */

/** Exact ×100 in Dec-string space: an independent oracle for the boundary. */
function percentOf(fraction: Dec): Dec {
  const neg = fraction.startsWith("-");
  const digits = neg ? fraction.slice(1) : fraction;
  const [intPart, fracRaw = ""] = digits.split(".");
  const frac = fracRaw.replace(/0+$/, "");
  const int = (intPart + frac.slice(0, 2).padEnd(2, "0")).replace(/^0+(?=\d)/, "");
  const rest = frac.slice(2);
  return (neg ? "-" : "") + int + (rest ? `.${rest}` : "");
}

const ZERO_ACTIVE_SHARE = "0.07"; // 7% — below the 10% warn gate

describe("exposure unit basis (§6.10): comparison fraction-form, receipt percent-form", () => {
  it("keeps the policy gates fraction-form: 70% exposure and 7% active share stay clean", () => {
    const exposure = exposureShares("700", "300", "1000", "1");
    expect(exposure.aPct).toBe("0.7");
    const decision = evaluatePolicy({ s0: ZERO_ACTIVE_SHARE, exposure, vLp: "1000" });
    expect(decision.warnings).not.toContain("SINGLE_TOKEN_RANGE_EXPOSURE");
    expect(decision.warnings).not.toContain("ACTIVE_SHARE_WARNING");
    expect(decision.rebalanceBlocked).toBe(false);
  });

  it("fires SINGLE_TOKEN_RANGE_EXPOSURE at a 99.9% fraction, never at the percent misread", () => {
    const exposure = exposureShares("999", "1", "1000", "1");
    expect(exposure.aPct).toBe("0.999");
    const decision = evaluatePolicy({ s0: ZERO_ACTIVE_SHARE, exposure, vLp: "1000" });
    expect(decision.warnings).toContain("SINGLE_TOKEN_RANGE_EXPOSURE");
  });

  it("fires ACTIVE_SHARE_WARNING at a 12% active share fraction, below the 25% block", () => {
    const exposure = exposureShares("700", "300", "1000", "1");
    const decision = evaluatePolicy({ s0: "0.12", exposure, vLp: "1000" });
    expect(decision.warnings).toContain("ACTIVE_SHARE_WARNING");
    expect(decision.warnings).not.toContain("ACTIVE_SHARE_UNSUPPORTED");
    expect(decision.rebalanceBlocked).toBe(false);
  });

  it("the exact-dec ×100 oracle agrees with the gate arithmetic", () => {
    expect(percentOf(exposureShares("700", "300", "1000", "1").aPct)).toBe("70");
    expect(percentOf("0.999")).toBe("99.9");
    expect(percentOf("0.624251")).toBe("62.4251");
    expect(percentOf("0")).toBe("0");
  });

  it("the engine's receipt exposure fields are percent-form (end-to-end, robust-rebalance world)", async () => {
    const client = createClient({ url: ":memory:" });
    await runMigrations(client);
    const deps = buildDeps("robust-rebalance", {
      nowUtc: () => "2026-12-06T01:00:00.000Z",
      store: createStoreForClient(client),
    });
    const response = await computeVerdict({ demo: true }, deps);
    expect(response.class).toBe("receipt");
    if (response.class !== "receipt") return;
    const receipt = parseVerdictReceipt(response.receipt);
    // The world's position holds 62.4251% / 37.5749% of the principal — the
    // receipt must carry the PERCENT strings, not the fractions 0.624251 /
    // 0.375749 (exact-dec equality against the independent oracle, never a
    // float compare).
    expect(receipt.current.exposureAPct).toBe(percentOf("0.624251"));
    expect(receipt.current.exposureBPct).toBe("37.5749");
    // Active-liquidity shares are percent-form at the receipt boundary too:
    // the world's s0 is the fraction 0.002 (= 0.2%).
    expect(receipt.current.activeShare).toBe(percentOf("0.002"));
    expect(receipt.current.warnings).not.toContain("SINGLE_TOKEN_RANGE_EXPOSURE");
  });
});
