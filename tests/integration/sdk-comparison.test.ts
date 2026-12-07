/**
 * §10.2 Independent Orca SDK comparison harness (Task 41, submission
 * requirement). The harness runs every comparison row against the
 * synthesized Task 37 fixture; this suite pins the row catalog, the
 * §10.2 tolerances (one raw base-unit for position amounts, exact fees
 * and action quotes at the protocol boundary) and — through corrupted
 * fixture copies — that the rows actually compare rather than echo.
 */
import { describe, expect, it } from "vitest";
import { PINNED_WHIRLPOOL_PROGRAM_ID } from "@/providers/program-id";
import { policyReduceFraction } from "@/pipeline/inspect";
import {
  compareFixture,
  fixtureSnapshot,
  loadFixture,
  type ComparisonReport,
  type SdkComparisonFixture,
} from "../../scripts/sdk-comparison/run";

const fixture = loadFixture();
const report = await compareFixture(fixture);

function rowOf(id: string, source: ComparisonReport = report) {
  const row = source.rows.find((candidate) => candidate.id === id);
  if (row === undefined) throw new Error(`missing comparison row: ${id}`);
  return row;
}

const AMOUNT_ROW_IDS = [
  "amounts-at-current-price",
  "amounts-at-lower-bound",
  "amounts-at-upper-bound",
  "amounts-below-range",
  "amounts-above-range",
] as const;

const EXACT_ROW_IDS = [
  "collect-fees-protocol-boundary",
  "collect-fees-vs-fixture",
  "close-quote",
  "decrease-fractions",
  "exit-rent-and-full-close",
  "rebalance-range-quote",
] as const;

const clone = (source: SdkComparisonFixture): SdkComparisonFixture =>
  JSON.parse(JSON.stringify(source)) as SdkComparisonFixture;

describe("§10.2 row catalog", () => {
  it("covers every submission requirement and passes on the synthesized fixture", () => {
    const ids = new Set(report.rows.map((row) => row.id));
    for (const required of [...AMOUNT_ROW_IDS, ...EXACT_ROW_IDS]) {
      expect(ids.has(required), `missing row ${required}`).toBe(true);
    }
    for (const required of [
      "tick-index-to-sqrt-price",
      "sqrt-price-to-tick-index",
      "sqrt-price-to-human-price",
      "tick-index-to-human-price",
      "human-price-to-sqrt-price",
      "program-id-and-deployment",
      "sdk-idl-decode-vs-literals",
      "protocol-derived-accounts",
      "quote-surface-is-instruction-free",
      "adaptive-fee-crosscheck",
    ]) {
      expect(ids.has(required), `missing row ${required}`).toBe(true);
    }
    expect(report.mode).toBe("fixture");
    expect(report.allPass).toBe(true);
  });

  it("feeds the SDK-quote adapter a well-formed normalized snapshot", () => {
    const snapshot = fixtureSnapshot(fixture);
    expect(snapshot.snapshotId).not.toBe("");
    expect(Date.parse(snapshot.computedAt)).not.toBeNaN();
    expect(Number.isInteger(snapshot.chainSlot)).toBe(true);
    expect(Date.parse(snapshot.dataAsOf)).not.toBeNaN();
    expect(Date.parse(snapshot.usdAsOf)).not.toBeNaN();
  });
});

describe("position amounts (§10.2 row 1)", () => {
  it("holds the one-raw-base-unit tolerance at all five price states", () => {
    for (const id of AMOUNT_ROW_IDS) {
      const row = rowOf(id);
      expect(row.pass, `${id} failed: ${JSON.stringify(row.detail)}`).toBe(true);
      expect(row.tolerance).toContain("raw base unit");
      expect(BigInt(row.detail.diffARaw as string)).toBeLessThanOrEqual(BigInt(1));
      expect(BigInt(row.detail.diffBRaw as string)).toBeLessThanOrEqual(BigInt(1));
    }
  });

  it("keeps the out-of-range states one-sided like the SDK utilities", () => {
    expect(rowOf("amounts-below-range").detail.kernelAmountBRaw).toBe("0");
    expect(rowOf("amounts-above-range").detail.kernelAmountARaw).toBe("0");
  });
});

