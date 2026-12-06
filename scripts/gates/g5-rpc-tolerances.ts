// Gate G5 (Task 33, SPEC-BE §9.5): RPC tolerances on the fixed candidate
// pool — every provider tolerance the snapshot pipeline leans on behaves as
// specified, measured live and fail-closed on any exceeded bound (the G3
// settle-margin discipline: bounds are enforced as specified, measured
// values recorded, never adjusted to fit):
// - snapshot consistency: two finalized `getMultipleAccounts` passes over
//   the pool and position-mint accounts of record — bytes may change only
//   when the context slot advances, and the slot never moves backward
//   (§5's position byte-equality re-reads depend on this property);
// - the two-slot lag bound: `getSlot(finalized) − accountContextSlot ≤
//   slotLagMax`, re-derived per pass (§5, config/policy.json);
// - `getFeeForMessage` returns a usable estimate for the engine's message
//   class: an unsigned System 0-lamport self-transfer priced at the
//   position NFT holder of record — DR-1's presumed fee payer (no signing
//   function, no key material anywhere; the wire carries zero signatures);
// - `getRecentPrioritizationFees` returns samples (zero entries fail);
// - `simulateTransaction` honors the specified flags: the client sends
//   `sigVerify=false, replaceRecentBlockhash=true, commitment=finalized,
//   encoding=base64`, and the probes prove both flags behaviorally — an
//   unsigned message simulating clean proves `sigVerify=false` is honored
//   (a verified run would reject it), and a probe carrying the well-formed
//   32-byte zero blockhash (never recent) simulating clean proves the node
//   replaced the lifetime (`replaceRecentBlockhash=true`).
//
// The candidate of record comes from the committed G1 evidence — never
// re-ranked here, never hard-coded. Read-only throughout: no signing, no
// broadcast; simulation and fee pricing never leave the node.
//
// Importing this module is side-effect free (tests import its helpers);
// the gate body runs only when the script is executed directly.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getBase58Decoder } from "@solana/kit";

import { loadPolicy } from "../../src/econ/policy";
import {
  RpcClient,
  type FeeEstimate,
  type PrioritizationFee,
  type SimulationResult,
} from "../../src/providers/rpc";
import type { GateEvidence } from "../../src/schema/gate";
import { candidateOfRecord } from "./g3-orientation";
import {
  UNUSABLE_BLOCKHASH,
  buildFeeProbeMessage,
  feeEstimateRow,
  priorityFeeSamplesRow,
  priorityFeeSummary,
  simulateResultRow,
  slotLagRow,
  snapshotConsistencyRow,
  type GateRow,
  type SnapshotConsistencyRow,
} from "./lib-g5";
import { runGate } from "./lib";

/** SPL Token program — the position NFT mint's owner in the common case. */
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
/** Token-2022 — same base account layout (mint[32] owner[32] amount u64). */
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNjLzt6CfTDu9tPqXLNBRdsS9su9tM4hRSo3";

/**
 * Read-only holder of the position NFT (the §9.3 identity read): the
 * mint's token program, then the standard `getTokenLargestAccounts` read —
 * an NFT's supply is one, so its single amount ≥ 1 entry is the holder
 * token account, and the account bytes decode to the owning wallet (SPL
 * token account layout: mint[32] owner[32] amount u64 LE; extensions
 * append under Token-2022). Identity read, not an economics read:
 * freshness screens belong to the import's same-slot phases, which re-read
 * everything with slot assertions.
 */
async function resolveNftHolder(rpc: RpcClient, positionMint: string): Promise<string> {
  const read = await rpc.getMultipleAccountsSameSlot([positionMint]);
  const mintAccount = read.accounts[0];
  if (mintAccount === null) {
    throw new Error(`position mint ${positionMint} has no account on chain`);
  }
  const tokenProgram = mintAccount.owner;
  if (tokenProgram !== TOKEN_PROGRAM_ID && tokenProgram !== TOKEN_2022_PROGRAM_ID) {
    throw new Error(`position mint owned by unsupported token program ${tokenProgram}`);
  }
  const held = (await rpc.getTokenLargestAccounts(positionMint)).filter(
    (entry) => entry.amount > BigInt(0),
  );
  if (held.length === 0) {
    throw new Error(`no token account holds the position NFT ${positionMint}`);
  }
  if (held.length > 1) {
    throw new Error(
      `${held.length} token accounts hold the position NFT ${positionMint} — ambiguous holder`,
    );
  }
  const holder = held[0]!;
  const accountRead = await rpc.getMultipleAccountsSameSlot([holder.address]);
  const holderAccount = accountRead.accounts[0];
  if (holderAccount === null) {
    throw new Error(`holder token account ${holder.address} has no account on chain`);
  }
  if (holderAccount.data.length < 64) {
    throw new Error(`holder token account ${holder.address} data too short for a token account`);
  }
  return getBase58Decoder().decode(holderAccount.data.slice(32, 64));
}

