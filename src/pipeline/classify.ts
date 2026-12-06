/**
 * Import-state classifier (SPEC-BE §8.1 class (i), §10.2).
 *
 * Pure screen over an already-decoded position/pool state: every import
 * rejection is a typed reason returned from here — never a verdict, never a
 * WAIT. The checks run in the order the plan fixes, so the honest rejection
 * trail (DiscoveryRecord / demo beat 0:00–0:20) always names the earliest
 * failing screen.
 *
 * Adaptive-fee detection is the program's own rule (`is_initialized_with_adaptive_fee_tier()`
 * as `fee_tier_index() != tick_spacing`): the whirlpool's `feeTierIndexSeed`
 * (the u16 PDA seed) equals the tick spacing exactly on fixed-fee pools; any
 * inequality is an adaptive-fee pool (§10.2 cross-check row).
 */

import { getFullRangeTickIndexes } from "@orca-so/whirlpools-core";

import { PINNED_WHIRLPOOL_PROGRAM_ID } from "@/providers/program-id";
import type { ImportRejectionReason, MintState } from "@/schema/receipt";

/** Everything the classifier is allowed to look at, as read from chain. */
export interface DecodedPositionState {
  /** Owner program of the position account. */
  programOwner: string;
  /** Owner program of the whirlpool (pool) account. */
  poolProgramOwner: string;
  /** The whirlpool's `feeTierIndexSeed` decoded from its u16 little-endian bytes. */
  feeTierIndex: number;
  tickSpacing: number;
  lowerTick: number;
  upperTick: number;
  /** Owner of the token account holding the position NFT. */
  nftOwner: string;
  /** False when the NFT is held by a pool vault or any program-controlled address. */
  nftOwnerIsUser: boolean;
  /** The derived account carries the PositionBundle discriminator. */
  bundleLayout: boolean;
  /** The position mint carries no `NonTransferable` Token-2022 extension. */
  transferable: boolean;
  /** Deny-listed Token-2022 extensions seen on the A/B/reward mints (or a malformed mint TLV). */
  unsupportedExtensions: string[];
  mints: { a: MintState; b: MintState };
}

/**
 * `null` = the state passes every class-(i) screen and may proceed to
 * economics. `expectedOwner` is the read-only wallet the position must
 * belong to (the connected wallet, or the demo position's owner as presumed
 * fee payer, DR-1); absent means the ownership screen is skipped.
 */
export function classifyImportState(
  state: DecodedPositionState,
  expectedOwner?: string | null,
): ImportRejectionReason | null {
  if (state.programOwner !== PINNED_WHIRLPOOL_PROGRAM_ID) return "NON_ORCA_POSITION";
  if (state.poolProgramOwner !== PINNED_WHIRLPOOL_PROGRAM_ID) return "NON_ORCA_PROTOCOL";
  if (state.feeTierIndex !== state.tickSpacing) return "ADAPTIVE_FEE_POOL";
  const fullRange = getFullRangeTickIndexes(state.tickSpacing);
  if (state.lowerTick === fullRange.tickLowerIndex && state.upperTick === fullRange.tickUpperIndex) {
    return "SPLASH_FULL_RANGE_POOL";
  }
  if (!state.nftOwnerIsUser) return "VAULT_OWNED_POSITION";
  if (state.bundleLayout) return "POSITION_BUNDLE";
  if (!state.transferable) return "NON_TRANSFERABLE_POSITION";
  if (state.unsupportedExtensions.length > 0) return "UNSUPPORTED_TOKEN_EXTENSION";
  if (expectedOwner != null && state.nftOwner !== expectedOwner) return "OWNER_MISMATCH";
  return null;
}
