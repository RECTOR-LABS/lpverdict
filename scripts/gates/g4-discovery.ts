// Gate G4 (Task 32, SPEC-BE §9.4): the position-discovery capability on the
// fixed candidate pool. The §2.3 mechanism — a memcmp-filtered
// `getProgramAccounts` on the pinned Whirlpools program (Position
// discriminator at offset 0 AND whirlpool at offset 8 — the T30-fixed
// Position-scoped read contract, reused, never loosened) — must be
// provider-supported: it returns the pool's positions, they decode with the
// official Whirlpools Position layout (`@orca-so/whirlpools-client`
// `decodePosition`), and vault-owned positions are excludable by owner
// class: the owner-class listing of each pool vault's token accounts marks
// a position vault-owned exactly when its NFT's holder token account
// authorizes a pool vault (the import path's exclusion, verified live).
//
// The mechanism read answers in position MINTS (data slice 40..72); the
// decode leg therefore re-enters the same memcmp-filtered read through
// `getWhirlpoolPositionSummaries` (Task 22), which adds the position
// ACCOUNT addresses and the client-side §2.2 facts the official decode
// cross-checks against — full account bytes, candidate of record first,
// bounded sample.
//
// The candidate of record comes from the committed G1 evidence — never
// re-ranked here, never hard-coded — and must be discoverable by the
// mechanism, decode with the official layout, and resolve to a
// wallet-class NFT holder (read-only identity read through the §9.3
// getTokenLargestAccounts holder discovery; DR-1: the recorded owner is the
// presumed fee payer).
//
// §9.4 pass criterion: provider-supported filter or verified Orca discovery
// API. Fail action: `DISCOVERY_UNSUPPORTED` — re-target before Day 7; a
// discovery-provider change additionally requires RECTOR approval. The
// strict-gate rule holds: a gate failure is a typed decision surfaced to
// RECTOR, never worked around.
//
// Read-only throughout: no signing, no simulation, no broadcast.
//
// Importing this module is side-effect free (tests import its helpers);
// the gate body runs only when the script is executed directly.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { address, getBase58Decoder, lamports, type Address, type EncodedAccount } from "@solana/kit";
import {
  POSITION_DISCRIMINATOR,
  decodePosition,
  decodeWhirlpool,
  type Whirlpool,
} from "@orca-so/whirlpools-client";

import { rpcMaxConcurrency } from "../../src/pipeline/deps";
import { RpcClient, RpcRequestError, type WhirlpoolPositionSummary } from "../../src/providers/rpc";
import { PINNED_WHIRLPOOL_PROGRAM_ID } from "../../src/providers/program-id";
import type { GateEvidence } from "../../src/schema/gate";
import { candidateOfRecord, type CandidateOfRecord } from "./g3-orientation";
import { runGate } from "./lib";

/**
 * The mechanism of record proved by this gate. The provider alternative —
 * a dedicated discovery API — stays unexercised: the established provider
 * supports memcmp filters, and switching providers requires RECTOR
 * approval (Task 32 carry of record).
 */
const MECHANISM = "getProgramAccounts memcmp offset 8";

/** The Position discriminator as the memcmp filter's base58 string. */
const POSITION_MEMCMP_BASE58 = getBase58Decoder().decode(POSITION_DISCRIMINATOR);

/** Official-layout decodes sampled per run (candidate of record first). */
export const DECODE_SAMPLE_SIZE = 5;

/** SPL Token program — position NFT mints and vault-held accounts. */
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
/** Token-2022 — same base account layout (mint[32] owner[32] amount u64). */
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNjLzt6CfTDu9tPqXLNBRdsS9su9tM4hRSo3";

/** Provider rate-limit headroom: the pool-scale filtered read can trip a
 * 429; retry transient transport failures only (429/5xx, never 400/401/403). */
const RPC_TRANSIENT_RETRIES = 3;
const RPC_RETRY_DELAY_MS = 20_000;

/** Provider-family sleep for the transient-retry backoff. */
function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/**
 * True for transport states worth retrying: http 429 or a 5xx on the RPC
 * (the G1 recipe — a pool-scale filtered read is the same call class).
 */