const meta: Omit<GateEvidence, "verdict" | "measured" | "runAtUtc"> = {
  gate: "g5-rpc-tolerances",
  passCriterion:
    "On the fixed candidate pool (SPEC-BE §9.5): RPC tolerances behave as specified — " +
    "getMultipleAccounts snapshot consistency (two finalized passes: bytes change only when " +
    "the context slot advances, the slot never moves backward), the two-slot lag bound " +
    "(getSlot(finalized) − accountContextSlot ≤ slotLagMax, re-derived per pass), " +
    "getFeeForMessage returns a usable estimate for the engine's message class, " +
    "getRecentPrioritizationFees returns samples, and simulateTransaction honors the " +
    "specified flags (sigVerify=false, replaceRecentBlockhash=true) — fail-closed on any " +
    "exceeded bound",
  failAction:
    "Re-target before Day 7 — an RPC tolerance failure is surfaced to RECTOR with the " +
    "measured bound; never worked around",
  inputs: [
    "evidence/day-1/g1-candidate-<date>.json (candidate of record; never re-ranked here)",
    "SOLANA_RPC_URL + SOLANA_RPC_ALLOWLIST (names only, values never printed)",
    "getSlot finalized + getMultipleAccountsSameSlot finalized, two passes over the pool and position-mint accounts (snapshot consistency)",
    "config/policy.json slotLagMax (two-slot lag bound, re-derived per pass)",
    "getLatestBlockhash finalized (probe lifetime; never fabricated)",
    "getFeeForMessage — unsigned System 0-lamport self-transfer message, position NFT holder as presumed fee payer (DR-1)",
    "getRecentPrioritizationFees",
    "simulateTransaction sigVerify=false replaceRecentBlockhash=true commitment=finalized encoding=base64 (unsigned probes: real blockhash + 32-byte zero blockhash)",
    "getTokenLargestAccounts + holder token account owner decode (position NFT holder, read-only)",
  ],
};

/** The measured §9.5 observations the evidence detail carries. */
interface G5Facts {
  finalizedSlot: number;
  pass1Slot: number;
  pass2Slot: number;
  consistency: SnapshotConsistencyRow;
  lagRows: GateRow[];
  holderWallet: string;
  lifetime: { blockhash: string; lastValidBlockHeight: string } | null;
  fee: FeeEstimate | null;
  samples: PrioritizationFee[] | null;
  primarySim: SimulationResult | null;
  staleSim: SimulationResult | null;
  rows: GateRow[];
}

