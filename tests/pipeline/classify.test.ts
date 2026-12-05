import { describe, expect, it } from "vitest";

import {
  classifyImportState,
  type DecodedPositionState,
} from "@/pipeline/classify";

const PINNED_PROGRAM = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const FOREIGN_PROGRAM = "6Tk1f7t3ZkKDDVjk9sWXXjwxRuTCwfeMXeGu2otMPCJ1";
const WALLET = "4nzpibLmcoiA1TLtpiPUKcVeNdd66AwrWpyWWfcWteiv";
const OTHER_WALLET = "G88hp1YFL7fM3hZdG4AyEk42kwavyAzft9C67aAstkhZ";
const MINT_A = "28kSYBCHM5u9ZbF1fSPaD1frXikjWCiLcuaMWZ8VH83S";
const MINT_B = "2CrPe9XoaK3gTuNpVKSnHUeJ31THvXarCHWhfQAj1M4y";

/** The clean wallet-held, in-range, fixed-fee state every rejection row mutates. */
function validState(overrides: Partial<DecodedPositionState> = {}): DecodedPositionState {
  return {
    programOwner: PINNED_PROGRAM,
    poolProgramOwner: PINNED_PROGRAM,
    feeTierIndex: 64,
    tickSpacing: 64,
    lowerTick: -1280,
    upperTick: 1280,
    nftOwner: WALLET,
    nftOwnerIsUser: true,
    bundleLayout: false,
    transferable: true,
    unsupportedExtensions: [],
    mints: {
      a: { address: MINT_A, decimals: 6, freezeAuthority: null },
      b: { address: MINT_B, decimals: 9, freezeAuthority: null },
    },
    ...overrides,
  };
}

describe("classifyImportState — SPEC-BE §8.1 class (i)", () => {
  it("accepts the valid wallet-held in-range fixed-fee state", () => {
    expect(classifyImportState(validState(), WALLET)).toBeNull();
  });

  it("accepts the valid state without an expected owner (demo path)", () => {
    expect(classifyImportState(validState())).toBeNull();
  });

  it("rejects a position account owned by a foreign program", () => {
    expect(classifyImportState(validState({ programOwner: FOREIGN_PROGRAM }), WALLET)).toBe(
      "NON_ORCA_POSITION",
    );
  });

  it("rejects a whirlpool account owned by a foreign program (other protocol)", () => {
    expect(classifyImportState(validState({ poolProgramOwner: FOREIGN_PROGRAM }), WALLET)).toBe(
      "NON_ORCA_PROTOCOL",
    );
  });

  it("rejects an adaptive-fee pool", () => {
    expect(classifyImportState(validState({ feeTierIndex: 100, tickSpacing: 64 }), WALLET)).toBe(
      "ADAPTIVE_FEE_POOL",
    );
  });

  it("rejects Splash full-range positions (tick spacing 32896)", () => {
    expect(
      classifyImportState(
        validState({ tickSpacing: 32896, feeTierIndex: 32896, lowerTick: -427648, upperTick: 427648 }),
        WALLET,
      ),
    ).toBe("SPLASH_FULL_RANGE_POOL");
  });

  it("rejects a full-range position on a regular pool", () => {
    expect(
      classifyImportState(validState({ lowerTick: -443584, upperTick: 443584 }), WALLET),
    ).toBe("SPLASH_FULL_RANGE_POOL");
  });

  it("rejects a vault/program-owned position NFT", () => {
    expect(classifyImportState(validState({ nftOwnerIsUser: false }), WALLET)).toBe(
      "VAULT_OWNED_POSITION",
    );
  });

  it("rejects a PositionBundle layout", () => {
    expect(classifyImportState(validState({ bundleLayout: true }), WALLET)).toBe(
      "POSITION_BUNDLE",
    );
  });

  it("rejects a non-transferable position NFT", () => {
    expect(classifyImportState(validState({ transferable: false }), WALLET)).toBe(
      "NON_TRANSFERABLE_POSITION",
    );
  });

  it("rejects unsupported Token-2022 extensions on the mints", () => {
    expect(
      classifyImportState(validState({ unsupportedExtensions: ["TransferFeeConfig"] }), WALLET),
    ).toBe("UNSUPPORTED_TOKEN_EXTENSION");
  });

  it("rejects malformed extension framing surfaced by the parser (fail-closed)", () => {
    expect(classifyImportState(validState({ unsupportedExtensions: ["malformed"] }), WALLET)).toBe(
      "UNSUPPORTED_TOKEN_EXTENSION",
    );
  });

  it("rejects an NFT owner that differs from the supplied wallet", () => {
    expect(classifyImportState(validState(), OTHER_WALLET)).toBe("OWNER_MISMATCH");
  });

  it("never reports OWNER_MISMATCH when no wallet is supplied", () => {
    expect(classifyImportState(validState())).toBeNull();
  });

  it("reports the earliest rejection in the plan's class-(i) order", () => {
    // Program-owner screening precedes adaptive-fee detection.
    expect(
      classifyImportState(validState({ programOwner: FOREIGN_PROGRAM, feeTierIndex: 100 }), WALLET),
    ).toBe("NON_ORCA_POSITION");
    // Adaptive-fee precedes Splash/full-range.
    expect(
      classifyImportState(
        validState({ feeTierIndex: 100, lowerTick: -443584, upperTick: 443584 }),
        WALLET,
      ),
    ).toBe("ADAPTIVE_FEE_POOL");
    // Vault-owned precedes PositionBundle.
    expect(
      classifyImportState(validState({ nftOwnerIsUser: false, bundleLayout: true }), WALLET),
    ).toBe("VAULT_OWNED_POSITION");
    // Non-transferable precedes unsupported extensions.
    expect(
      classifyImportState(
        validState({ transferable: false, unsupportedExtensions: ["TransferFeeConfig"] }),
        WALLET,
      ),
    ).toBe("NON_TRANSFERABLE_POSITION");
    // The owner check runs last: a mismatch is only reported on an otherwise valid state.
    expect(classifyImportState(validState({ transferable: false }), OTHER_WALLET)).toBe(
      "NON_TRANSFERABLE_POSITION",
    );
  });

  it("cross-checks adaptive detection: feeTierIndex === tickSpacing is fixed-fee, any inequality is adaptive (§10.2)", () => {
    expect(classifyImportState(validState({ feeTierIndex: 64, tickSpacing: 64 }), WALLET)).toBeNull();
    expect(classifyImportState(validState({ feeTierIndex: 65, tickSpacing: 64 }), WALLET)).toBe(
      "ADAPTIVE_FEE_POOL",
    );
    expect(classifyImportState(validState({ feeTierIndex: 64, tickSpacing: 128 }), WALLET)).toBe(
      "ADAPTIVE_FEE_POOL",
    );
  });
});