function isTransientRpcError(error: unknown): boolean {
  return error instanceof RpcRequestError && /\bhttp (429|5\d\d)\b/.test(error.message);
}

/**
 * Decode-only carrier for the SDK account decoders — only `data` (and the
 * program address, for typing) is read; lamports and space are not fetched
 * by the RPC adapter and are never surfaced as chain facts.
 */
function asSdkAccount(
  accountAddress: Address,
  account: { data: Uint8Array; owner: string },
): EncodedAccount {
  return {
    address: accountAddress,
    data: account.data,
    executable: false,
    lamports: lamports(BigInt(0)),
    programAddress: address(account.owner),
    space: BigInt(account.data.length),
  };
}

/**
 * The official-layout decode sample: the candidate of record's summary
 * first, then provider-order summaries not already included. Provider
 * order is whatever the node returned, so the sample is deterministic
 * given one response. Refuses a candidate the mechanism did not discover
 * — the gate fails on that leg before any decode runs.
 */
export function pickDecodeSample(
  summaries: WhirlpoolPositionSummary[],
  candidateMint: string,
  sampleSize: number = DECODE_SAMPLE_SIZE,
): WhirlpoolPositionSummary[] {
  const candidateSummary = summaries.find((entry) => entry.positionMint === candidateMint);
  if (candidateSummary === undefined) {
    throw new Error(`candidate mint ${candidateMint} is not among the discovered positions`);
  }
  const sample = [candidateSummary];
  const sampledMints = new Set([candidateMint]);
  for (const summary of summaries) {
    if (sample.length >= sampleSize) break;
    if (!sampledMints.has(summary.positionMint)) {
      sample.push(summary);
      sampledMints.add(summary.positionMint);
    }
  }
  return sample;
}

/**
 * The Position fields the official decode confirms per account, as
 * `decodePosition`'s output shape assigns onto plain strings.
 */
export interface DecodedPosition {
  whirlpool: string;
  positionMint: string;
  liquidity: bigint;
  tickLowerIndex: number;
  tickUpperIndex: number;
}

/**
 * Official-layout verification for one sampled position account: the
 * decode must name the candidate pool's whirlpool, exactly the summary's
 * mint, and reproduce the client-side slice facts (liquidity, tick
 * bounds). Empty list = verified.
 */
export function decodeMismatches(
  decoded: DecodedPosition,
  expected: WhirlpoolPositionSummary,
  poolAddress: string,
): string[] {
  const mismatches: string[] = [];
  if (decoded.whirlpool !== poolAddress) mismatches.push("whirlpool");
  if (decoded.positionMint !== expected.positionMint) mismatches.push("position_mint");
  if (decoded.liquidity !== expected.liquidity) mismatches.push("liquidity");
  if (decoded.tickLowerIndex !== expected.tickLowerIndex) mismatches.push("tick_lower");
  if (decoded.tickUpperIndex !== expected.tickUpperIndex) mismatches.push("tick_upper");
  return mismatches;
}

/** The owner-class exclusion outcome over one discovery response. */
export interface VaultExclusion {
  /** Discovered mints a pool vault holds, in provider order. */
  excluded: string[];
  /** True when the candidate of record's mint sits in the vault-held set. */
  candidateExcluded: boolean;
}

/**
 * Owner-class exclusion: a discovered position is vault-owned exactly when
 * its position NFT's holder token account authorizes a pool vault — the
 * same `vaultOwned` rule the §2.2 import screens apply, re-derived here
 * from the vault listings.
 */
export function vaultExclusion(
  vaultHeldMints: Iterable<string>,
  discoveredMints: string[],
  candidateMint: string,
): VaultExclusion {
  const held = new Set(vaultHeldMints);
  return {
    excluded: discoveredMints.filter((mint) => held.has(mint)),
    candidateExcluded: held.has(candidateMint),
  };
}

