"use client";

import { TriangleAlert, Undo2 } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { ImportRejectionReason } from "@/schema/receipt";

/**
 * The import-rejection screen (SPEC-UIUX §4 screen 2, SPEC-FE §5.1): one
 * screen per taxonomy class-(i) reason — what was rejected, the protocol
 * rule violated, what a valid input looks like, and a link back to input.
 * A rejection carries only the typed reason (§8), so the per-reason copy is
 * static; nothing on this screen is a verdict and nothing is retried.
 *
 * Register (SPEC-UIUX §1a): the warning accent is reserved for this failure
 * class — neutral ink everywhere else.
 */

const REJECTION_COPY: Record<
  ImportRejectionReason,
  { rejected: string; rule: string; valid: string }
> = {
  NON_ORCA_POSITION: {
    rejected: "The account at this mint is not a Whirlpools position.",
    rule: "LPVerdict prices positions opened in the pinned Whirlpools program only — the position account's owner program must be Whirlpools.",
    valid: "A position NFT minted by the Whirlpools program for an open concentrated-liquidity position.",
  },
  NON_ORCA_PROTOCOL: {
    rejected: "The position's pool account does not belong to the pinned Whirlpools program.",
    rule: "Every non-Orca protocol (Raydium, Meteora DLMM, forks, others) is out of scope: the pool account's owner program must be the pinned Whirlpools program.",
    valid: "A position in a pool deployed by the official Whirlpools program.",
  },
  ADAPTIVE_FEE_POOL: {
    rejected: "The pool behind this position uses an adaptive fee tier.",
    rule: "Adaptive-fee pools set fee rates dynamically; the cost model is defined for fixed-fee Whirlpools, where the fee-tier index equals the tick spacing.",
    valid: "A position in a fixed-fee Whirlpool.",
  },
  SPLASH_FULL_RANGE_POOL: {
    rejected: "The pool behind this position is a Splash (full-range) pool.",
    rule: "A Splash pool spans the full price range, so there is no bounded range to model; the verdict model is defined for concentrated liquidity.",
    valid: "A position in a Whirlpool with bounded lower and upper ticks.",
  },
  VAULT_OWNED_POSITION: {
    rejected: "The position NFT is held by a pool vault or another program-controlled address.",
    rule: "Vault-owned NFT positions are excluded: read-only import verifies a position through NFT custody by a readable wallet.",
    valid: "A position NFT held directly by a wallet (the connected wallet, or the demo position's owner).",
  },
  POSITION_BUNDLE: {
    rejected: "This account is a PositionBundle, not a single position.",
    rule: "A bundle carries many bundled positions; LPVerdict prices one position per run.",
    valid: "A standard single Whirlpools position NFT.",
  },
  NON_TRANSFERABLE_POSITION: {
    rejected: "The position NFT is non-transferable (Token-2022 NonTransferable extension).",
    rule: "Read-only import verifies a position through NFT custody, which a non-transferable NFT does not expose.",
    valid: "A position NFT without the NonTransferable extension.",
  },
  UNSUPPORTED_TOKEN_EXTENSION: {
    rejected: "A pool token mint carries a Token-2022 extension LPVerdict cannot model (or a malformed one).",
    rule: "Extensions that alter transfer or balance semantics change the economics the model prices, so the fail-closed screen rejects them.",
    valid: "A pool whose token A and token B mints carry no unsupported extensions.",
  },
  OWNER_MISMATCH: {
    rejected: "The position NFT is not held by the wallet this run verified against.",
    rule: "The run reads a position through its verified owner (the connected wallet, or the demo position's owner as presumed fee payer); a custody mismatch is rejected.",
    valid: "A position NFT held by the wallet the run is made against.",
  },
};

export function ImportRejectionScreen({
  reason,
  onBackToInput,
}: {
  reason: ImportRejectionReason;
  onBackToInput: () => void;
}) {
  const copy = REJECTION_COPY[reason];
  return (
    <Alert data-slot="import-rejection-screen" className="border-tint-warning-label/40">
      <TriangleAlert className="text-tint-warning-label" />
      <AlertTitle className="text-tint-warning-label">
        Import rejected: <span className="font-mono">{reason}</span>
      </AlertTitle>
      <AlertDescription>
        <div className="flex flex-col gap-1.5">
          <p>
            <span className="font-medium text-emphasis">What was rejected: </span>
            {copy.rejected}
          </p>
          <p>
            <span className="font-medium text-emphasis">Protocol rule violated: </span>
            {copy.rule}
          </p>
          <p>
            <span className="font-medium text-emphasis">What a valid input looks like: </span>
            {copy.valid}
          </p>
        </div>
        <div className="mt-3">
          <Button
            variant="outline"
            size="sm"
            className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={onBackToInput}
          >
            <Undo2 aria-hidden="true" />
            Back to input
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
