import { describe, expect, it } from "vitest";
import {
  UNUSABLE_BLOCKHASH,
  buildFeeProbeMessage,
  feeEstimateRow,
  priorityFeeSamplesRow,
  priorityFeeSummary,
  simulateResultRow,
  slotLagRow,
  snapshotConsistencyRow,
} from "../../scripts/gates/lib-g5";
import type {
  AccountData,
  FeeEstimate,
  MultipleAccountsSameSlot,
  PrioritizationFee,
  SimulationResult,
} from "../../src/providers/rpc";

// The candidate universe of record (committed G1/G4 evidence): the pool and
// the wallet class that holds the position NFT (DR-1's presumed fee payer).
const POOL = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const POSITION_MINT = "4qM6KLrip8VDgg3qMuM87Gk7gkKsG3AGiD2nXPJvnMr6";
const HOLDER = "HdHZe1MvhGSDQ32BBc6AimGpCtGjhb7295akaPVckQ3s";

function accountOf(byteLen: number, fill: number): AccountData {
  return {
    data: new Uint8Array(byteLen).fill(fill),
    owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  };
}

function snapshotOf(slot: number, accounts: (AccountData | null)[]): MultipleAccountsSameSlot {
  return { slot, accounts };
}

describe("snapshotConsistencyRow", () => {
  it("passes two passes at the same slot with identical bytes", () => {
    const pass1 = snapshotOf(478136363, [accountOf(653, 7), accountOf(82, 3)]);
    const pass2 = snapshotOf(478136363, [accountOf(653, 7), accountOf(82, 3)]);
    const row = snapshotConsistencyRow(pass1, pass2, [POOL, POSITION_MINT]);
    expect(row.check).toBe("snapshot_consistency");
    expect(row.pass).toBe(true);
    expect(row.reasons).toEqual([]);
    expect(row.comparisons).toEqual([
      { address: POOL, presentPass1: true, presentPass2: true, byteLenPass1: 653, byteLenPass2: 653, bytesIdentical: true },
      { address: POSITION_MINT, presentPass1: true, presentPass2: true, byteLenPass1: 82, byteLenPass2: 82, bytesIdentical: true },
    ]);
  });

  it("fails when bytes change at an equal slot", () => {
    const pass1 = snapshotOf(478136363, [accountOf(653, 7), accountOf(82, 3)]);
    const pass2 = snapshotOf(478136363, [accountOf(653, 8), accountOf(82, 3)]);
    const row = snapshotConsistencyRow(pass1, pass2, [POOL, POSITION_MINT]);
    expect(row.pass).toBe(false);
    expect(row.reasons).toEqual(["bytes_changed_at_equal_slot"]);
    expect(row.comparisons[0]).toMatchObject({ bytesIdentical: false, byteLenPass1: 653, byteLenPass2: 653 });
  });

  it("fails when bytes shrink between passes at an equal slot", () => {
    const pass1 = snapshotOf(478136363, [accountOf(653, 7)]);
    const pass2 = snapshotOf(478136363, [accountOf(216, 7)]);
    const row = snapshotConsistencyRow(pass1, pass2, [POOL]);
    expect(row.pass).toBe(false);
    expect(row.reasons).toEqual(["bytes_changed_at_equal_slot"]);
  });

  it("fails when the context slot moves backward", () => {
    const pass1 = snapshotOf(478136364, [accountOf(653, 7)]);
    const pass2 = snapshotOf(478136363, [accountOf(653, 7)]);
    const row = snapshotConsistencyRow(pass1, pass2, [POOL]);
    expect(row.pass).toBe(false);
    expect(row.reasons).toEqual(["nonmonotonic_slots"]);
  });

  it("allows changed bytes once the slot has advanced", () => {
    const pass1 = snapshotOf(478136363, [accountOf(653, 7)]);
    const pass2 = snapshotOf(478136364, [accountOf(653, 8)]);
    const row = snapshotConsistencyRow(pass1, pass2, [POOL]);
    expect(row.pass).toBe(true);
    expect(row.reasons).toEqual([]);
    expect(row.comparisons[0].bytesIdentical).toBe(false);
  });

  it("fails when an account is absent in either pass", () => {
    const pass1 = snapshotOf(478136363, [accountOf(653, 7), accountOf(82, 3)]);
    const pass2 = snapshotOf(478136363, [accountOf(653, 7), null]);
    const row = snapshotConsistencyRow(pass1, pass2, [POOL, POSITION_MINT]);
    expect(row.pass).toBe(false);
    expect(row.reasons).toEqual(["account_absent"]);
    expect(row.comparisons[1]).toMatchObject({ presentPass2: false, byteLenPass2: 0, bytesIdentical: false });
  });

  it("names a backward slot and an absent account together", () => {
    const pass1 = snapshotOf(478136364, [accountOf(653, 7)]);
    const pass2 = snapshotOf(478136363, [null]);
    const row = snapshotConsistencyRow(pass1, pass2, [POOL]);
    expect(row.reasons).toEqual(["nonmonotonic_slots", "account_absent"]);
  });
});

describe("slotLagRow", () => {
  it("passes at the two-slot bound", () => {
    const row = slotLagRow(478136365, 478136363, 2);
    expect(row.check).toBe("slot_lag");
    expect(row.pass).toBe(true);
    expect(row.reasons).toEqual([]);
  });

  it("fails beyond the bound, naming the measured lag", () => {
    const row = slotLagRow(478136365, 478136362, 2);
    expect(row.pass).toBe(false);
    expect(row.reasons).toEqual(["slot_lag_3_exceeds_2"]);
  });

  it("passes when the context is ahead of the finalized read", () => {
    const row = slotLagRow(478136363, 478136365, 2);
    expect(row.pass).toBe(true);
    expect(row.reasons).toEqual([]);
  });
});