/** The verification legs the gate re-derives on the live chain. */
export interface G4Legs {
  /** The memcmp-filtered read succeeded (the provider supported the filter). */
  mechanismSupported: boolean;
  /** The candidate of record is among the mechanism's returned mints. */
  candidateDiscoverable: boolean;
  /** Per-sample-mint official-layout decode mismatches (empty = verified). */
  decodeSample: { positionAccount: string; mint: string; mismatches: string[] }[];
  exclusion: VaultExclusion;
  /** The candidate NFT's holder decodes to one of the pool vaults. */
  candidateHolderIsVault: boolean;
}

/**
 * Applies the §9.4 pass criterion over the verification legs. Every
 * failing leg names its reason; a pass requires all of them.
 */
export function verificationOutcome(legs: G4Legs): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!legs.mechanismSupported) reasons.push("mechanism_unsupported");
  if (!legs.candidateDiscoverable) reasons.push("candidate_missing");
  if (legs.decodeSample.some((entry) => entry.mismatches.length > 0)) {
    reasons.push("decode_mismatch");
  }
  if (legs.exclusion.candidateExcluded) reasons.push("candidate_vault_owned");
  if (legs.candidateHolderIsVault) reasons.push("candidate_holder_vault_class");
  return { pass: reasons.length === 0, reasons };
}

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
  const holder = held[0];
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
  gate: "g4-discovery",
  passCriterion:
    "On the fixed candidate pool (SPEC-BE §9.4): the position-discovery mechanism is " +
    "provider-supported — the memcmp-filtered getProgramAccounts (Position discriminator at " +
    "offset 0 AND whirlpool at offset 8) returns the pool's positions, they decode with the " +
    "official Whirlpools Position layout, and vault-owned positions are excludable by owner " +
    "class — with the candidate of record discovered, wallet-held and decoded",
  failAction:
    "DISCOVERY_UNSUPPORTED — re-target before Day 7; a discovery-provider change additionally " +
    "requires RECTOR approval; never worked around",
  inputs: [
    "evidence/day-1/g1-candidate-<date>.json (candidate of record; never re-ranked here)",
    "SOLANA_RPC_URL + SOLANA_RPC_ALLOWLIST (names only, values never printed)",
    "getProgramAccounts memcmp offset 0 discriminator AND offset 8 whirlpool, data slice offset 40 length 32 (RpcClient.getPositionMintsByWhirlpool)",
    "getMultipleAccountsSameSlot finalized reads (pool state, sample position accounts, candidate NFT holder)",
    "getTokenAccountMintsByOwner (vault owner-class listing, SPL) + getTokenAccountsByOwner per-mint fallback (Token-2022)",
    "getTokenLargestAccounts + holder token account owner decode (candidate NFT holder class, read-only)",
    "@orca-so/whirlpools-client decodeWhirlpool/decodePosition (official account layouts)",
    "PINNED_WHIRLPOOL_PROGRAM_ID whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
  ],
};

/** One completed live verification, as the evidence detail assembles it. */
interface G4Facts {
  candidate: CandidateOfRecord;
  pool: Whirlpool;
  finalizedSlot: number;
  readSlot: number;
  discoveredMints: string[];
  /** The bounded decode sample, candidate of record first. */
  sample: WhirlpoolPositionSummary[];
  /** Official-layout decodes per sampled position account (empty = ok). */
  decodeSample: { positionAccount: string; mint: string; mismatches: string[] }[];
  /** The candidate's own official decode, for the evidence detail. */
  candidateDecoded: { liquidity: string; tickLowerIndex: number; tickUpperIndex: number } | null;
  vaultHeldMints: string[];
  /** Sample mints whose conservative Token-2022 vault lookup failed. */
  token2022VaultLookupFailed: string[];
  candidateHolderWallet: string;
  legs: G4Legs;
}

/**
 * Decodes one sampled position account with the official layout and
 * cross-checks it against the client-side slice for the same account: the
 * offset-0 discriminator (the decoder reads fields positionally and does
 * not validate it), the whirlpool, the mint and the §2.2 selection facts.
 * Mutates `facts.decodeSample` and, for the candidate of record,
 * `facts.candidateDecoded`.
 */