describe("tick/√price conversions (§10.2 row 2)", () => {
  it("matches the core tick-index → sqrt-price utility within the documented x64 bound", () => {
    const row = rowOf("tick-index-to-sqrt-price");
    expect(row.pass).toBe(true);
    expect(BigInt(row.detail.maxDiffX64 as string)).toBeLessThanOrEqual(BigInt(64));
    expect(Number(row.detail.checkedTicks)).toBeGreaterThanOrEqual(5);
  });

  it("recovers the tick index within one 1bp tick of the core utility at every point", () => {
    const row = rowOf("sqrt-price-to-tick-index");
    expect(row.pass).toBe(true);
    expect(row.tolerance).toContain("±1 tick");
    expect(Number(row.detail.beyondOneTick)).toBe(0);
    expect(Number(row.detail.checkedPoints)).toBeGreaterThanOrEqual(6);
  });

  it("matches the core f64 price conversions within the documented relative bound", () => {
    for (const id of [
      "sqrt-price-to-human-price",
      "tick-index-to-human-price",
      "human-price-to-sqrt-price",
    ]) {
      const row = rowOf(id);
      expect(row.pass, `${id} failed: ${JSON.stringify(row.detail)}`).toBe(true);
      expect(Number(row.detail.maxRelErr)).toBeLessThanOrEqual(1e-12);
    }
  });
});

describe("fees and action quotes (§10.2 rows 3–4)", () => {
  it("is exact at the protocol boundary and against the frozen authoring quotes", () => {
    for (const id of EXACT_ROW_IDS) {
      const row = rowOf(id);
      expect(row.pass, `${id} failed: ${JSON.stringify(row.detail)}`).toBe(true);
      expect(row.tolerance).toBe("exact");
    }
  });

  it("reproduces the fixture's frozen close/decrease/fee/range values", () => {
    const close = rowOf("close-quote").detail;
    expect(close.adapterQuoteA).toBe(fixture.expectedQuotes.closeQuoteA);
    expect(close.adapterQuoteB).toBe(fixture.expectedQuotes.closeQuoteB);
    const decrease = rowOf("decrease-fractions").detail;
    expect(decrease.withdrawnA_r25).toBe(fixture.expectedQuotes.decrease25A);
    expect(decrease.withdrawnB_r25).toBe(fixture.expectedQuotes.decrease25B);
    const fees = rowOf("collect-fees-vs-fixture").detail;
    expect(fees.adapterFeeOwedA).toBe(fixture.expectedQuotes.collectFeesA);
    expect(fees.adapterFeeOwedB).toBe(fixture.expectedQuotes.collectFeesB);
    const range = rowOf("rebalance-range-quote").detail;
    expect(range.adapterLiquidity).toBe(fixture.expectedQuotes.rangeQuote.liquidity);
    expect(range.adapterDeployedARaw).toBe(fixture.expectedQuotes.rangeQuote.deployedARaw);
    expect(range.adapterResidualBRaw).toBe(fixture.expectedQuotes.rangeQuote.residualBRaw);
    // Task 62 carry (T41 review): the frozen range check verifies the B-side
    // deployment, so the detail must record the frozen B reference too — a
    // B-side failure otherwise logs the frozen A value only.
    expect(range.frozenDeployedBRaw).toBe(fixture.expectedQuotes.rangeQuote.deployedBRaw);
  });
});

