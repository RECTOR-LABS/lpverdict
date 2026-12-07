/**
 * Position import and inventory preflight (SPEC-BE §3).
 *
 * Derives the Orca position account from a pasted position NFT mint with the
 * pinned SDK, reads a consistent same-slot snapshot through the RPC adapter,
 * verifies token account / owner / mint / pool linkage / token ordering, and
 * screens the decoded state through {@link classifyImportState} — every
 * invalid input returns a typed `ImportRejectionReason` (§8.1 class (i)),
 * never a verdict. The close/inventory quotes are NOT computed here: they
 * come from `orca-quotes` (Task 37) so the quote surface has exactly one
 * implementation.
 *
 * The fee-payer preflight (§3.5) checks only the owner's SOL balance — with
 * a third-party demo position the owner is the presumed fee payer (DR-1),
 * and the owner's token A/B balances are never read. The requirement is
 * `(network + priority + rent) × 1.1`: the network fee is the RPC's quoted
 * `getFeeForMessage` for a single-signature message (Solana's base fee is
 * per signature, so the quote equals the rebalance's network fee), priority
 * is the median quoted µlamports/CU over a conservative single-transaction
 * compute budget, and rent is the kit rent formula over the whirlpool
 * position account size. A null/unusable estimate leaves the requirement
 * unset and the preflight failing — estimates are never fabricated.
 */