async function verifyRpcTolerances(): Promise<GateEvidence> {
  const rpc = RpcClient.fromEnv();
  const runAtUtc = new Date().toISOString();
  const policy = loadPolicy();
  const candidate = candidateOfRecord();

  // Snapshot consistency + the two-slot lag bound: two finalized passes
  // over the pool and position-mint accounts of record. A SnapshotUnstable
  // exhaustion or a StaleRpc throw surfaces through runGate as fail
  // evidence — never worked around.
  const finalizedSlot = await rpc.getSlotFinalized();
  const addresses = [candidate.poolAddress, candidate.positionMint];
  const pass1 = await rpc.getMultipleAccountsSameSlot(addresses);
  if (pass1.accounts[0] === null) {
    throw new Error(`candidate pool ${candidate.poolAddress} has no account on chain`);
  }
  if (pass1.accounts[1] === null) {
    throw new Error(`position mint ${candidate.positionMint} has no account on chain`);
  }
  const pass2 = await rpc.getMultipleAccountsSameSlot(addresses);
  const consistency = snapshotConsistencyRow(pass1, pass2, addresses);
  const lagRows = [
    slotLagRow(finalizedSlot, pass1.slot, policy.slotLagMax),
    slotLagRow(finalizedSlot, pass2.slot, policy.slotLagMax),
  ];
  const rows: GateRow[] = [consistency, ...lagRows];

  // The fee/simulate/priority legs. The probe lifetime is a real
  // getLatestBlockhash — never fabricated; without one the legs fail as a
  // row, never with an invented lifetime.
  const facts: G5Facts = {
    finalizedSlot,
    pass1Slot: pass1.slot,
    pass2Slot: pass2.slot,
    consistency,
    lagRows,
    holderWallet: "",
    lifetime: null,
    fee: null,
    samples: null,
    primarySim: null,
    staleSim: null,
    rows,
  };

  const holderWallet = await resolveNftHolder(rpc, candidate.positionMint);
  facts.holderWallet = holderWallet;
  const lifetime = await rpc.getLatestBlockhash();
  if (lifetime === null) {
    const unavailable: GateRow = {
      check: "fee_for_message",
      pass: false,
      reasons: ["blockhash_lifetime_unavailable"],
    };
    rows.push(
      unavailable,
      { ...unavailable, check: "simulate_flags" },
      { ...unavailable, check: "simulate_replace_recent_blockhash" },
      { check: "priority_fee_samples", pass: false, reasons: ["probe_skipped"] },
    );
  } else {
    facts.lifetime = {
      blockhash: lifetime.blockhash,
      lastValidBlockHeight: lifetime.lastValidBlockHeight.toString(),
    };
    // getFeeForMessage on the MESSAGE wire; simulation on the TRANSACTION
    // wire — the two serializations §9.5 prices and replays.
    const probe = buildFeeProbeMessage(holderWallet, lifetime);
    const fee = await rpc.getFeeForMessage(probe.messageBase64);
    facts.fee = fee;
    rows.push(feeEstimateRow(fee));

    const primarySim = await rpc.simulateTransaction(probe.transactionBase64);
    facts.primarySim = primarySim;
    rows.push(simulateResultRow(primarySim, "simulate_flags"));

    // The stale-blockhash probe: same message, lifetime = the 32-byte zero
    // blockhash (well-formed, never recent). A clean simulation proves the
    // node replaced the blockhash — replaceRecentBlockhash=true honored.
    const staleProbe = buildFeeProbeMessage(holderWallet, {
      blockhash: UNUSABLE_BLOCKHASH,
      lastValidBlockHeight: lifetime.lastValidBlockHeight,
    });
    const staleSim = await rpc.simulateTransaction(staleProbe.transactionBase64);
    facts.staleSim = staleSim;
    rows.push(simulateResultRow(staleSim, "simulate_replace_recent_blockhash"));

    const samples = await rpc.getRecentPrioritizationFees();
    facts.samples = samples;
    rows.push(priorityFeeSamplesRow(samples));
  }

  const failing = rows.filter((row) => !row.pass);
  const pass = failing.length === 0;
  const detail = {
    candidateOfRecordFile: candidate.evidenceFile,
    candidatePool: candidate.poolAddress,
    candidatePositionMint: candidate.positionMint,
    finalizedSlot: facts.finalizedSlot,
    snapshot: {
      addresses,
      pass1Slot: facts.pass1Slot,
      pass2Slot: facts.pass2Slot,
      accounts: facts.consistency.comparisons,
    },
    slotLag: {
      max: policy.slotLagMax,
      pass1Lag: facts.finalizedSlot - facts.pass1Slot,
      pass2Lag: facts.finalizedSlot - facts.pass2Slot,
    },
    feeProbe: {
      payer: facts.holderWallet,
      payerRole: "position NFT holder — DR-1 presumed fee payer, unsigned probe",
      instruction: "System 0-lamport self-transfer (constant bytes)",
      lifetime: facts.lifetime,
      lamports: facts.fee === null ? null : facts.fee.lamports.toString(),
      slotContext: facts.fee === null ? null : facts.fee.slotContext,
    },
    priorityFees:
      facts.samples === null ? null : priorityFeeSummary(facts.samples),
    simulate: {
      flags: "sigVerify=false replaceRecentBlockhash=true commitment=finalized encoding=base64",
      primary:
        facts.primarySim === null
          ? null
          : {
              err: facts.primarySim.err === null ? "null" : JSON.stringify(facts.primarySim.err),
              unitsConsumed: facts.primarySim.unitsConsumed,
              logCount: facts.primarySim.logs.length,
            },
      staleBlockhashProbe:
        facts.staleSim === null
          ? null
          : {
              blockhash: UNUSABLE_BLOCKHASH,
              err: facts.staleSim.err === null ? "null" : JSON.stringify(facts.staleSim.err),
              unitsConsumed: facts.staleSim.unitsConsumed,
              logCount: facts.staleSim.logs.length,
            },
    },
    reasons: failing.flatMap((row) => row.reasons),
  };
  const measured = pass
    ? `rpc tolerances pass on pool ${candidate.poolAddress}: two-pass getMultipleAccountsSameSlot ` +
      `consistent (slots ${facts.pass1Slot}..${facts.pass2Slot}, pool ` +
      `${facts.consistency.comparisons[0]?.byteLenPass1}B + mint ` +
      `${facts.consistency.comparisons[1]?.byteLenPass1}B identical at equal slots); ` +
      `finalized-context lag ${facts.finalizedSlot - facts.pass1Slot}/${facts.finalizedSlot - facts.pass2Slot} ` +
      `within slotLagMax ${policy.slotLagMax}; getFeeForMessage returned ` +
      `${facts.fee?.lamports.toString()} lamports at slot ${facts.fee?.slotContext}; ` +
      `getRecentPrioritizationFees returned ${facts.samples?.length} sample(s) ` +
      `(min ${priorityFeeSummary(facts.samples ?? [])?.minMicroLamportsPerCu}, max ` +
      `${priorityFeeSummary(facts.samples ?? [])?.maxMicroLamportsPerCu} micro-lamports/CU); ` +
      `simulateTransaction (sigVerify=false, replaceRecentBlockhash=true) accepted the unsigned probe ` +
      `(${facts.primarySim?.unitsConsumed} CU) and the stale-blockhash probe ` +
      `(err null — lifetime replacement honored); detail: ${JSON.stringify(detail)}`
    : `rpc tolerances failed on pool ${candidate.poolAddress}: ${failing.flatMap((row) => row.reasons).join(", ")}; ` +
      `detail: ${JSON.stringify(detail)}`;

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
  const verdict = await runGate(meta, verifyRpcTolerances);
  console.log(`g5-rpc-tolerances: ${verdict}`);
  if (verdict === "fail") {
    process.exitCode = 1;
  }
}
