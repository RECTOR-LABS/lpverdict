import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { verdictPlainSentence } from "@/components/verdict/copy";
import { VerdictHero } from "@/components/verdict/verdict-hero";
import { formatValue } from "@/lib/format";
import { parseVerdictReceipt, type VerdictReceipt } from "@/schema/receipt";

import { makeReceipt } from "./helpers/receipt";

/**
 * The verdict hero (SPEC-FE §6.1, SPEC-UIUX §1a signature moment): every
 * test renders a recorded receipt fixture parsed through the shared zod
 * schema. The client is render-only: every number on screen is a receipt
 * field; the only arithmetic is exact display-space splitting for the
 * CategoryBar widths, which never replaces a receipt value.
 */

const fixtureDir = process.env.LPVERDICT_FIXTURE_DIR!;

function load(name: string): VerdictReceipt {
  return parseVerdictReceipt(
    JSON.parse(readFileSync(path.join(fixtureDir, "receipts", name), "utf8")),
  );
}

const uncertain = load("robust-rebalance-receipt.json");
const conditional = load("conditional-rebalance-receipt.json");
const reduce = load("active-share-warnings-receipt.json");
const excludedReward = load("excluded-reward-receipt.json");

const UNCERTAIN_LEGEND = "We can't prove the numbers: no recommendation.";
const CONDITIONAL_LEGEND = "Right in normal cases, fails under stress: failing cells shown.";

function verdictSlot(): HTMLElement {
  return screen.getByLabelText("Verdict outcome");
}

function incomeSplit(): HTMLElement {
  return screen.getByLabelText("Income split");
}

afterEach(cleanup);