import {
  address,
  assertIsBlockhash,
  compileTransactionMessage,
  createTransactionMessage,
  getBase64Decoder,
  getBase58Decoder,
  getCompiledTransactionMessageEncoder,
  getMinimumBalanceForRentExemption,
  getProgramDerivedAddress,
  getAddressEncoder,
  isProgramDerivedAddress,
  lamports,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type EncodedAccount,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { DEFAULT_ADDRESS, orderMints } from "@orca-so/whirlpools";
import {
  decodePosition,
  decodeWhirlpool,
  getPositionAddress,
  getPositionBundleDiscriminatorBytes,
  getPositionDiscriminatorBytes,
  getPositionSize,
  getWhirlpoolAddress,
} from "@orca-so/whirlpools-client";

import { PINNED_WHIRLPOOL_PROGRAM_ID } from "@/providers/program-id";
import { RpcClient } from "@/providers/rpc";
import { classifyImportState, type DecodedPositionState } from "@/pipeline/classify";
import {
  MintStateSchema,
  PoolStateSchema,
  PositionStateSchema,
  type ImportRejectionReason,
  type MintState,
  type PoolState,
  type PositionState,
} from "@/schema/receipt";

const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
/** SPL Token-2022 (canonical mainnet program id; a fabricated value here made every Token-2022 position import throw). */
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

/** Base SPL mint layout before any Token-2022 extension TLV. */
const MINT_BASE_SIZE = 82;
/** SPL token account: mint[32] owner[32] amount u64 LE. */
const TOKEN_ACCOUNT_AMOUNT_OFFSET = 64;
/** Discriminator length shared by every Whirlpools account. */
const DISCRIMINATOR_LENGTH = 8;

/**
 * Conservative import-time compute budget for one decrease/swap/increase
 * transaction, priced into the §3.5 priority-fee component. The per-arm cost
 * model (Task 17's `actionCosts`, assembled by Task 40's arms builder)
 * replaces this at economics time.
 */
export const REBALANCE_COMPUTE_UNIT_BUDGET = 400_000;

/**
 * Token-2022 extension wire types, in the ON-CHAIN discriminant order of the
 * spl-token-2022 interface crate (`#[repr(u16)]`, no explicit discriminants —
 * declaration order is the wire order; docs.rs
 * spl-token-2022-interface `extension/mod.rs`). The installed
 * `@solana-program/token-2022` 0.6.1's numeric `ExtensionType` enum is
 * mis-ordered here (it puts ScaledUiAmount below MetadataPointer, impossible
 * for append-only discriminants); that same package's `Extension` union
 * declaration order matches the program and this table. Types beyond the
 * registry arrive as `unknown-N` and fail closed via {@link unsupportedOf}.
 */
const EXTENSION_NAMES: Record<number, string> = {
  0: "Uninitialized",
  1: "TransferFeeConfig",
  2: "TransferFeeAmount",
  3: "MintCloseAuthority",
  4: "ConfidentialTransferMint",
  5: "ConfidentialTransferAccount",
  6: "DefaultAccountState",
  7: "ImmutableOwner",
  8: "MemoTransfer",
  9: "NonTransferable",
  10: "InterestBearingConfig",
  11: "CpiGuard",
  12: "PermanentDelegate",
  13: "NonTransferableAccount",
  14: "TransferHook",
  15: "TransferHookAccount",
  16: "ConfidentialTransferFeeConfig",
  17: "ConfidentialTransferFeeAmount",
  18: "MetadataPointer",
  19: "TokenMetadata",
  20: "GroupPointer",
  21: "TokenGroup",
  22: "GroupMemberPointer",
  23: "TokenGroupMember",
  24: "ConfidentialMintBurn",
  25: "ScaledUiAmount",
  26: "Pausable",
  27: "PausableAccount",
  28: "PermissionedBurn",
};

/**
 * Extensions LPVerdict cannot model (§7.3 token-extension checks): they alter
 * amounts, transferability or ownership semantics behind the math, or are
 * account-side extensions appearing out of place on a mint. Only the inert
 * metadata/group family (MetadataPointer, TokenMetadata, GroupPointer,
 * TokenGroup, GroupMemberPointer, TokenGroupMember) is allowed; types beyond
 * the registry fail closed as `unknown-N` via {@link unsupportedOf}. On the
 * position NFT, `NonTransferable` maps to its dedicated reason instead of
 * this list.
 */
const UNSUPPORTED_MINT_EXTENSIONS: Record<string, true> = {
  TransferFeeConfig: true,
  TransferFeeAmount: true,
  MintCloseAuthority: true,
  ConfidentialTransferMint: true,
  ConfidentialTransferAccount: true,
  DefaultAccountState: true,
  ImmutableOwner: true,
  MemoTransfer: true,
  NonTransferable: true,
  InterestBearingConfig: true,
  CpiGuard: true,
  PermanentDelegate: true,
  NonTransferableAccount: true,
  TransferHook: true,
  TransferHookAccount: true,
  ConfidentialTransferFeeConfig: true,
  ConfidentialTransferFeeAmount: true,
  ConfidentialMintBurn: true,
  ScaledUiAmount: true,
  Pausable: true,
  PausableAccount: true,
  PermissionedBurn: true,
};

export interface ParsedMint {
  decimals: number;
  freezeAuthority: string | null;
  /** Extension names in TLV order; `malformed` marks framing this parser refuses to trust. */
  extensions: string[];
}

/**
 * Parses an SPL / Token-2022 mint account: 82-byte base layout plus extension
 * TLV frames `[type u16 LE][length u16 LE][data]` (spl-token-2022 packs
 * `ExtensionType` as `u16` and `Length` as `PodU16`) with a trailing
 * `AccountType` byte (`1` = Mint) once extensions exist. Untrusted mint bytes
 * never crash the pipeline — malformed framing surfaces as a `malformed`
 * extension name, which {@link unsupportedOf} routes to the reject screen so
 * fail-closed screening rejects the mint.
 */
export function parseMintAccount(data: Uint8Array): ParsedMint {
  if (data.length < MINT_BASE_SIZE) {
    throw new Error(`mint account is ${data.length} bytes, shorter than the base SPL layout`);
  }
  if (data[45] === 0) throw new Error("mint account is not initialized");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const decimals = data[44];
  const freezeAuthority =
    view.getUint32(46, true) === 1
      ? getBase58Decoder().decode(data.slice(50, 50 + 32))
      : null;

  const extensions: string[] = [];
  let offset = MINT_BASE_SIZE;
  while (offset < data.length) {
    const remaining = data.length - offset;
    if (remaining === 1) {
      // The AccountType terminator: 1 = Mint. Anything else is untrusted framing.
      if (data[offset] !== 1) extensions.push("malformed");
      break;
    }
    if (remaining < 4) {
      extensions.push("malformed");
      break;
    }
    const type = data[offset] | (data[offset + 1] << 8);
    const length = data[offset + 2] | (data[offset + 3] << 8);
    if (offset + 4 + length > data.length) {
      extensions.push("malformed");
      break;
    }
    extensions.push(EXTENSION_NAMES[type] ?? `unknown-${type}`);
    offset += 4 + length;
  }
  return { decimals, freezeAuthority, extensions };
}

/* ───────────────────────── fee-payer preflight ───────────────────────── */

/** §3.5 components of the fee-payer requirement, in lamports. */
export interface PreflightComponents {
  networkFeeLamports: bigint;
  priorityFeeLamports: bigint;
  rentLamports: bigint;
}

/**
 * `(network + priority + rent) × 1.1` — the §3 10% lamport buffer multiplies
 * the whole requirement; integer lamports round up so the buffer never
 * understates what the fee payer must hold.
 */
export function requiredLamports(components: PreflightComponents): bigint {
  const sum =
    components.networkFeeLamports + components.priorityFeeLamports + components.rentLamports;
  return (sum * BigInt(11) + BigInt(9)) / BigInt(10);
}

export interface FeePayerPreflight {
  owner: string;
  /**
   * The buffered requirement; `null` when a quote was unusable (no blockhash,
   * no fee quote) — never a fabricated number. `ok` is false in that case.
   */
  required: bigint | null;
  available: bigint;
  ok: boolean;
}

/** §3.5 balance gate: the fee payer/funder must hold the buffered requirement. */
export async function feePayerPreflight(
  rpc: RpcClient,
  owner: string,
  required: bigint,
): Promise<FeePayerPreflight> {
  const available = await rpc.getBalance(owner);
  return { owner, required, available, ok: available >= required };
}

/* ─────────────────────────── position import ─────────────────────────── */

export interface ImportDeps {
  rpc: RpcClient;
  /**
   * Read-only wallet whose ownership is asserted (`OWNER_MISMATCH` when its
   * token account for the position NFT does not hold it). The demo path
   * passes the demo position's recorded owner as presumed fee payer (DR-1).
   */
  ownerWallet: string;
}

export interface NormalizedPosition {
  /** Receipt-schema position state (PositionStateSchema). */
  position: PositionState;
  /** Receipt-schema pool state (PoolStateSchema). */
  pool: PoolState;
  /** The wallet whose ownership was verified (demo: presumed fee payer). */
  ownerWallet: string;
  /** The owner's recorded SOL balance (`getBalance` — token balances are never read, §3). */
  ownerSOLBalance: bigint;
  /** §3.5 fee-payer preflight result. */
  preflight: FeePayerPreflight;
  /** Context slot of the last consistent same-slot read. */
  slot: number;
}

export type ImportResult =
  | { ok: true; position: NormalizedPosition }
  | { ok: false; reason: ImportRejectionReason };

interface RawAccount {
  data: Uint8Array;
  owner: string;
}

/**
 * Decode-only carrier for the SDK account decoders — only `data` (and the
 * program address, for typing) is read; lamports and space are not fetched
 * by the RPC adapter and are never surfaced as chain facts.
 */
function asSdkAccount(accountAddress: Address, account: RawAccount): EncodedAccount {
  return {
    address: accountAddress,
    data: account.data,
    executable: false,
    lamports: lamports(BigInt(0)),
    programAddress: address(account.owner),
    space: BigInt(account.data.length),
  };
}

function discriminatorEquals(data: Uint8Array, expected: ReadonlyUint8Array): boolean {
  if (data.length < DISCRIMINATOR_LENGTH) return false;
  for (let i = 0; i < DISCRIMINATOR_LENGTH; i++) {
    if (data[i] !== expected[i]) return false;
  }
  return true;
}

/**
 * The §7.3 fail-closed extension filter: deny-listed names, `malformed`
 * framing, and registry-unknown types (extensions past the compiled-in
 * registry exist on live chains) ALL reach the reject screen.
 */
export function unsupportedOf(parsed: ParsedMint): string[] {
  return parsed.extensions.filter(
    (name) =>
      name === "malformed" ||
      name.startsWith("unknown-") ||
      Object.hasOwn(UNSUPPORTED_MINT_EXTENSIONS, name),
  );
}

function mintStateOf(mintAddress: Address, parsed: ParsedMint): MintState {
  return MintStateSchema.parse({
    address: mintAddress,
    decimals: parsed.decimals,
    freezeAuthority: parsed.freezeAuthority,
  });
}

interface ParsedTokenAccount {
  mint: string;
  owner: string;
  amount: bigint;
}

/** SPL/Token-2022 token account: mint[32] owner[32] amount u64 LE. */
export function parseTokenAccount(data: Uint8Array): ParsedTokenAccount {
  if (data.length < TOKEN_ACCOUNT_AMOUNT_OFFSET + 8) {
    throw new Error(`token account is ${data.length} bytes, too short for the SPL layout`);
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    mint: getBase58Decoder().decode(data.slice(0, 32)),
    owner: getBase58Decoder().decode(data.slice(32, 64)),
    amount: view.getBigUint64(TOKEN_ACCOUNT_AMOUNT_OFFSET, true),
  };
}

/**
 * Median quoted µlamports/CU; an empty quote list prices priority at zero.
 * Even-length lists round UP to the next integer — the requirement must never
 * see a fraction (`BigInt(x.5)` throws) nor understate the priority.
 */
export function medianMicroLamportsPerCu(fees: { microLamportsPerCu: number }[]): number {
  if (fees.length === 0) return 0;
  const sorted = fees.map((fee) => fee.microLamportsPerCu).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.ceil((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Quoted §3.5 components, or null when a required estimate is unusable —
 * null propagates as `required: null, ok: false`, never a fabricated number.
 */
async function quotedPreflightComponents(
  rpc: RpcClient,
  owner: string,
): Promise<PreflightComponents | null> {
  const blockhash = await rpc.getLatestBlockhash();
  if (blockhash === null) return null;
  const blockhashBranded = blockhash.blockhash;
  assertIsBlockhash(blockhashBranded);
  const message = setTransactionMessageLifetimeUsingBlockhash(
    { blockhash: blockhashBranded, lastValidBlockHeight: blockhash.lastValidBlockHeight },
    setTransactionMessageFeePayer(address(owner), createTransactionMessage({ version: 0 })),
  );
  const messageBase64 = getBase64Decoder().decode(
    getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(message)),
  );
  const networkFee = await rpc.getFeeForMessage(messageBase64);
  if (networkFee === null) return null;

  const priorityMicroLamports = BigInt(medianMicroLamportsPerCu(await rpc.getRecentPrioritizationFees()));
  const priorityFeeLamports = (priorityMicroLamports * BigInt(REBALANCE_COMPUTE_UNIT_BUDGET)) / BigInt(1000000);
  const rentLamports = getMinimumBalanceForRentExemption(BigInt(getPositionSize()));
  return { networkFeeLamports: networkFee.lamports, priorityFeeLamports, rentLamports };
}

/** Derives the wallet's associated token account for the position NFT. */
async function associatedTokenAddress(
  wallet: Address,
  tokenProgram: Address,
  mint: Address,
): Promise<Address> {
  const encoder = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    seeds: [encoder.encode(wallet), encoder.encode(tokenProgram), encoder.encode(mint)],
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM_ID),
  });
  return ata;
}

