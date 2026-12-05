import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  address,
  getBase64Encoder,
  getBase58Encoder,
  getMinimumBalanceForRentExemption,
} from "@solana/kit";
import {
  getPositionAddress,
  getWhirlpoolAddress,
  getPositionCodec,
  getWhirlpoolCodec,
} from "@orca-so/whirlpools-client";

import { RpcClient } from "@/providers/rpc";
import {
  feePayerPreflight,
  importPosition,
  parseMintAccount,
  REBALANCE_COMPUTE_UNIT_BUDGET,
  requiredLamports,
} from "@/pipeline/import";

// Literals the committed fixtures encode: byte-tagged deterministic addresses
// (see fixtures/rpc/import-*.json provenance) plus one real on-curve wallet.
const PINNED_PROGRAM = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const CONFIG = "2LecshUwdy9xi7meFgHtFJQNSKk4KdTrcpvaB56dP2NQ";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ZERO_ADDRESS = "11111111111111111111111111111111";
const MINT_A = "28kSYBCHM5u9ZbF1fSPaD1frXikjWCiLcuaMWZ8VH83S";
const MINT_B = "2CrPe9XoaK3gTuNpVKSnHUeJ31THvXarCHWhfQAj1M4y";
const REWARD_MINT = "2GxLk5FD339GeuX6sECuoMcXBTKv8dKcp7G5UkuzYcWW";
const REWARD_VAULT = "4UW6raQTs3JL9Pya3cpkuGjse8U4H6GKWykwFDT1Vy59";
const VAULT_A = "4LJCediDwMTaKeMkuxjasAdvjtxTf4riqEYYjHzvYHZF";
const VAULT_B = "4QQ9kc4LuCNxEXAfUnnAuRiycpY2Wj3n2NmxZDmX3s8N";
const WALLET = "4nzpibLmcoiA1TLtpiPUKcVeNdd66AwrWpyWWfcWteiv";
const POSITION_MINT_VALID = "3GaJ9PdK8A2ksifmERgKgVokXRAG397FAZzEbzDGx2K7";
const POSITION_MINT_VAULT = "3LgFFMyS5zx8naGv9QkkwhD9w85pF2H5t9SNTTHpmqxE";
const WHIRLPOOL = "AcitKE9K8yK6YmML8PaziuYbtJAoXC77af2GqPk25VMN";
const POSITION_ACCOUNT_VALID = "6VPVF2aGQSQUFe6NbhXyFEBgGUVGqcmUn38dnFUkFdSN";
const WHIRLPOOL_SQRT_PRICE = BigInt("18446744073709563960");

/** Decode a committed manifest's account blob back to bytes. */
function manifestAccount(file: string, addressKey: string) {
  const manifest = JSON.parse(readFileSync(path.resolve(import.meta.dirname, `../../fixtures/rpc/${file}`), "utf8")) as {
    accounts: Record<string, { slot: number; data: string; owner: string }[]>;
  };
  const frame = manifest.accounts[addressKey];
  if (frame === undefined) throw new Error(`no committed blob for ${addressKey} in ${file}`);
  return { data: getBase64Encoder().encode(frame[0].data), owner: frame[0].owner };
}

