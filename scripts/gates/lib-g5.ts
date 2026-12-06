// Gate G5 (Task 33, SPEC-BE §9.5) — pure check helpers, no RPC and no env.
// Each helper turns one measured provider observation into a gate row
// (snake_case tags, the gate-tag family), so the gate script re-derives the
// §9.5 verdict from measured values and never echoes a client-side flag:
// - snapshotConsistencyRow: two-pass `getMultipleAccounts` byte stability —
//   bytes may change only when the context slot advances (finalized reads
//   at one slot are one snapshot; §5 position byte-equality depends on it);
// - slotLagRow: `getSlot(finalized) − accountContextSlot ≤ slotLagMax` (§5,
//   the two-slot lag bound, mirroring RpcClient.assertSlotFresh exactly);
// - feeEstimateRow: `getFeeForMessage` returned an estimate (the client
//   never fabricates one — null means the provider did not answer);
// - priorityFeeSamplesRow: `getRecentPrioritizationFees` returned samples;
// - simulateResultRow: `simulateTransaction` answered with `err === null`.
//   The probes are unsigned messages, so a clean simulation is live proof
//   the provider honors `sigVerify=false` (a verified run would reject an
//   unsigned wire), and the stale-blockhash probe (the well-formed 32-byte
//   zero blockhash, never recent) proves `replaceRecentBlockhash=true` is
//   honored (an unreplaced lifetime fails with BlockhashNotFound).
//
// The fee probe message is a System 0-lamport self-transfer for the
// position NFT holder of record — DR-1's presumed fee payer, so the
// measured fee is the fee the engine's message class would carry. It is
// built from constant bytes, never from untrusted input, and is never
// signed: there is no signing function here and no key material anywhere.
import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  assertIsBlockhash,
  compileTransaction,
  createTransactionMessage,
  getBase58Decoder,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import type {
  FeeEstimate,
  MultipleAccountsSameSlot,
  PrioritizationFee,
  SimulationResult,
} from "../../src/providers/rpc";

/** One §9.5 check outcome. Empty `reasons` = passed. */
export interface GateRow {
  /** The §9.5 check tag (snake_case — the gate-tag family). */
  check: string;
  pass: boolean;
  /** snake_case failure tags naming what failed; empty when passed. */
  reasons: string[];
}

/** Two-pass comparison of one read address, for the evidence detail. */
export interface AccountPassComparison {
  address: string;
  presentPass1: boolean;
  presentPass2: boolean;
  byteLenPass1: number;
  byteLenPass2: number;
  bytesIdentical: boolean;
}

export interface SnapshotConsistencyRow extends GateRow {
  comparisons: AccountPassComparison[];
}

/** The base58 of 32 zero bytes — a well-formed blockhash that is never recent. */
export const UNUSABLE_BLOCKHASH = getBase58Decoder().decode(new Uint8Array(32));

/** The System program — the fee probe's 0-lamport self-transfer instruction. */
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