/**
 * §3 position import: derive → same-slot reads → verify → classify →
 * normalize + preflight. Invalid inputs return a typed reason and never
 * create a verdict; chain-level defects (referenced accounts missing,
 * pool-linkage or mint-ordering violations) throw rather than mislabel the
 * rejection — the pipeline treats them as data integrity failures.
 */
export async function importPosition(mint: string, deps: ImportDeps): Promise<ImportResult> {
  // §7.3 base58 address validation — a malformed mint is caller garbage (routes map to 4xx).
  const positionMint = address(mint);
  const [positionAccount] = await getPositionAddress(positionMint);

  // Phase A — position account + position NFT mint, one same-slot read.
  let finalized = await deps.rpc.getSlotFinalized();
  let read = await deps.rpc.getMultipleAccountsSameSlot([positionAccount, positionMint]);
  const positionAccountData = read.accounts[0];
  const positionMintData = read.accounts[1];
  // A null position account reads as chunk slot 0 (nothing returned), so the
  // typed rejection precedes the freshness screen, which needs a real slot.
  if (positionAccountData === null) return { ok: false, reason: "NON_ORCA_POSITION" };
  deps.rpc.assertSlotFresh(finalized, read.slot);
  if (positionMintData === null) {
    throw new Error(`position mint ${positionMint} has no account on chain`);
  }
  const tokenProgram = positionMintData.owner;
  if (tokenProgram !== TOKEN_PROGRAM_ID && tokenProgram !== TOKEN_2022_PROGRAM_ID) {
    throw new Error(`position mint owned by unsupported token program ${tokenProgram}`);
  }
  const parsedPositionMint = parseMintAccount(positionMintData.data);
  const transferable = !parsedPositionMint.extensions.includes("NonTransferable");

  if (positionAccountData.owner !== PINNED_WHIRLPOOL_PROGRAM_ID) {
    return { ok: false, reason: "NON_ORCA_POSITION" };
  }
  if (discriminatorEquals(positionAccountData.data, getPositionBundleDiscriminatorBytes())) {
    return { ok: false, reason: "POSITION_BUNDLE" };
  }
  if (!discriminatorEquals(positionAccountData.data, getPositionDiscriminatorBytes())) {
    return { ok: false, reason: "NON_ORCA_POSITION" };
  }
  const decodedPosition = decodePosition(asSdkAccount(positionAccount, positionAccountData)).data;
  if (decodedPosition.positionMint !== positionMint) {
    throw new Error(`position account at ${positionAccount} carries mint ${decodedPosition.positionMint}`);
  }

  // Phase B — the whirlpool the position points at, one same-slot read.
  finalized = await deps.rpc.getSlotFinalized();
  read = await deps.rpc.getMultipleAccountsSameSlot([decodedPosition.whirlpool]);
  deps.rpc.assertSlotFresh(finalized, read.slot);
  const poolData = read.accounts[0];
  if (poolData === null) {
    throw new Error(`whirlpool ${decodedPosition.whirlpool} referenced by the position is missing`);
  }
  const poolProgramOwner = poolData.owner;
  if (poolProgramOwner !== PINNED_WHIRLPOOL_PROGRAM_ID) {
    return { ok: false, reason: "NON_ORCA_PROTOCOL" };
  }
  const decodedPool = decodeWhirlpool(asSdkAccount(decodedPosition.whirlpool, poolData)).data;
  const feeTierIndex = decodedPool.feeTierIndexSeed[0] | (decodedPool.feeTierIndexSeed[1] << 8);
  // Anchored to the pool's own config (any Whirlpools config is valid) under
  // the pinned program — the §10.2 boot assertion stays the sole program pin.
  const derivedWhirlpool = (
    await getWhirlpoolAddress(decodedPool.tokenMintA, decodedPool.tokenMintB, feeTierIndex, {
      programId: address(PINNED_WHIRLPOOL_PROGRAM_ID),
      configAddress: decodedPool.whirlpoolsConfig,
    })
  )[0];
  if (derivedWhirlpool !== decodedPosition.whirlpool) {
    throw new Error(
      `position's whirlpool ${decodedPosition.whirlpool} is not the PDA of its mints and fee tier (${derivedWhirlpool})`,
    );
  }
  const [orderedA, orderedB] = orderMints(decodedPool.tokenMintA, decodedPool.tokenMintB);
  if (orderedA !== decodedPool.tokenMintA || orderedB !== decodedPool.tokenMintB) {
    throw new Error("whirlpool mints are not in canonical A<B order");
  }

  // Phase C — A/B mints plus every initialized reward mint, one same-slot read.
  const rewardMints = decodedPool.rewardInfos
    .map((reward) => reward.mint)
    .filter((rewardMint) => rewardMint !== DEFAULT_ADDRESS);
  finalized = await deps.rpc.getSlotFinalized();
  read = await deps.rpc.getMultipleAccountsSameSlot([
    decodedPool.tokenMintA,
    decodedPool.tokenMintB,
    ...rewardMints,
  ]);
  deps.rpc.assertSlotFresh(finalized, read.slot);
  const unsupportedExtensions: string[] = [...unsupportedOf(parsedPositionMint)].filter(
    (name) => name !== "NonTransferable",
  );
  const parsedMints: ParsedMint[] = [];
  for (let i = 0; i < 2 + rewardMints.length; i++) {
    const accountData = read.accounts[i];
    if (accountData === null) {
      throw new Error(`mint ${[decodedPool.tokenMintA, decodedPool.tokenMintB, ...rewardMints][i]} has no account on chain`);
    }
    if (accountData.owner !== TOKEN_PROGRAM_ID && accountData.owner !== TOKEN_2022_PROGRAM_ID) {
      throw new Error(`mint owned by unsupported token program ${accountData.owner}`);
    }
    const parsed = parseMintAccount(accountData.data);
    parsedMints.push(parsed);
    unsupportedExtensions.push(...unsupportedOf(parsed));
  }
  const [parsedMintA, parsedMintB] = parsedMints;

  // Holder of the position NFT: pool vaults first (owner-keyed mint lookup),
  // then the wallet's associated token account.
  let nftOwner: string;
  let nftOwnerIsUser: boolean;
  const vaultHolds = await Promise.all([
    deps.rpc.getTokenAccountsByOwner(decodedPool.tokenVaultA, positionMint),
    deps.rpc.getTokenAccountsByOwner(decodedPool.tokenVaultB, positionMint),
  ]);
  if (vaultHolds[0].length > 0) {
    nftOwner = decodedPool.tokenVaultA;
    nftOwnerIsUser = false;
  } else if (vaultHolds[1].length > 0) {
    nftOwner = decodedPool.tokenVaultB;
    nftOwnerIsUser = false;
  } else {
    const ata = await associatedTokenAddress(address(deps.ownerWallet), address(tokenProgram), positionMint);
    finalized = await deps.rpc.getSlotFinalized();
    read = await deps.rpc.getMultipleAccountsSameSlot([ata, deps.ownerWallet]);
    deps.rpc.assertSlotFresh(finalized, read.slot);
    const ataData = read.accounts[0];
    const walletAccount = read.accounts[1];
    if (ataData === null) {
      // The supplied wallet demonstrably holds no token account for this NFT.
      return { ok: false, reason: "OWNER_MISMATCH" };
    }
    const parsedAta = parseTokenAccount(ataData.data);
    if (parsedAta.mint !== positionMint) {
      throw new Error(`wallet's token account ${ata} holds mint ${parsedAta.mint}, not the position NFT`);
    }
    if (parsedAta.amount === BigInt(0)) {
      return { ok: false, reason: "OWNER_MISMATCH" };
    }
    nftOwner = parsedAta.owner;
    const ownerProgramControlled =
      (walletAccount !== null && walletAccount.owner !== SYSTEM_PROGRAM_ID) ||
      (await isProgramDerivedAddress(address(nftOwner)));
    nftOwnerIsUser = nftOwner === deps.ownerWallet && !ownerProgramControlled;
  }

  const state: DecodedPositionState = {
    programOwner: positionAccountData.owner,
    poolProgramOwner,
    feeTierIndex,
    tickSpacing: decodedPool.tickSpacing,
    lowerTick: decodedPosition.tickLowerIndex,
    upperTick: decodedPosition.tickUpperIndex,
    nftOwner,
    nftOwnerIsUser,
    bundleLayout: false,
    transferable,
    unsupportedExtensions,
    mints: {
      a: mintStateOf(decodedPool.tokenMintA, parsedMintA),
      b: mintStateOf(decodedPool.tokenMintB, parsedMintB),
    },
  };
  const reason = classifyImportState(state, deps.ownerWallet);
  if (reason !== null) return { ok: false, reason };

  // §3.5 fee-payer preflight — the owner is the presumed fee payer.
  const components = await quotedPreflightComponents(deps.rpc, nftOwner);
  const ownerSOLBalance = await deps.rpc.getBalance(nftOwner);
  const preflight: FeePayerPreflight = {
    owner: nftOwner,
    required: components === null ? null : requiredLamports(components),
    available: ownerSOLBalance,
    ok: false,
  };
  preflight.ok = preflight.required !== null && ownerSOLBalance >= preflight.required;

  const position: PositionState = PositionStateSchema.parse({
    mint: positionMint,
    positionAccount,
    owner: nftOwner,
    lowerTick: decodedPosition.tickLowerIndex,
    upperTick: decodedPosition.tickUpperIndex,
    liquidityL: decodedPosition.liquidity.toString(),
    feeOwedA: decodedPosition.feeOwedA.toString(),
    feeOwedB: decodedPosition.feeOwedB.toString(),
    // Whirlpool position accounts carry no opening timestamp: null blocks
    // original-deposit HODL while current-composition stays evaluable (§6.13).
    openingTimeUtc: null,
  });
  const pool: PoolState = PoolStateSchema.parse({
    address: decodedPosition.whirlpool,
    dexId: "orca",
    feeRateHundredthsBp: decodedPool.feeRate,
    protocolFeeRateBp: decodedPool.protocolFeeRate,
    tickSpacing: decodedPool.tickSpacing,
    sqrtPriceX64: decodedPool.sqrtPrice.toString(),
    currentTick: decodedPool.tickCurrentIndex,
    liquidityPool: decodedPool.liquidity.toString(),
    feeTierIndex,
    // Reachable only past the adaptive-fee screen, so every normalized pool is fixed-fee.
    isFixedFee: true,
    mints: {
      a: mintStateOf(decodedPool.tokenMintA, parsedMintA),
      b: mintStateOf(decodedPool.tokenMintB, parsedMintB),
    },
    lowerTick: decodedPosition.tickLowerIndex,
    upperTick: decodedPosition.tickUpperIndex,
  });

  return {
    ok: true,
    position: {
      position,
      pool,
      ownerWallet: deps.ownerWallet,
      ownerSOLBalance,
      preflight,
      slot: read.slot,
    },
  };
}