function verifySampleDecode(
  facts: G4Facts,
  poolAddress: string,
  summary: WhirlpoolPositionSummary,
  account: { data: Uint8Array; owner: string } | null,
): void {
  if (account === null) {
    facts.decodeSample.push({
      positionAccount: summary.positionAccount,
      mint: summary.positionMint,
      mismatches: ["account_absent"],
    });
    return;
  }
  const mismatches: string[] = [];
  if (
    getBase58Decoder().decode(account.data.slice(0, POSITION_DISCRIMINATOR.length)) !==
    POSITION_MEMCMP_BASE58
  ) {
    mismatches.push("discriminator");
  }
  try {
    const decoded = decodePosition(asSdkAccount(address(summary.positionAccount), account)).data;
    mismatches.push(...decodeMismatches(decoded, summary, poolAddress));
    if (summary.positionMint === facts.candidate.positionMint) {
      facts.candidateDecoded = {
        // u128 as a decimal string — JSON.stringify cannot carry bigint.
        liquidity: decoded.liquidity.toString(),
        tickLowerIndex: decoded.tickLowerIndex,
        tickUpperIndex: decoded.tickUpperIndex,
      };
    }
  } catch {
    mismatches.push("decode_failed");
  }
  facts.decodeSample.push({
    positionAccount: summary.positionAccount,
    mint: summary.positionMint,
    mismatches,
  });
}