function bytesIdentical(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Two-pass snapshot consistency (§9.5): bytes may change only when the
 * context slot advances — at an equal slot the reads are one snapshot and
 * every byte must match, and the context slot never moves backward. An
 * account absent in either pass is its own defect tag.
 */
export function snapshotConsistencyRow(
  pass1: MultipleAccountsSameSlot,
  pass2: MultipleAccountsSameSlot,
  addresses: string[],
): SnapshotConsistencyRow {
  const comparisons: AccountPassComparison[] = addresses.map((addressKey, i) => {
    const a = pass1.accounts[i] ?? null;
    const b = pass2.accounts[i] ?? null;
    return {
      address: addressKey,
      presentPass1: a !== null,
      presentPass2: b !== null,
      byteLenPass1: a?.data.length ?? 0,
      byteLenPass2: b?.data.length ?? 0,
      bytesIdentical: bytesIdentical(a?.data ?? null, b?.data ?? null),
    };
  });
  const reasons: string[] = [];
  if (pass2.slot < pass1.slot) reasons.push("nonmonotonic_slots");
  if (comparisons.some((c) => !c.presentPass1 || !c.presentPass2)) reasons.push("account_absent");
  if (
    pass1.slot === pass2.slot &&
    comparisons.some((c) => c.presentPass1 && c.presentPass2 && !c.bytesIdentical)
  ) {
    reasons.push("bytes_changed_at_equal_slot");
  }
  return { check: "snapshot_consistency", pass: reasons.length === 0, reasons, comparisons };
}

/**
 * The two-slot lag bound (§5): `getSlot(finalized) − accountContextSlot ≤
 * slotLagMax`. Mirrors RpcClient.assertSlotFresh; a context ahead of the
 * finalized read (negative lag) is trivially fresh.
 */
export function slotLagRow(finalizedSlot: number, contextSlot: number, slotLagMax: number): GateRow {
  const lag = finalizedSlot - contextSlot;
  return lag <= slotLagMax
    ? { check: "slot_lag", pass: true, reasons: [] }
    : { check: "slot_lag", pass: false, reasons: [`slot_lag_${lag}_exceeds_${slotLagMax}`] };
}

/**
 * `getFeeForMessage` returned a usable estimate. The client returns null
 * for a missing/unusable estimate and never fabricates one — a null row is
 * the provider failing the check.
 */
export function feeEstimateRow(fee: FeeEstimate | null): GateRow {
  return fee !== null
    ? { check: "fee_for_message", pass: true, reasons: [] }
    : { check: "fee_for_message", pass: false, reasons: ["fee_estimate_null"] };
}

/** `getRecentPrioritizationFees` returned at least one sample. */
export function priorityFeeSamplesRow(samples: PrioritizationFee[]): GateRow {
  return samples.length > 0
    ? { check: "priority_fee_samples", pass: true, reasons: [] }
    : { check: "priority_fee_samples", pass: false, reasons: ["no_priority_fee_samples"] };
}

/**
 * The sample summary for the evidence detail — all-strings values (JSON
 * cannot carry the full u64 range these fees are specified over); null
 * when empty.
 */
export function priorityFeeSummary(
  samples: PrioritizationFee[],
): { count: number; minMicroLamportsPerCu: string; maxMicroLamportsPerCu: string } | null {
  if (samples.length === 0) return null;
  let min = samples[0].microLamportsPerCu;
  let max = min;
  for (const sample of samples) {
    if (sample.microLamportsPerCu < min) min = sample.microLamportsPerCu;
    if (sample.microLamportsPerCu > max) max = sample.microLamportsPerCu;
  }
  return {
    count: samples.length,
    minMicroLamportsPerCu: String(min),
    maxMicroLamportsPerCu: String(max),
  };
}

/**
 * `simulateTransaction` answered with `err === null` under the given check
 * tag — the probe decides which flag the row proves (see the module note).
 */
export function simulateResultRow(result: SimulationResult, check: string): GateRow {
  return result.err === null
    ? { check, pass: true, reasons: [] }
    : { check, pass: false, reasons: ["simulation_err"] };
}

/** One built probe: the two wire serializations the §9.5 fee/simulate checks consume. */
export interface FeeProbeMessage {
  /** The payer recorded in evidence (DR-1's presumed fee payer). */
  feePayer: string;
  /** The lifetime embedded in the message, lastValidBlockHeight as a string. */
  lifetime: { blockhash: string; lastValidBlockHeight: string };
  /** base64 MESSAGE wire — `getFeeForMessage`'s input. */
  messageBase64: string;
  /** base64 unsigned TRANSACTION wire — `simulateTransaction`'s input. */
  transactionBase64: string;
}

/**
 * Builds the unsigned fee-probe message: a System 0-lamport transfer from
 * the payer to itself (constant discriminator 2 + u64 0 — no untrusted
 * bytes), fee payer = the holder of record, blockhash lifetime as given.
 * No signatures are attached and no key material exists anywhere — the
 * wire carries 64 zero bytes per signer slot.
 */
export function buildFeeProbeMessage(
  feePayer: string,
  lifetime: { blockhash: string; lastValidBlockHeight: bigint | string },
): FeeProbeMessage {
  const payer = address(feePayer);
  // Runtime-validated and branded: a malformed lifetime must fail here,
  // never as a provider-side parse error. A const so the brand reaches the
  // lifetime-setter closure below.
  const blockhash = lifetime.blockhash;
  assertIsBlockhash(blockhash);
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true); // SystemInstruction::Transfer
  view.setBigUint64(4, BigInt(0), true); // 0 lamports, payer to itself
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(payer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash, lastValidBlockHeight: BigInt(lifetime.lastValidBlockHeight) },
        m,
      ),
    (m) =>
      appendTransactionMessageInstruction(
        {
          programAddress: address(SYSTEM_PROGRAM),
          accounts: [
            { address: payer, role: AccountRole.WRITABLE_SIGNER },
            { address: payer, role: AccountRole.WRITABLE },
          ],
          data,
        },
        m,
      ),
  );
  const transaction = compileTransaction(message);
  return {
    feePayer,
    lifetime: { blockhash: lifetime.blockhash, lastValidBlockHeight: String(lifetime.lastValidBlockHeight) },
    // getBase64Decoder: bytes → base64 string (kit's codec naming is input-oriented).
    messageBase64: getBase64Decoder().decode(transaction.messageBytes),
    transactionBase64: getBase64EncodedWireTransaction(transaction),
  };
}
