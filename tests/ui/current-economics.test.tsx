import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { CurrentEconomics } from "@/components/economics/current-economics";
import { parseVerdictReceipt, type CurrentEconomics as CurrentEconomicsFields } from "@/schema/receipt";

/**
 * The observed-state screen (SPEC-UIUX §4 screen 5): every test renders a
 * recorded receipt — the income-split fixture's current block, mutated only
 * where the case under test needs another recorded shape (UNKNOWN exposure,
 * an excluded reward state, a populated token-risk context). The client is
 * render-only: nothing here may compute, scale or fabricate a value.
 */

const incomeSplit = parseVerdictReceipt(
  JSON.parse(
    readFileSync(path.join(process.env.LPVERDICT_FIXTURE_DIR!, "receipts", "income-split-receipt.json"), "utf8"),
  ),
);

function renderScreen(current: CurrentEconomicsFields = incomeSplit.current, tokenRisk = incomeSplit.tokenRisk) {
  return render(
    <CurrentEconomics current={current} pool={incomeSplit.inputs.pool} tokenRisk={tokenRisk} />,
  );
}

afterEach(cleanup);

describe("current-economics screen (SPEC-UIUX §4 screen 5)", () => {
  it("renders the income-split current block with unit and source labels", () => {
    renderScreen();

    // Protocol-confirmed fees owed, in quote units — no projected fee here.
    expect(screen.getByText("Fees owed (protocol-confirmed)")).toBeInTheDocument();
    expect(screen.getByText("0.000085 B")).toBeInTheDocument();

    // Position amounts and exposures, verbatim receipt strings with units.
    expect(screen.getByText("31.74378539 A")).toBeInTheDocument();
    expect(screen.getByText("19,107.183441 B")).toBeInTheDocument();
    expect(screen.getByText("62.4251 %")).toBeInTheDocument();
    expect(screen.getByText("37.5749 %")).toBeInTheDocument();

    // Pool price and range bounds in B per A.
    expect(screen.getByText("1,000 B/A")).toBeInTheDocument();
    expect(screen.getByText("980.984087674130433 B/A")).toBeInTheDocument();
    expect(screen.getByText("1,032.515853388558318 B/A")).toBeInTheDocument();

    // Principal and total value in quote units.
    expect(screen.getByText("50,850.96883068165136496 B")).toBeInTheDocument();
    expect(screen.getByText("50,850.96891568165136496 B")).toBeInTheDocument();

    // Active-liquidity share and the position-derived inventory (raw).
    expect(screen.getByText("0.2 %")).toBeInTheDocument();
    expect(screen.getByText("31,743,785,390 raw")).toBeInTheDocument();
    expect(screen.getByText("19,107,183,440 raw")).toBeInTheDocument();

    // No declared top-up is an explicit absence, never a fabricated zero.
    expect(screen.getByText("None declared")).toBeInTheDocument();

    // Every value row carries a source label (labels left / numbers right).
    expect(screen.getAllByText(/position token account|pool account|receipt|position-derived/).length).toBeGreaterThan(
      0,
    );
  });

  it("renders UNKNOWN exposure as the literal UNKNOWN, never 0%", () => {
    renderScreen({ ...incomeSplit.current, exposureAPct: "UNKNOWN", exposureBPct: "UNKNOWN" });

    expect(screen.getAllByText("UNKNOWN")).toHaveLength(2);
    expect(screen.queryByText(/0\s?%/)).not.toBeInTheDocument();
    expect(screen.queryByText("UNKNOWN %")).not.toBeInTheDocument();
  });

  it("carries the in-range state as text plus icon, never color-only", () => {
    renderScreen();

    const inRange = screen.getByText("In range").closest("[data-slot='range-state']");
    expect(inRange).not.toBeNull();
    expect(inRange!.querySelector("svg")).not.toBeNull();
  });

  it("carries the out-of-range state as text plus icon, never color-only", () => {
    renderScreen({ ...incomeSplit.current, inRange: false });

    const outOfRange = screen.getByText("Out of range").closest("[data-slot='range-state']");
    expect(outOfRange).not.toBeNull();
    expect(outOfRange!.querySelector("svg")).not.toBeNull();
  });

  it("renders CoinGecko attribution beside the pool-identity and token-risk blocks", () => {
    renderScreen(incomeSplit.current, {
      address: incomeSplit.inputs.pool.mints.a.address,
      holderContext: "Holder distribution context returned by the token info endpoint.",
    });

    const poolBlock = screen.getByLabelText("Pool identity");
    expect(within(poolBlock).getByText(/CoinGecko API/)).toBeInTheDocument();
    expect(within(poolBlock).getByText(incomeSplit.inputs.pool.address)).toBeInTheDocument();

    const riskBlock = screen.getByLabelText("Token risk context");
    expect(within(riskBlock).getByText(/CoinGecko API/)).toBeInTheDocument();
    // Sanitized untrusted text renders as text only.
    expect(within(riskBlock).getByText("Holder distribution context returned by the token info endpoint.")).toBeInTheDocument();
  });

  it("renders a designed empty state when no token-risk context was returned", () => {
    renderScreen();

    expect(screen.getByText("No token-risk context was returned for this run.")).toBeInTheDocument();
  });

  it("renders per-reward modeling states with reasons", () => {
    renderScreen({
      ...incomeSplit.current,
      rewardStates: [
        incomeSplit.current.rewardStates[0]!,
        {
          mint: "ExcludedRewardMint111111111111111111111111111",
          emissionsPerSecond: "2",
          vaultBalanceRaw: "1000",
          priceUsd: null,
          state: "excluded",
          reason: "reward mint has no trusted USD price at usdAsOf",
        },
      ],
    });

    expect(screen.getByText("modeled")).toBeInTheDocument();
    expect(screen.getByText("excluded")).toBeInTheDocument();
    expect(screen.getByText("reward mint has no trusted USD price at usdAsOf")).toBeInTheDocument();
  });

  it("renders policy flags and a designed none state", () => {
    renderScreen({ ...incomeSplit.current, warnings: ["ACTIVE_SHARE_WARNING"] });
    expect(screen.getByText("Large share of pool — projections less reliable")).toBeInTheDocument();

    cleanup();
    renderScreen({ ...incomeSplit.current, warnings: [] });
    expect(screen.getByText("None")).toBeInTheDocument();
  });
});