describe("feeEstimateRow", () => {
  it("fails a null estimate", () => {
    const row = feeEstimateRow(null);
    expect(row).toEqual({ check: "fee_for_message", pass: false, reasons: ["fee_estimate_null"] });
  });

  it("passes a usable estimate", () => {
    const fee: FeeEstimate = { lamports: BigInt(5000), slotContext: 478136363 };
    const row = feeEstimateRow(fee);
    expect(row).toEqual({ check: "fee_for_message", pass: true, reasons: [] });
  });
});

describe("priorityFeeSamplesRow", () => {
  it("fails zero samples", () => {
    const row = priorityFeeSamplesRow([]);
    expect(row).toEqual({
      check: "priority_fee_samples",
      pass: false,
      reasons: ["no_priority_fee_samples"],
    });
  });

  it("passes non-empty samples", () => {
    const samples: PrioritizationFee[] = [{ microLamportsPerCu: 0 }, { microLamportsPerCu: 12345 }];
    expect(priorityFeeSamplesRow(samples)).toEqual({
      check: "priority_fee_samples",
      pass: true,
      reasons: [],
    });
  });

  it("summarizes count and min/max as strings; null for zero samples", () => {
    const samples: PrioritizationFee[] = [
      { microLamportsPerCu: 5000 },
      { microLamportsPerCu: 1000 },
      { microLamportsPerCu: 9999 },
    ];
    expect(priorityFeeSummary(samples)).toEqual({
      count: 3,
      minMicroLamportsPerCu: "1000",
      maxMicroLamportsPerCu: "9999",
    });
    expect(priorityFeeSummary([])).toBeNull();
  });
});

describe("simulateResultRow", () => {
  it("fails a failed simulation carrying an error object", () => {
    const result: SimulationResult = {
      logs: [],
      unitsConsumed: 0,
      err: { InstructionError: [0, { Custom: 1 }] },
    };
    const row = simulateResultRow(result, "simulate_flags");
    expect(row).toEqual({ check: "simulate_flags", pass: false, reasons: ["simulation_err"] });
  });

  it("fails a failed simulation carrying an error string", () => {
    const row = simulateResultRow({ logs: [], unitsConsumed: 0, err: "BlockhashNotFound" }, "simulate_flags");
    expect(row.pass).toBe(false);
    expect(row.reasons).toEqual(["simulation_err"]);
  });

  it("passes a clean simulation under the given check tag", () => {
    const result: SimulationResult = {
      logs: ["Program 11111111111111111111111111111111 invoke [1]", "Program 11111111111111111111111111111111 success"],
      unitsConsumed: 450,
      err: null,
    };
    expect(simulateResultRow(result, "simulate_flags")).toEqual({
      check: "simulate_flags",
      pass: true,
      reasons: [],
    });
    expect(simulateResultRow(result, "simulate_replace_recent_blockhash")).toEqual({
      check: "simulate_replace_recent_blockhash",
      pass: true,
      reasons: [],
    });
  });
});

describe("buildFeeProbeMessage", () => {
  const lifetime = { blockhash: "7gLPWvKVGo5tYZzK4vEpTH2tpH9pTdwLkNG6B6CfcVUc", lastValidBlockHeight: "321277165" };

  it("builds a deterministic unsigned probe naming its payer", () => {
    const probe = buildFeeProbeMessage(HOLDER, lifetime);
    const again = buildFeeProbeMessage(HOLDER, lifetime);
    expect(probe).toEqual(again);
    expect(probe.feePayer).toBe(HOLDER);
    expect(probe.lifetime).toEqual(lifetime);
    expect(probe.messageBase64.length).toBeGreaterThan(0);
    expect(probe.transactionBase64.length).toBeGreaterThan(0);
  });

  it("emits a message wire and an unsigned transaction wire", () => {
    const probe = buildFeeProbeMessage(HOLDER, lifetime);
    const messageBytes = Buffer.from(probe.messageBase64, "base64");
    const txnBytes = Buffer.from(probe.transactionBase64, "base64");
    // The message wire: version 0 (high bit set), no signature slots.
    expect(messageBytes[0]).toBe(0x80);
    // The transaction wire: one signature slot holding 64 zero bytes — unsigned.
    expect(txnBytes[0]).toBe(1);
    expect([...txnBytes.slice(1, 65)]).toEqual(Array<number>(64).fill(0));
    expect(txnBytes.length).toBe(65 + messageBytes.length);
    // The two wires are different serializations, not one reused.
    expect(probe.messageBase64).not.toBe(probe.transactionBase64);
  });

  it("changes with the fee payer", () => {
    const other = buildFeeProbeMessage(POOL, lifetime);
    expect(other.transactionBase64).not.toBe(buildFeeProbeMessage(HOLDER, lifetime).transactionBase64);
    expect(other.feePayer).toBe(POOL);
  });

  it("builds a stale-blockhash probe that differs from the live-lifetime one", () => {
    expect(UNUSABLE_BLOCKHASH).toBe("1".repeat(32));
    const stale = buildFeeProbeMessage(HOLDER, { blockhash: UNUSABLE_BLOCKHASH, lastValidBlockHeight: "321277165" });
    const live = buildFeeProbeMessage(HOLDER, lifetime);
    expect(stale.transactionBase64).not.toBe(live.transactionBase64);
    expect(stale.lifetime.blockhash).toBe(UNUSABLE_BLOCKHASH);
  });
});