describe("program, IDL and protocol derivation (§10.2 rows 5–6)", () => {
  it("re-runs the pinned program/deployment assertion", () => {
    const row = rowOf("program-id-and-deployment");
    expect(row.pass).toBe(true);
    expect(row.detail.pinnedProgramId).toBe(PINNED_WHIRLPOOL_PROGRAM_ID);
    expect(row.detail.sdkMainnetDeploymentProgramId).toBe(PINNED_WHIRLPOOL_PROGRAM_ID);
    expect(row.detail.fixtureProgramId).toBe(fixture.meta.programId);
    expect(row.detail.bootAssertionPassed).toBe(true);
    // Task 62 carry (T41 review): the detail always carries the assertion
    // outcome's "why" — null on the passing path, the thrown message on failure.
    expect(row.detail.bootAssertionError).toBeNull();
    expect(typeof row.detail.mainnetDeploymentConfigAddress).toBe("string");
    expect(row.detail.mainnetDeploymentConfigAddress).not.toBe("");
  });

  it("decodes the synthesized blobs with the pinned IDL codecs onto the literals", () => {
    const row = rowOf("sdk-idl-decode-vs-literals");
    expect(row.pass, `decode mismatches: ${JSON.stringify(row.detail)}`).toBe(true);
    expect(row.detail.decodedLiquidity).toBe(fixture.literals.liquidityPool);
    expect(row.detail.decodedPositionLiquidity).toBe(fixture.literals.positionLiquidity);
    expect(row.detail.decodedSeedU16).toBe(fixture.literals.tickSpacing);
  });

  it("derives the protocol accounts from the pinned program's PDAs", () => {
    const row = rowOf("protocol-derived-accounts");
    expect(row.pass).toBe(true);
    expect(row.detail.positionPdaMatches).toBe(true);
    expect(Number(row.detail.tickArraysChecked)).toBe(fixture.addresses.tickArrays.length);
    expect(row.detail.tickArrayPdaMatches).toBe(true);
  });

  it("keeps the adapter quote surface instruction-free", () => {
    const row = rowOf("quote-surface-is-instruction-free");
    expect(row.pass).toBe(true);
    expect(row.detail.instructionFieldsFound).toBe("");
  });
});

describe("adaptive detection cross-check (§10.2 row 7)", () => {
  it("holds equality on the fixture and flags any inequality as adaptive", () => {
    const row = rowOf("adaptive-fee-crosscheck");
    expect(row.pass).toBe(true);
    expect(row.detail.equalOnFixture).toBe(true);
    expect(row.detail.fixedFeeScreenVerdict).toBe("pass");
    expect(row.detail.adaptiveOnMutation).toBe(true);
  });
});

describe("the harness compares, not echoes", () => {
  it("flags a drifted frozen authoring quote", async () => {
    const drifted = clone(fixture);
    drifted.expectedQuotes.collectFeesA = "999999";
    const driftedReport = await compareFixture(drifted);
    expect(rowOf("collect-fees-vs-fixture", driftedReport).pass).toBe(false);
    expect(driftedReport.allPass).toBe(false);
  });

  it("flags a position account that no longer derives from its mint", async () => {
    const drifted = clone(fixture);
    drifted.addresses.positionAccount = fixture.addresses.owner;
    const driftedReport = await compareFixture(drifted);
    expect(rowOf("protocol-derived-accounts", driftedReport).pass).toBe(false);
    expect(driftedReport.allPass).toBe(false);
  });

  it("flags literals that contradict the encoded SDK blobs", async () => {
    const drifted = clone(fixture);
    drifted.literals.sqrtPriceX64 = "18446744073709551617";
    const driftedReport = await compareFixture(drifted);
    expect(rowOf("sdk-idl-decode-vs-literals", driftedReport).pass).toBe(false);
    expect(driftedReport.allPass).toBe(false);
  });
});

/**
 * §10.2 row 4's "and inspection simulation logs" (Task 62 carry, T41
 * review): the receipt's canonical TOKEN_DELTA/FEE_LAMPORTS lines are a
 * third, independent witness beside the kernel/adapter quotes and the
 * directly-re-derived SDK utilities. The synthetic receipts here are
 * authored from the OTHER rows' details (close quote + fee quote), never
 * from the row under test, so a comparing row passes and an echoing row
 * cannot.
 */