describe("fixtures/rpc/import-*.json — synthesized from literal layouts via SDK codecs", () => {
  it("whirlpool and position blobs re-encode byte-identically from literal layout values", () => {
    const whirlpoolBlob = getWhirlpoolCodec().encode({
      whirlpoolsConfig: address(CONFIG),
      whirlpoolBump: new Uint8Array([254]),
      tickSpacing: 64,
      feeTierIndexSeed: new Uint8Array([64, 0]), // == tickSpacing → fixed-fee pool
      feeRate: 3000, // hundredths of a basis point (0.3%)
      protocolFeeRate: 3333, // basis points
      liquidity: BigInt("123456789012345678"),
      sqrtPrice: WHIRLPOOL_SQRT_PRICE,
      tickCurrentIndex: 100,
      protocolFeeOwedA: BigInt(0),
      protocolFeeOwedB: BigInt(0),
      tokenMintA: address(MINT_A),
      tokenVaultA: address(VAULT_A),
      feeGrowthGlobalA: BigInt(1000000000),
      tokenMintB: address(MINT_B),
      tokenVaultB: address(VAULT_B),
      feeGrowthGlobalB: BigInt(2000000000),
      rewardLastUpdatedTimestamp: BigInt(1733500000),
      rewardInfos: [
        {
          mint: address(REWARD_MINT),
          vault: address(REWARD_VAULT),
          extension: new Uint8Array(32),
          emissionsPerSecondX64: BigInt(1) << BigInt(64),
          growthGlobalX64: BigInt(5),
        },
        { mint: address(ZERO_ADDRESS), vault: address(ZERO_ADDRESS), extension: new Uint8Array(32), emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
        { mint: address(ZERO_ADDRESS), vault: address(ZERO_ADDRESS), extension: new Uint8Array(32), emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
      ],
    });
    const committedWhirlpool = manifestAccount("import-valid.json", WHIRLPOOL);
    expect(committedWhirlpool.owner).toBe(PINNED_PROGRAM);
    expect(Buffer.from(committedWhirlpool.data).equals(Buffer.from(whirlpoolBlob))).toBe(true);

    const positionBlob = getPositionCodec().encode({
      whirlpool: address(WHIRLPOOL),
      positionMint: address(POSITION_MINT_VALID),
      liquidity: BigInt("987654321"),
      tickLowerIndex: -1280,
      tickUpperIndex: 1280,
      feeGrowthCheckpointA: BigInt(7),
      feeOwedA: BigInt(42),
      feeGrowthCheckpointB: BigInt(9),
      feeOwedB: BigInt(43),
      rewardInfos: [
        { growthInsideCheckpoint: BigInt(1), amountOwed: BigInt(0) },
        { growthInsideCheckpoint: BigInt(2), amountOwed: BigInt(0) },
        { growthInsideCheckpoint: BigInt(3), amountOwed: BigInt(0) },
      ],
    });
    const committedPosition = manifestAccount("import-valid.json", POSITION_ACCOUNT_VALID);
    expect(committedPosition.owner).toBe(PINNED_PROGRAM);
    expect(Buffer.from(committedPosition.data).equals(Buffer.from(positionBlob))).toBe(true);
  });

  it("derives the committed pool and position accounts with the SDK", async () => {
    expect((await getPositionAddress(address(POSITION_MINT_VALID)))[0]).toBe(POSITION_ACCOUNT_VALID);
    expect((await getWhirlpoolAddress(address(MINT_A), address(MINT_B), 64))[0]).toBe(WHIRLPOOL);
  });
});

describe("importPosition — fixture mode", () => {
  it("imports a valid in-range position with normalized state and fee-payer preflight", async () => {
    const rpc = RpcClient.fromEnv();
    const result = await importPosition(POSITION_MINT_VALID, { rpc, ownerWallet: WALLET });
    if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);

    const { position } = result;
    expect(position.position).toEqual({
      mint: POSITION_MINT_VALID,
      positionAccount: POSITION_ACCOUNT_VALID,
      owner: WALLET,
      lowerTick: -1280,
      upperTick: 1280,
      liquidityL: "987654321",
      feeOwedA: "42",
      feeOwedB: "43",
      openingTimeUtc: null,
    });
    expect(position.pool).toEqual({
      address: WHIRLPOOL,
      dexId: "orca",
      feeRateHundredthsBp: 3000,
      protocolFeeRateBp: 3333,
      tickSpacing: 64,
      sqrtPriceX64: WHIRLPOOL_SQRT_PRICE.toString(),
      currentTick: 100,
      liquidityPool: "123456789012345678",
      feeTierIndex: 64,
      isFixedFee: true,
      mints: {
        a: { address: MINT_A, decimals: 6, freezeAuthority: null },
        b: { address: MINT_B, decimals: 9, freezeAuthority: null },
      },
      lowerTick: -1280,
      upperTick: 1280,
    });
    expect(position.ownerSOLBalance).toBe(BigInt("5000000000"));
    expect(position.ownerWallet).toBe(WALLET);

    // §3.5 arithmetic on the fixture numbers: network 5000 (quoted), priority
    // = median(20000, 50000) µlamports/CU × budget ÷ 10^6 (µlamports → lamports),
    // rent from the kit rent formula over the position account size; × 1.1
    // multiplies the whole requirement.
    const priorityFeeLamports = (BigInt(35000) * BigInt(REBALANCE_COMPUTE_UNIT_BUDGET)) / BigInt(1000000);
    const rentLamports = getMinimumBalanceForRentExemption(BigInt(216));
    const expectedRequired = requiredLamports({
      networkFeeLamports: BigInt(5000),
      priorityFeeLamports,
      rentLamports,
    });
    expect(position.preflight).toEqual({
      owner: WALLET,
      required: expectedRequired,
      available: BigInt("5000000000"),
      ok: true,
    });
    expect(expectedRequired).toBe(BigInt(2654564));
  });

  it("rejects a vault-owned position with the typed reason", async () => {
    const rpc = RpcClient.fromEnv();
    const result = await importPosition(POSITION_MINT_VAULT, { rpc, ownerWallet: WALLET });
    expect(result).toEqual({ ok: false, reason: "VAULT_OWNED_POSITION" });
  });

  it("rejects a mint with no account at the derived Orca position PDA", async () => {
    const rpc = RpcClient.fromEnv();
    const strayMint = TOKEN_PROGRAM; // any address with no synthesized position account
    const result = await importPosition(strayMint, { rpc, ownerWallet: WALLET });
    expect(result).toEqual({ ok: false, reason: "NON_ORCA_POSITION" });
  });
});

describe("fee-payer preflight arithmetic (§3.5)", () => {
  it("multiplies the whole requirement by 1.1 and rounds up in integer lamports", () => {
    expect(requiredLamports({ networkFeeLamports: BigInt(5000), priorityFeeLamports: BigInt(1000), rentLamports: BigInt(1000000) })).toBe(
      BigInt(1106600),
    );
    // ceil(1 × 1.1) — the buffer never understates.
    expect(requiredLamports({ networkFeeLamports: BigInt(1), priorityFeeLamports: BigInt(0), rentLamports: BigInt(0) })).toBe(BigInt(2));
    expect(requiredLamports({ networkFeeLamports: BigInt(0), priorityFeeLamports: BigInt(0), rentLamports: BigInt(0) })).toBe(BigInt(0));
  });

  it("gates on the owner's recorded balance", async () => {
    const ok = await feePayerPreflight(RpcClient.fromEnv(), WALLET, BigInt("5000000000"));
    expect(ok).toEqual({ owner: WALLET, required: BigInt("5000000000"), available: BigInt("5000000000"), ok: true });

    const short = await feePayerPreflight(RpcClient.fromEnv(), WALLET, BigInt("5000000001"));
    expect(short.ok).toBe(false);
    expect(short.available).toBe(BigInt("5000000000"));
  });
});

describe("parseMintAccount — Token-2022 mint layout and extension TLV", () => {
  function baseMint(decimals: number, freezeAuthority: string | null): Uint8Array {
    const bytes = new Uint8Array(82);
    const view = new DataView(bytes.buffer);
    view.setUint32(36, 1000000, true); // supply
    bytes[44] = decimals;
    bytes[45] = 1; // initialized
    if (freezeAuthority !== null) {
      view.setUint32(46, 1, true);
      bytes.set(getBase58Encoder().encode(freezeAuthority), 50);
    }
    return bytes;
  }

  /** Base mint + TLV frames `[type u8][len u16 LE][data]` + the AccountType terminator. */
  function withExtensions(bytes: Uint8Array, entries: [type: number, data?: Uint8Array][]): Uint8Array {
    const total = entries.reduce((sum, [, data]) => sum + 3 + (data?.length ?? 0), 0);
    const out = new Uint8Array(bytes.length + total + 1);
    out.set(bytes, 0);
    let at = bytes.length;
    for (const [type, data] of entries) {
      const length = data?.length ?? 0;
      out[at] = type;
      new DataView(out.buffer).setUint16(at + 1, length, true);
      if (data !== undefined) out.set(data, at + 3);
      at += 3 + length;
    }
    out[out.length - 1] = 3; // AccountType: Mint
    return out;
  }

  it("parses decimals and an absent freeze authority from the base layout", () => {
    const parsed = parseMintAccount(baseMint(6, null));
    expect(parsed.decimals).toBe(6);
    expect(parsed.freezeAuthority).toBeNull();
    expect(parsed.extensions).toEqual([]);
  });

  it("parses a present freeze authority", () => {
    const parsed = parseMintAccount(baseMint(9, VAULT_A));
    expect(parsed.freezeAuthority).toBe(VAULT_A);
  });

  it("reads extension TLVs including the trailing account type byte", () => {
    const parsed = parseMintAccount(withExtensions(baseMint(6, null), [[7]])); // 7 = NonTransferable
    expect(parsed.extensions).toEqual(["NonTransferable"]);
  });

  it("maps extension types to SPL names and flags malformed framing fail-closed", () => {
    const transferFee = new Uint8Array(12);
    const bytes = withExtensions(baseMint(6, null), [[1, transferFee], [99]]); // 99 = unknown type
    const parsed = parseMintAccount(bytes);
    expect(parsed.extensions).toContain("TransferFeeConfig");
    expect(parsed.extensions).toContain("unknown-99");
  });

  it("rejects a mint account that is too short", () => {
    expect(() => parseMintAccount(new Uint8Array(81))).toThrow();
  });
});