describe("verdict hero (SPEC-FE §6.1, SPEC-UIUX §1a)", () => {
  it("renders the uncertain receipt's outcome and confidence as text + icon at verdict prominence", () => {
    render(<VerdictHero receipt={uncertain} />);

    const slot = verdictSlot();
    const outcome = within(slot).getByText("UNCERTAIN");
    expect(outcome).toBeInTheDocument();
    const confidence = within(slot).getByText("not supportable");
    expect(confidence).toBeInTheDocument();
    // Text + icon, never color-only (F-17): each word carries an svg glyph.
    expect(slot.querySelector("svg")).not.toBeNull();

    // The legend sits inline in the verdict slot itself, never below as a
    // warning, and no recommendation label leaks into the slot (§5: a
    // UNCERTAIN never reads as a recommendation).
    expect(within(slot).getByText(UNCERTAIN_LEGEND)).toBeInTheDocument();
    expect(within(slot).queryByText("WAIT")).toBeNull();
  });

  it("moves the receipt hashes one click down, verbatim, behind a closed disclosure", () => {
    render(<VerdictHero receipt={uncertain} />);

    const hashes = screen.getByLabelText("Receipt hashes");
    const disclosure = hashes.closest("details");
    expect(disclosure).not.toBeNull();
    expect(disclosure).not.toHaveAttribute("open");
    expect(within(hashes).getByText(uncertain.verdictHash)).toBeInTheDocument();
    expect(within(hashes).getByText(uncertain.evaluationHash)).toBeInTheDocument();

    // No hash is layer-1 text: strip the disclosure from the hero and the hashes are gone.
    const hero = document
      .querySelector("[data-slot='verdict-hero']")!
      .cloneNode(true) as HTMLElement;
    for (const d of Array.from(hero.querySelectorAll("details"))) d.remove();
    expect(hero.textContent).not.toContain(uncertain.verdictHash);
  });

  it("leads with the plain sentence derived from the typed outcome, receipt framing included", () => {
    render(<VerdictHero receipt={uncertain} />);
    const sentence = screen.getByText(verdictPlainSentence("UNCERTAIN"));
    expect(sentence).toHaveAttribute("data-slot", "verdict-plain-sentence");
  });

  it.each([
    ["conditional-rebalance-receipt.json", "WAIT"],
    ["active-share-warnings-receipt.json", "REDUCE"],
  ] as const)("pins the plain sentence to %s's typed outcome", (fixture, outcome) => {
    render(<VerdictHero receipt={load(fixture)} />);
    expect(screen.getByText(verdictPlainSentence(outcome))).toBeInTheDocument();
  });

  it("pins the REBALANCE plain sentence to the stub's typed outcome", () => {
    // makeReceipt defaults to outcome REBALANCE / robust.
    render(<VerdictHero receipt={makeReceipt()} />);
    expect(screen.getByText(verdictPlainSentence("REBALANCE"))).toBeInTheDocument();
  });

  it("pins the EXIT plain sentence to its typed outcome", () => {
    render(<VerdictHero receipt={makeReceipt({ outcome: "EXIT", selectedAction: "EXIT" })} />);
    expect(screen.getByText(verdictPlainSentence("EXIT"))).toBeInTheDocument();
  });

  it("renders the provenance line with each component and its source", () => {
    render(<VerdictHero receipt={uncertain} />);

    const lines = screen.getByLabelText("Arithmetic provenance");
    // Derivation order: position value now, fees, rewards, costs, then the
    // two baselines — every value a receipt field, each with its source.
    expect(
      within(lines).getByText(formatValue(uncertain.current.totalValueB, "B")),
    ).toBeInTheDocument();
    expect(within(lines).getByText("Fees over horizon")).toBeInTheDocument();
    expect(within(lines).getByText(formatValue("6451522.56", "B"))).toBeInTheDocument();
    expect(within(lines).getByText("Modeled rewards")).toBeInTheDocument();
    expect(within(lines).getByText(formatValue("0.4", "B"))).toBeInTheDocument();
    expect(within(lines).getByText("Execution costs")).toBeInTheDocument();
    expect(within(lines).getByText(formatValue("0", "B"))).toBeInTheDocument();
    expect(within(lines).getByText("HODL baseline")).toBeInTheDocument();
    expect(
      within(lines).getByText(formatValue(uncertain.baselines.hodlValue, "B")),
    ).toBeInTheDocument();
    expect(within(lines).getByText("Passive-LP baseline")).toBeInTheDocument();
    expect(
      within(lines).getByText(formatValue(uncertain.baselines.passiveValue, "B")),
    ).toBeInTheDocument();
    // The mandated passive-baseline disclosure label (§6.2).
    expect(within(lines).getByText("before fees, rewards and costs")).toBeInTheDocument();
  });

  it("renders the headline net number as a receipt field at text-4xl tabular prominence", () => {
    render(<VerdictHero receipt={uncertain} />);

    const headline = screen.getByLabelText("Projected net value");
    // The selected arm's net value at the core cell at the current price.
    expect(
      within(headline).getByText(formatValue("6502373.928915681656409498", "B")),
    ).toBeInTheDocument();
    expect(headline.querySelector(".text-4xl")).not.toBeNull();
    expect(headline.querySelector(".tabular-nums")).not.toBeNull();
  });

  it("splits horizon income into fees and rewards with legends", () => {
    render(<VerdictHero receipt={uncertain} />);

    const split = incomeSplit();
    expect(within(split).getByText("fees")).toBeInTheDocument();
    expect(within(split).getByText("rewards")).toBeInTheDocument();
    expect(within(split).getByText(formatValue("6451522.56", "B"))).toBeInTheDocument();
    expect(within(split).getByText(formatValue("0.4", "B"))).toBeInTheDocument();
  });

  it("renders the conditional legend inline with the WAIT outcome", () => {
    render(<VerdictHero receipt={conditional} />);

    const slot = verdictSlot();
    expect(within(slot).getByText("WAIT")).toBeInTheDocument();
    expect(within(slot).getByText("conditional")).toBeInTheDocument();
    expect(within(slot).getByText(CONDITIONAL_LEGEND)).toBeInTheDocument();
  });

  it("renders the recommended arm's net value with its formatDelta badge", () => {
    render(<VerdictHero receipt={reduce} />);

    expect(within(verdictSlot()).getByText("REDUCE")).toBeInTheDocument();
    const headline = screen.getByLabelText("Projected net value");
    expect(
      within(headline).getByText(formatValue("4892718.937645011242307623", "B")),
    ).toBeInTheDocument();
    const badge = within(headline).getByText("-1,609,654.991270670414101875");
    expect(badge).toBeInTheDocument();
    expect(badge.getAttribute("data-direction")).toBe("error");
  });

  it("renders the typed reward exclusion instead of a zero rewards line", () => {
    render(<VerdictHero receipt={excludedReward} />);

    const split = incomeSplit();
    const exclusion = "rewards excluded: reward mint has no trusted USD price at usdAsOf";
    expect(within(split).getByText(exclusion)).toBeInTheDocument();
    expect(within(split).queryByText(formatValue("0", "B"))).toBeNull();
  });

  it("renders a designed empty state when the receipt has no core cell at the current price", () => {
    // The shared test stub: a schema-complete receipt with no cells.
    const stub = makeReceipt();
    render(<VerdictHero receipt={stub} />);

    expect(within(verdictSlot()).getByText("REBALANCE robust")).toBeInTheDocument();
    expect(
      screen.getByText(/No paired core cell at the current price in this receipt/),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Projected net value")).toBeNull();
  });

  it("renders an honest empty track when the anchor cell's horizon income is zero", () => {
    // A schema-complete core cell at the stub's current price with all-zero
    // income: the bar must degrade to an empty track, never divide by zero.
    render(<VerdictHero receipt={makeReceipt({ cells: [coreCellAtCurrentPrice("0", "0")] })} />);

    const split = incomeSplit();
    expect(within(split).getAllByText("0 B")).toHaveLength(2);
    // No CategoryBar rendered on a zero total; the empty track stands in.
    expect(split.querySelector('[tremor-id="tremor-raw"]')).toBeNull();
    expect(split.querySelector(".h-2")).not.toBeNull();
    // The headline and its delta badge still render from receipt fields.
    const headline = screen.getByLabelText("Projected net value");
    expect(within(headline).getByText(formatValue("10990", "B"))).toBeInTheDocument();
    expect(within(headline).getByText("-10")).toBeInTheDocument();
  });

  it("splits income with unequal fraction lengths on one shared decimal grid", () => {
    // Receipt decimal strings strip trailing zeros, so fee and reward
    // fraction lengths differ in general; the slice ratio must compare the
    // two values on one scale ("10.5" vs "200" is ~5% / ~95%, never 1e-1
    // units against 1e-0 units).
    render(
      <VerdictHero receipt={makeReceipt({ cells: [coreCellAtCurrentPrice("10.5", "200")] })} />,
    );

    const bar = incomeSplit().querySelector('[tremor-id="tremor-raw"]');
    expect(bar).not.toBeNull();
    const percents = Array.from(bar!.querySelectorAll("[style]")).map((slice) =>
      Number.parseFloat((slice as HTMLElement).style.width),
    );
    // 10.5/210.5 vs 200/210.5 (jsdom serializes widths at ~6 significant
    // digits, so assert with tolerance); the pair sums to ~100%.
    expect(percents[0]).toBeCloseTo(4.988123, 4);
    expect(percents[1]).toBeCloseTo(95.011876, 4);
    expect(percents[0] + percents[1]).toBeCloseTo(100, 4);
  });
});

/** A core cell at the stub's current price carrying the given anchor income. */
function coreCellAtCurrentPrice(
  feeIncome: string,
  rewardIncome: string,
): VerdictReceipt["cells"][number] {
  return {
    price: "100",
    horizonDays: 7,
    volumeQ: "0.50",
    tirLevel: "mid",
    coverage: "1",
    costLevel: "base",
    anomalyLevel: "observed",
    endpointEligible: { WAIT: true, REBALANCE: true, REDUCE: true, EXIT: true },
    feeIncome: { WAIT: feeIncome, REBALANCE: feeIncome, REDUCE: feeIncome, EXIT: "0" },
    rewardIncome: { WAIT: rewardIncome, REBALANCE: rewardIncome, REDUCE: rewardIncome, EXIT: "0" },
    netValue: { WAIT: "11000", REBALANCE: "10990", REDUCE: "10970", EXIT: "11000" },
    delta: { REBALANCE: "-10", REDUCE: "-30", EXIT: "0" },
    core: true,
    seriesCounts: { inside: 1, outside: 0, straddling: 0, missing: 0 },
  };
}