describe("action quotes vs inspection logs (§10.2 row 4 extension)", () => {
  const closeDetail = rowOf("close-quote").detail;
  const feeDetail = rowOf("collect-fees-protocol-boundary").detail;
  const mintA = fixture.addresses.mintA;
  const mintB = fixture.addresses.mintB;
  const asString = (value: string | number | boolean | null): string => {
    expect(typeof value).toBe("string");
    return String(value);
  };
  const deltaA = (BigInt(asString(closeDetail.adapterQuoteA)) + BigInt(asString(feeDetail.sdkFeeOwedA))).toString();
  const deltaB = (BigInt(asString(closeDetail.adapterQuoteB)) + BigInt(asString(feeDetail.sdkFeeOwedB))).toString();

  function receiptOf(overrides: {
    action?: "REBALANCE" | "REDUCE" | "EXIT";
    logs?: string[];
    tokenDeltas?: { mint: string; deltaRaw: string }[];
    feeLamports?: string;
  }): Parameters<typeof compareFixture>[2] {
    const logs = overrides.logs ?? [
      "Program whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc invoke [1]",
      "Program log: Instruction: DecreaseLiquidity",
      "Program log: Instruction: CollectFees",
      `Program log: TOKEN_DELTA ${mintA} ${deltaA}`,
      `Program log: TOKEN_DELTA ${mintB} ${deltaB}`,
      "Program log: FEE_LAMPORTS 5000",
      "Program whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc success",
    ];
    const tokenDeltas =
      overrides.tokenDeltas ??
      (overrides.logs === undefined
        ? [
            { mint: mintA, deltaRaw: deltaA },
            { mint: mintB, deltaRaw: deltaB },
          ]
        : []);
    return {
      snapshotId: "sdk-comparison-log-check",
      action: overrides.action ?? "REBALANCE",
      slot: 100,
      logs,
      unitsConsumed: 149000,
      feeLamports: overrides.feeLamports ?? "5000",
      tokenDeltas,
      inspectReceiptHash: "0".repeat(64),
    };
  }

  it("agrees with a receipt whose logs carry the quoted action deltas and fee", async () => {
    const report = await compareFixture(fixture, undefined, receiptOf({}));
    const row = rowOf("action-quotes-vs-inspection-logs", report);
    expect(row.pass, `row failed: ${JSON.stringify(row.detail)}`).toBe(true);
    expect(report.allPass).toBe(true);
    expect(Number(row.detail.parsedDeltaLineCount)).toBe(2);
    expect(row.detail.feeLineLamports).toBe("5000");
    expect(row.detail.receiptFeeLamports).toBe("5000");
  });

  it("fails a receipt whose delta line disagrees beyond one raw base unit", async () => {
    const driftedLogs = [
      `Program log: TOKEN_DELTA ${mintA} ${BigInt(deltaA) + BigInt(2)}`,
      `Program log: TOKEN_DELTA ${mintB} ${deltaB}`,
      "Program log: FEE_LAMPORTS 5000",
    ];
    const report = await compareFixture(
      fixture,
      undefined,
      receiptOf({
        logs: driftedLogs,
        tokenDeltas: [
          { mint: mintA, deltaRaw: (BigInt(deltaA) + BigInt(2)).toString() },
          { mint: mintB, deltaRaw: deltaB },
        ],
      }),
    );
    expect(rowOf("action-quotes-vs-inspection-logs", report).pass).toBe(false);
    expect(report.allPass).toBe(false);
  });

  it("treats absent delta lines as consistent absence and still checks the fee line", async () => {
    const report = await compareFixture(
      fixture,
      undefined,
      receiptOf({ logs: ["Program log: FEE_LAMPORTS 5000"], tokenDeltas: [] }),
    );
    const row = rowOf("action-quotes-vs-inspection-logs", report);
    expect(row.pass, `row failed: ${JSON.stringify(row.detail)}`).toBe(true);
    expect(Number(row.detail.parsedDeltaLineCount)).toBe(0);
    expect(row.detail.consistentAbsence).toBe(true);
  });

  it("rejects a fee line that contradicts the receipt's booked fee", async () => {
    const report = await compareFixture(
      fixture,
      undefined,
      receiptOf({ logs: ["Program log: FEE_LAMPORTS 5000"], tokenDeltas: [], feeLamports: "7000" }),
    );
    expect(rowOf("action-quotes-vs-inspection-logs", report).pass).toBe(false);
  });

  // T62 review ruling (option B, T38 log-grammar of record): plain program
  // logs carry no amounts, so a receipt whose logs omit the FEE_LAMPORTS
  // line is honest absence — the receipt pipeline booked the fee from
  // getFeeForMessage and refuses a fabricated zero outright. The witness
  // pins that absence, never a failure.
  it("passes a receipt whose logs carry no fee line and records the absence", async () => {
    const report = await compareFixture(
      fixture,
      undefined,
      receiptOf({ logs: ["Program whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc success"], tokenDeltas: [] }),
    );
    const row = rowOf("action-quotes-vs-inspection-logs", report);
    expect(row.pass, `row failed: ${JSON.stringify(row.detail)}`).toBe(true);
    expect(row.detail.feeLineLamports).toBeNull();
    expect(row.detail.receiptFeeLamports).toBe("5000");
    expect(row.detail.consistentAbsence).toBe(true);
    expect(report.allPass).toBe(true);
  });

  it("compares a REDUCE receipt at the policy fraction, not the full position", async () => {
    const fraction = policyReduceFraction(fixtureSnapshot(fixture));
    expect([0.25, 0.5, 0.75]).toContain(fraction);
    const suffix = `r${String(Math.round(fraction * 100)).padStart(2, "0")}`;
    const decrease = rowOf("decrease-fractions").detail;
    const reduceA = (BigInt(asString(decrease[`withdrawnA_${suffix}`])) + BigInt(asString(feeDetail.sdkFeeOwedA))).toString();
    const reduceB = (BigInt(asString(decrease[`withdrawnB_${suffix}`])) + BigInt(asString(feeDetail.sdkFeeOwedB))).toString();
    const logs = [
      `Program log: TOKEN_DELTA ${mintA} ${reduceA}`,
      `Program log: TOKEN_DELTA ${mintB} ${reduceB}`,
      "Program log: FEE_LAMPORTS 5000",
    ];
    const matching = await compareFixture(
      fixture,
      undefined,
      receiptOf({
        action: "REDUCE",
        logs,
        tokenDeltas: [
          { mint: mintA, deltaRaw: reduceA },
          { mint: mintB, deltaRaw: reduceB },
        ],
      }),
    );
    const row = rowOf("action-quotes-vs-inspection-logs", matching);
    expect(row.pass, `row failed: ${JSON.stringify(row.detail)}`).toBe(true);
    expect(Number(row.detail.receiptFraction)).toBe(fraction);

    // The same receipt authored with full-position deltas contradicts the
    // fraction rule — the row must not silently compare at r = 1.
    const fullLogs = [
      `Program log: TOKEN_DELTA ${mintA} ${deltaA}`,
      `Program log: TOKEN_DELTA ${mintB} ${deltaB}`,
      "Program log: FEE_LAMPORTS 5000",
    ];
    const drifted = await compareFixture(
      fixture,
      undefined,
      receiptOf({
        action: "REDUCE",
        logs: fullLogs,
        tokenDeltas: [
          { mint: mintA, deltaRaw: deltaA },
          { mint: mintB, deltaRaw: deltaB },
        ],
      }),
    );
    expect(rowOf("action-quotes-vs-inspection-logs", drifted).pass).toBe(false);
  });

  it("fails a receipt whose tokenDeltas field carries a line its logs do not", async () => {
    const report = await compareFixture(
      fixture,
      undefined,
      receiptOf({
        logs: ["Program log: FEE_LAMPORTS 5000"],
        tokenDeltas: [{ mint: mintA, deltaRaw: deltaA }],
      }),
    );
    expect(rowOf("action-quotes-vs-inspection-logs", report).pass).toBe(false);
  });
});