async function verifyDiscovery(rpc: RpcClient): Promise<GateEvidence> {
  const runAtUtc = new Date().toISOString();
  // candidateOfRecord base58-validates the addresses it reads from the
  // committed G1 evidence.
  const candidate = candidateOfRecord();

  // The pool's chain state (official Whirlpool layout decode) supplies the
  // vault addresses the owner-class listing needs.
  const finalizedSlot = await rpc.getSlotFinalized();
  const poolRead = await rpc.getMultipleAccountsSameSlot([candidate.poolAddress]);
  rpc.assertSlotFresh(finalizedSlot, poolRead.slot);
  const poolAccount = poolRead.accounts[0];
  if (poolAccount === null) {
    throw new Error(`candidate pool ${candidate.poolAddress} has no account on chain`);
  }
  const pool = decodeWhirlpool(asSdkAccount(address(candidate.poolAddress), poolAccount)).data;

  // The §2.3 mechanism under test. A provider that rejects the filtered
  // read fails the gate as DISCOVERY_UNSUPPORTED — never a fallback.
  // Transient transport states (429/5xx) rethrow into discoverAndRecord's
  // retry loop: a rate limit is not a re-target verdict.
  let discoveredMints: string[];
  try {
    discoveredMints = await rpc.getPositionMintsByWhirlpool(candidate.poolAddress);
  } catch (error) {
    if (isTransientRpcError(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const detail = JSON.stringify({
      mechanism: MECHANISM,
      providerSupportsFilter: false,
      vaultExclusionVerified: false,
      sampleCount: 0,
      candidateOfRecordFile: candidate.evidenceFile,
      candidatePool: candidate.poolAddress,
      candidatePositionMint: candidate.positionMint,
      programId: PINNED_WHIRLPOOL_PROGRAM_ID,
      reasons: ["mechanism_unsupported"],
    });
    return {
      ...meta,
      runAtUtc,
      verdict: "fail",
      measured:
        `DISCOVERY_UNSUPPORTED: the memcmp-filtered getProgramAccounts read failed on pool ` +
        `${candidate.poolAddress}: ${message}; detail: ${detail}`,
    };
  }

  const candidateDiscoverable = discoveredMints.includes(candidate.positionMint);
  if (!candidateDiscoverable) {
    // pickDecodeSample refuses an undiscovered candidate — surface the leg
    // before it throws, so the evidence names the reason not the throw.
    const legs: G4Legs = {
      mechanismSupported: true,
      candidateDiscoverable: false,
      decodeSample: [],
      exclusion: { excluded: [], candidateExcluded: false },
      candidateHolderIsVault: false,
    };
    const detail = JSON.stringify({
      mechanism: MECHANISM,
      providerSupportsFilter: true,
      vaultExclusionVerified: false,
      sampleCount: 0,
      candidateOfRecordFile: candidate.evidenceFile,
      candidatePool: candidate.poolAddress,
      candidatePositionMint: candidate.positionMint,
      discoveredPositions: discoveredMints.length,
      programId: PINNED_WHIRLPOOL_PROGRAM_ID,
      reasons: verificationOutcome(legs).reasons,
    });
    return {
      ...meta,
      runAtUtc,
      verdict: "fail",
      measured:
        `discovery capability failed on pool ${candidate.poolAddress}: candidate mint ` +
        `${candidate.positionMint} is not among the ${discoveredMints.length} position(s) the ` +
        `mechanism returned; DISCOVERY_UNSUPPORTED per §9.4 — re-target before Day 7; detail: ${detail}`,
    };
  }

  const facts: G4Facts = {
    candidate,
    pool,
    finalizedSlot,
    readSlot: poolRead.slot,
    discoveredMints,
    sample: [],
    decodeSample: [],
    candidateDecoded: null,
    vaultHeldMints: [],
    token2022VaultLookupFailed: [],
    candidateHolderWallet: "",
    legs: {
      mechanismSupported: true,
      candidateDiscoverable,
      decodeSample: [],
      exclusion: { excluded: [], candidateExcluded: false },
      candidateHolderIsVault: false,
    },
  };

  // Official-layout decode verification on the bounded sample: the same
  // memcmp-filtered read with the §2.2 facts slice (offset 8..96) supplies
  // the position ACCOUNT addresses and the client-side facts; one same-slot
  // read (one chunk — ≤100 addresses) fetches the full position-account
  // bytes AND the sample mints' own accounts, whose owning token program
  // gates the Token-2022 vault fallback below.
  const summaries = await rpc.getWhirlpoolPositionSummaries(candidate.poolAddress);
  facts.sample = pickDecodeSample(summaries, candidate.positionMint);
  const sampleRead = await rpc.getMultipleAccountsSameSlot([
    ...facts.sample.map((summary) => summary.positionAccount),
    ...facts.sample.map((summary) => summary.positionMint),
  ]);
  rpc.assertSlotFresh(finalizedSlot, sampleRead.slot);
  const positionAccounts = sampleRead.accounts.slice(0, facts.sample.length);
  const mintAccounts = sampleRead.accounts.slice(facts.sample.length);
  for (const [i, account] of positionAccounts.entries()) {
    verifySampleDecode(facts, candidate.poolAddress, facts.sample[i], account);
  }
  facts.legs.decodeSample = facts.decodeSample;

  // Owner-class discovery: the vaults' own token-account listings mark a
  // position vault-owned when its NFT holder authorizes a vault. Sample
  // mints under Token-2022 take the import path's per-mint fallback (the
  // provider's programId-filtered listing rejects that program); a lookup
  // that cannot complete marks the mint vault-held conservatively — never
  // assumes wallet-held.
  const vaultLists = await Promise.all([
    rpc.getTokenAccountMintsByOwner(pool.tokenVaultA, TOKEN_PROGRAM_ID),
    rpc.getTokenAccountMintsByOwner(pool.tokenVaultB, TOKEN_PROGRAM_ID),
  ]);
  facts.vaultHeldMints = [...vaultLists[0], ...vaultLists[1]];
  for (const [i, summary] of facts.sample.entries()) {
    const mintAccount = mintAccounts[i];
    if (mintAccount === null) {
      // A sample mint account missing under the finalized commitment is a
      // chain-integrity defect: fail the gate — never classify around it.
      throw new Error(`sample mint ${summary.positionMint} has no account on chain`);
    }
    if (mintAccount.owner !== TOKEN_2022_PROGRAM_ID) continue;
    const mint = summary.positionMint;
    try {
      const held = await Promise.all([
        rpc.getTokenAccountsByOwner(pool.tokenVaultA, mint),
        rpc.getTokenAccountsByOwner(pool.tokenVaultB, mint),
      ]);
      if (held.some((list) => list.length > 0)) facts.vaultHeldMints.push(mint);
    } catch {
      facts.vaultHeldMints.push(mint);
      facts.token2022VaultLookupFailed.push(mint);
    }
  }
  facts.legs.exclusion = vaultExclusion(
    facts.vaultHeldMints,
    facts.discoveredMints,
    candidate.positionMint,
  );

  // The candidate NFT's holder class: wallet ⇒ survives exclusion (DR-1's
  // presumed fee payer); vault ⇒ the candidate is not importable.
  facts.candidateHolderWallet = await resolveNftHolder(rpc, candidate.positionMint);
  facts.legs.candidateHolderIsVault =
    facts.candidateHolderWallet === pool.tokenVaultA ||
    facts.candidateHolderWallet === pool.tokenVaultB;

  const outcome = verificationOutcome(facts.legs);
  const exclusionVerified =
    outcome.pass || !outcome.reasons.some((reason) => reason.startsWith("candidate"));
  const detail = {
    mechanism: MECHANISM,
    providerSupportsFilter: facts.legs.mechanismSupported,
    vaultExclusionVerified: exclusionVerified,
    sampleCount: facts.sample.length,
    candidateOfRecordFile: candidate.evidenceFile,
    candidatePool: candidate.poolAddress,
    candidatePositionMint: candidate.positionMint,
    candidateDiscoverable: facts.legs.candidateDiscoverable,
    discoveredPositions: facts.discoveredMints.length,
    programId: PINNED_WHIRLPOOL_PROGRAM_ID,
    finalizedSlot: facts.finalizedSlot,
    readSlot: facts.readSlot,
    decodeSample: facts.decodeSample,
    candidateDecoded: facts.candidateDecoded,
    poolVaults: { a: pool.tokenVaultA, b: pool.tokenVaultB },
    vaultHeldMints: facts.vaultHeldMints,
    vaultExcludedPositions: facts.legs.exclusion.excluded.length,
    token2022VaultLookupFailed: facts.token2022VaultLookupFailed,
    candidateHolderWallet: facts.candidateHolderWallet,
    candidateHolderClass: facts.legs.candidateHolderIsVault ? "vault" : "wallet",
    reasons: outcome.reasons,
  };
  const measured = outcome.pass
    ? `discovery capability pass on pool ${candidate.poolAddress}: provider-supported memcmp ` +
      `filter (Position discriminator offset 0 AND whirlpool offset 8) returned ` +
      `${facts.discoveredMints.length} position(s) including the candidate of record ` +
      `${candidate.positionMint}; ${facts.sample.length} position account(s) decode with the ` +
      `official Whirlpools Position layout and agree with the client-side §2.2 facts; vault ` +
      `owner-class listing holds ${facts.vaultHeldMints.length} mint(s) and excludes ` +
      `${facts.legs.exclusion.excluded.length} discovered position(s); candidate NFT holder ` +
      `${facts.candidateHolderWallet} is wallet-class; detail: ${JSON.stringify(detail)}`
    : `discovery capability failed on pool ${candidate.poolAddress}: ${outcome.reasons.join(", ")}; ` +
      `DISCOVERY_UNSUPPORTED per §9.4 — re-target before Day 7; detail: ${JSON.stringify(detail)}`;

  return { ...meta, runAtUtc, verdict: outcome.pass ? "pass" : "fail", measured };
}

async function discoverAndRecord(): Promise<GateEvidence> {
  const rpc = RpcClient.fromEnv({ maxConcurrency: rpcMaxConcurrency() });
  // The pool-scale filtered read can trip the provider's rate limit; retry
  // transient transport states only, backoff between attempts, rethrow
  // otherwise (the G1 recipe).
  for (let attempt = 1; ; attempt++) {
    try {
      return await verifyDiscovery(rpc);
    } catch (error) {
      if (attempt >= RPC_TRANSIENT_RETRIES || !isTransientRpcError(error)) throw error;
      console.log(
        `g4 transient rpc failure (attempt ${attempt}): ${error instanceof Error ? error.message : String(error)}; retrying in ${RPC_RETRY_DELAY_MS / 1000}s`,
      );
      await delay(RPC_RETRY_DELAY_MS);
    }
  }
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
  const verdict = await runGate(meta, discoverAndRecord);
  console.log(`g4-discovery: ${verdict}`);
  if (verdict === "fail") {
    process.exitCode = 1;
  }
}
