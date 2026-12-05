import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { address, getBase58Decoder, getBase58Encoder, type Address } from "@solana/kit";
import {
  getPositionAddress,
  getPositionCodec,
  getTickArrayAddress,
  getTickArrayCodec,
  getWhirlpoolAddress,
  getWhirlpoolCodec,
  type PositionArgs,
  type TickArrayArgs,
  type WhirlpoolArgs,
} from "@orca-so/whirlpools-client";
import { _TICK_ARRAY_SIZE, getTickArrayStartTickIndex, tickIndexToSqrtPrice } from "@orca-so/whirlpools-core";

import { hashScope } from "@/lib/hash";
import { loadPolicy } from "@/econ/policy";
import { RpcClient, type AccountData } from "@/providers/rpc";
import { takeSnapshot, type SnapshotDeps, type SnapshotTarget } from "@/pipeline/snapshot";

/* ───────────────── deterministic literals (byte-tagged, never signed) ───────────────── */

const PINNED_PROGRAM = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ZERO_ADDRESS = "11111111111111111111111111111111";

/** 32 deterministic bytes with the seed in slot 0, base58-encoded (off-curve, never signed). */
function literalAddress(seed: number): string {
  const bytes = new Uint8Array(32);
  bytes[0] = seed;
  bytes[31] = (seed + 1) & 0xff;
  return getBase58Decoder().decode(bytes);
}

const CONFIG = literalAddress(10);
const MINT_A = literalAddress(1);
const MINT_B = literalAddress(2);
const VAULT_A = literalAddress(7);
const VAULT_B = literalAddress(8);
const REWARD_MINT_0 = literalAddress(3);
const REWARD_MINT_1 = literalAddress(4);
const REWARD_VAULT_0 = literalAddress(5);
const REWARD_VAULT_1 = literalAddress(6);
const MINT_AUTHORITY = literalAddress(20);
const OWNER = literalAddress(9);

const POOL: Address = (
  await getWhirlpoolAddress(address(MINT_A), address(MINT_B), 64, {
    programId: address(PINNED_PROGRAM),
    configAddress: address(CONFIG),
  })
)[0];
const POSITION_MINT = literalAddress(11);
const POSITION_ACCOUNT: Address = (await getPositionAddress(address(POSITION_MINT)))[0];

const TICK_SPACING = 64;
const LOWER_TICK = -1280;
const UPPER_TICK = 1280;
const CURRENT_TICK = 100;
const TICK_ARRAY_STARTS = [
  ...new Set<number>([
    getTickArrayStartTickIndex(LOWER_TICK, TICK_SPACING),
    getTickArrayStartTickIndex(UPPER_TICK, TICK_SPACING),
    getTickArrayStartTickIndex(CURRENT_TICK, TICK_SPACING),
  ]),
].sort((a, b) => a - b);
const TICK_ARRAY_ADDRESSES: string[] = await Promise.all(
  TICK_ARRAY_STARTS.map(async (start) => (await getTickArrayAddress(POOL, start, address(PINNED_PROGRAM)))[0]),
);

const BASE_SQRT_PRICE_X64 = tickIndexToSqrtPrice(CURRENT_TICK);

/** sqrtPriceX64 whose |Δln P| against the base equals `deltaLnP`. */
function driftedX64(deltaLnP: number): bigint {
  return BigInt(Math.floor(Number(BASE_SQRT_PRICE_X64) * Math.exp(deltaLnP / 2)));
}

/* ───────────────── synthesized account blobs (SDK codecs over literal layouts) ───────────────── */

function poolDefaults(): WhirlpoolArgs {
  return {
    whirlpoolsConfig: address(CONFIG),
    whirlpoolBump: new Uint8Array([254]),
    tickSpacing: TICK_SPACING,
    feeTierIndexSeed: new Uint8Array([TICK_SPACING, 0]), // == tickSpacing → fixed-fee pool
    feeRate: 3000, // hundredths of a basis point
    protocolFeeRate: 3333, // basis points
    liquidity: BigInt("1000000"),
    sqrtPrice: BASE_SQRT_PRICE_X64,
    tickCurrentIndex: CURRENT_TICK,
    protocolFeeOwedA: BigInt(0),
    protocolFeeOwedB: BigInt(0),
    tokenMintA: address(MINT_A),
    tokenVaultA: address(VAULT_A),
    feeGrowthGlobalA: BigInt(1000),
    tokenMintB: address(MINT_B),
    tokenVaultB: address(VAULT_B),
    feeGrowthGlobalB: BigInt(2000),
    rewardLastUpdatedTimestamp: BigInt(1733500000),
    rewardInfos: [
      { mint: address(ZERO_ADDRESS), vault: address(ZERO_ADDRESS), extension: new Uint8Array(32), emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
      { mint: address(ZERO_ADDRESS), vault: address(ZERO_ADDRESS), extension: new Uint8Array(32), emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
      { mint: address(ZERO_ADDRESS), vault: address(ZERO_ADDRESS), extension: new Uint8Array(32), emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
    ],
  };
}

function poolBlob(overrides: Partial<WhirlpoolArgs> = {}): Uint8Array {
  return Uint8Array.from(getWhirlpoolCodec().encode({ ...poolDefaults(), ...overrides }));
}

function positionBlob(): Uint8Array {
  const args: PositionArgs = {
    whirlpool: POOL,
    positionMint: address(POSITION_MINT),
    liquidity: BigInt("100000"),
    tickLowerIndex: LOWER_TICK,
    tickUpperIndex: UPPER_TICK,
    feeGrowthCheckpointA: BigInt(7),
    feeOwedA: BigInt(42),
    feeGrowthCheckpointB: BigInt(9),
    feeOwedB: BigInt(43),
    rewardInfos: [
      { growthInsideCheckpoint: BigInt(1), amountOwed: BigInt(0) },
      { growthInsideCheckpoint: BigInt(2), amountOwed: BigInt(0) },
      { growthInsideCheckpoint: BigInt(3), amountOwed: BigInt(0) },
    ],
  };
  return Uint8Array.from(getPositionCodec().encode(args));
}

/** SPL base mint layout: authority option[0..4] authority[4..36] supply[36..44] decimals[44] init[45] freeze option[46..50] freeze[50..82]. */
function mintBlob(decimals: number): Uint8Array {
  const blob = new Uint8Array(82);
  const view = new DataView(blob.buffer);
  view.setUint32(0, 1, true); // mint authority: Some
  blob.set(getBase58Encoder().encode(MINT_AUTHORITY), 4);
  view.setBigUint64(36, BigInt(1000000), true); // supply
  blob[44] = decimals;
  blob[45] = 1; // initialized
  view.setUint32(46, 0, true); // freeze authority: None
  return blob;
}

/** SPL token account: mint[32] owner[32] amount u64 LE at offset 64; everything else zeroed. */
function tokenAccountBlob(mint: string, owner: string, amount: bigint): Uint8Array {
  const blob = new Uint8Array(165);
  blob.set(getBase58Encoder().encode(mint), 0);
  blob.set(getBase58Encoder().encode(owner), 32);
  new DataView(blob.buffer).setBigUint64(64, amount, true);
  return blob;
}

function tickArrayBlob(startTickIndex: number, initializedTickIndexes: number[]): Uint8Array {
  const ticks: TickArrayArgs["ticks"] = Array.from({ length: _TICK_ARRAY_SIZE() }, (_, i) => {
    const tickIndex = startTickIndex + i * TICK_SPACING;
    return {
      initialized: initializedTickIndexes.includes(tickIndex),
      liquidityNet: BigInt("100000"),
      liquidityGross: BigInt("200000"),
      feeGrowthOutsideA: BigInt(0),
      feeGrowthOutsideB: BigInt(0),
      rewardGrowthsOutside: [BigInt(0), BigInt(0), BigInt(0)],
    };
  });
  return Uint8Array.from(getTickArrayCodec().encode({ startTickIndex, ticks, whirlpool: POOL }));
}

const withTwoActiveRewards: Partial<WhirlpoolArgs> = {
  rewardInfos: [
    {
      mint: address(REWARD_MINT_0),
      vault: address(REWARD_VAULT_0),
      extension: new Uint8Array(32),
      emissionsPerSecondX64: BigInt(1) << BigInt(64),
      growthGlobalX64: BigInt(5),
    },
    {
      mint: address(REWARD_MINT_1),
      vault: address(REWARD_VAULT_1),
      extension: new Uint8Array(32),
      emissionsPerSecondX64: BigInt(2) << BigInt(64),
      growthGlobalX64: BigInt(7),
    },
    { mint: address(ZERO_ADDRESS), vault: address(ZERO_ADDRESS), extension: new Uint8Array(32), emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
  ],
};

/* ───────────────── fake RPC: scripted finalized slots, read slots and account frames ───────────────── */

interface RecordedRead {
  slot: number;
  addresses: string[];
}

/**
 * The freshness gate is the REAL §5 rule: a fixture-mode client (never
 * fetched) supplies `assertSlotFresh` with the ratified `slotLagMax`.
 */
const freshnessGate = new RpcClient("", [], { fixtureDir: mkdtempSync(path.join(tmpdir(), "lpverdict-snapshot-test-")) });
afterAll(() => rmSync(freshnessGateFixtureDir(), { recursive: true, force: true }));
function freshnessGateFixtureDir(): string {
  return path.join(tmpdir(), "lpverdict-snapshot-test-");
}

class FakeRpc {
  readonly reads: RecordedRead[] = [];
  private readonly finalized: number[];
  private readonly slots: number[];
  private readonly accounts: Map<string, (Uint8Array | null)[]>;
  private finalizedCursor = 0;
  private slotCursor = 0;
  private readonly accountCursors = new Map<string, number>();

  constructor(scripts: {
    finalized: number[];
    slots: number[];
    accounts?: Record<string, (Uint8Array | null)[]>;
  }) {
    this.finalized = scripts.finalized;
    this.slots = scripts.slots;
    this.accounts = new Map(Object.entries(scripts.accounts ?? {}));
  }

  async getSlotFinalized(): Promise<number> {
    return this.finalized[Math.min(this.finalizedCursor++, this.finalized.length - 1)];
  }

  async getMultipleAccountsSameSlot(addresses: string[]) {
    const slot = this.slots[Math.min(this.slotCursor++, this.slots.length - 1)];
    this.reads.push({ slot, addresses: [...addresses] });
    const accounts = addresses.map((addr): AccountData | null => {
      const frames = this.accounts.get(addr);
      if (frames === undefined) return null;
      const cursor = this.accountCursors.get(addr) ?? 0;
      this.accountCursors.set(addr, cursor + 1);
      const frame = frames[Math.min(cursor, frames.length - 1)];
      if (frame === null) return null;
      const owner = addr === VAULT_A || addr === VAULT_B ? TOKEN_PROGRAM : addr.startsWith(TOKEN_PROGRAM.slice(0, 4)) ? TOKEN_PROGRAM : PINNED_PROGRAM;
      return { data: frame, owner };
    });
    return { slot, accounts };
  }

  assertSlotFresh(finalizedSlot: number, accountContextSlot: number): void {
    freshnessGate.assertSlotFresh(finalizedSlot, accountContextSlot);
  }
}

/** Stable single-frame scripts: fresh slots, one pass of account data. */
function stableScripts(accounts: Record<string, (Uint8Array | null)[]> = {}): {
  finalized: number[];
  slots: number[];
  accounts: Record<string, (Uint8Array | null)[]>;
} {
  return {
    finalized: [102],
    slots: [100],
    accounts: {
      [POSITION_ACCOUNT]: [positionBlob()],
      [POOL]: [poolBlob()],
      [MINT_A]: [mintBlob(9)],
      [MINT_B]: [mintBlob(6)],
      [TICK_ARRAY_ADDRESSES[0]]: [tickArrayBlob(TICK_ARRAY_STARTS[0], [LOWER_TICK])],
      [TICK_ARRAY_ADDRESSES[1]]: [tickArrayBlob(TICK_ARRAY_STARTS[1], [UPPER_TICK])],
      ...accounts,
    },
  };
}

function scriptedClock(...values: string[]): () => string {
  let cursor = 0;
  return () => values[Math.min(cursor++, values.length - 1)];
}

const NOW = "2026-12-05T00:00:00.000Z";

const TARGET: SnapshotTarget = {
  poolAddress: POOL,
  positionMint: POSITION_MINT,
  owner: OWNER,
};

function depsWith(rpc: FakeRpc, nowUtc?: () => string): SnapshotDeps {
  return nowUtc === undefined ? { rpc } : { rpc, nowUtc };
}

const defaultTicks = [
  {
    address: TICK_ARRAY_ADDRESSES[0],
    startTickIndex: TICK_ARRAY_STARTS[0],
    ticks: expect.any(Array),
  },
  {
    address: TICK_ARRAY_ADDRESSES[1],
    startTickIndex: TICK_ARRAY_STARTS[1],
    ticks: expect.any(Array),
  },
];

describe("takeSnapshot — §5 bounded consistency loop", () => {
  it("material drift on attempts 1–2 and 3 exhausts to SNAPSHOT_UNSTABLE", async () => {
    const rpc = new FakeRpc({
      ...stableScripts(),
      accounts: {
        ...stableScripts().accounts,
        [POOL]: [poolBlob(), poolBlob({ sqrtPrice: driftedX64(0.0012) }), poolBlob({ sqrtPrice: driftedX64(0.0024) })],
      },
    });
    const result = await takeSnapshot(depsWith(rpc, () => NOW), TARGET);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("SNAPSHOT_UNSTABLE");
      expect(result.failure.measured).toContain("price_drift");
    }
    // Three attempt-passes, each a pool read plus the reward/tick join read.
    expect(rpc.reads.length).toBe(6);
  });

  it("attempts 1–2 drift, attempt 3 clean → ok from the final pass", async () => {
    const drifted = driftedX64(0.0012);
    const rpc = new FakeRpc({
      ...stableScripts(),
      accounts: {
        ...stableScripts().accounts,
        [POOL]: [poolBlob(), poolBlob({ sqrtPrice: drifted }), poolBlob({ sqrtPrice: drifted })],
      },
    });
    const result = await takeSnapshot(depsWith(rpc, () => NOW), TARGET);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.snapshot.chainSlot).toBe(100);
      expect(result.snapshot.pool.sqrtPriceX64).toBe(drifted.toString());
      expect(rpc.reads.length).toBe(6);
    }
  });

  it("normalized snapshot carries the decoded pool, position, ticks and no rewards", async () => {
    const rpc = new FakeRpc(stableScripts());
    const result = await takeSnapshot(depsWith(rpc, () => NOW), TARGET);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok snapshot");
    const snapshot = result.snapshot;
    expect(snapshot.pool).toMatchObject({
      address: POOL,
      dexId: "orca",
      feeRateHundredthsBp: 3000,
      protocolFeeRateBp: 3333,
      tickSpacing: 64,
      currentTick: CURRENT_TICK,
      liquidityPool: "1000000",
      feeTierIndex: 64,
      isFixedFee: true,
    });
    expect(snapshot.pool.mints.a).toMatchObject({ address: MINT_A, decimals: 9, freezeAuthority: null });
    expect(snapshot.pool.mints.b).toMatchObject({ address: MINT_B, decimals: 6, freezeAuthority: null });
    expect(snapshot.position).toMatchObject({
      mint: POSITION_MINT,
      positionAccount: POSITION_ACCOUNT,
      owner: OWNER,
      lowerTick: LOWER_TICK,
      upperTick: UPPER_TICK,
      liquidityL: "100000",
      feeOwedA: "42",
      feeOwedB: "43",
      openingTimeUtc: null,
    });
    expect(snapshot.rewards).toEqual([]);
    expect(snapshot.ticks).toEqual(defaultTicks);
    // The position's lower tick sits inside the first array, initialized.
    const lowerEntry = snapshot.ticks[0].ticks[(LOWER_TICK - TICK_ARRAY_STARTS[0]) / TICK_SPACING];
    expect(lowerEntry).toMatchObject({ tickIndex: LOWER_TICK, initialized: true, liquidityNet: "100000" });
    expect(snapshot.chainSlot).toBe(100);
    expect(snapshot.dataAsOf).toBe(NOW);
    expect(snapshot.usdAsOf).toBe(NOW);
  });

  it("a slot-lag violation consumes the attempt, then the loop recovers", async () => {
    const rpc = new FakeRpc({ ...stableScripts(), finalized: [103, 102, 102] });
    const result = await takeSnapshot(depsWith(rpc, () => NOW), TARGET);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.snapshot.chainSlot).toBe(100);
    // The stale attempt died at its pool read; two full passes follow it.
    expect(rpc.reads.length).toBe(5);
  });

  it("persistent slot lag exhausts to SNAPSHOT_UNSTABLE", async () => {
    const rpc = new FakeRpc({ ...stableScripts(), finalized: [103] });
    const result = await takeSnapshot(depsWith(rpc, () => NOW), TARGET);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("SNAPSHOT_UNSTABLE");
      expect(result.failure.measured).toContain("slot lag 3 exceeds slotLagMax 2");
      expect(result.failure.measured).toContain("after 3 attempt(s)");
    }
    // Every attempt died at its first freshness check.
    expect(rpc.reads.length).toBe(3);
  });

  it("a pool with two active reward infos joins mints and vaults at the same slot", async () => {
    const rpc = new FakeRpc(
      stableScripts({
        [POOL]: [poolBlob(withTwoActiveRewards)],
        [REWARD_MINT_0]: [mintBlob(6)],
        [REWARD_MINT_1]: [mintBlob(8)],
        [REWARD_VAULT_0]: [tokenAccountBlob(REWARD_MINT_0, POOL, BigInt("123456"))],
        [REWARD_VAULT_1]: [tokenAccountBlob(REWARD_MINT_1, POOL, BigInt("777"))],
      }),
    );
    const result = await takeSnapshot(depsWith(rpc, () => NOW), TARGET);
    expect(result.ok).toBe(true);
    // Identical frames are consistent on the second pass: two passes, four
    // reads. Each pass: head read [position, pool], then the join read
    // carries both reward mints and both reward vaults next to the pool
    // mints and ticks, all at the head read's slot.
    expect(rpc.reads.length).toBe(4);
    expect(rpc.reads[0].addresses).toEqual([POSITION_ACCOUNT, POOL]);
    for (let pass = 0; pass < 2; pass++) {
      const head = rpc.reads[pass * 2];
      const join = rpc.reads[pass * 2 + 1];
      expect(join.slot).toBe(head.slot);
      for (const joined of [MINT_A, MINT_B, REWARD_MINT_0, REWARD_VAULT_0, REWARD_MINT_1, REWARD_VAULT_1, ...TICK_ARRAY_ADDRESSES]) {
        expect(join.addresses).toContain(joined);
      }
    }
    if (!result.ok) throw new Error("expected ok snapshot");
    expect(result.snapshot.rewards).toEqual([
      {
        mint: REWARD_MINT_0,
        decimals: 6,
        emissionsPerSecondX64: (BigInt(1) << BigInt(64)).toString(),
        vaultBalanceRaw: "123456",
      },
      {
        mint: REWARD_MINT_1,
        decimals: 8,
        emissionsPerSecondX64: (BigInt(2) << BigInt(64)).toString(),
        vaultBalanceRaw: "777",
      },
    ]);
  });

  it("a reward join read at a different slot never enters the snapshot", async () => {
    const rpc = new FakeRpc({
      ...stableScripts({ [POOL]: [poolBlob(withTwoActiveRewards)] }),
      // Six frames: every attempt reads its pool at 100 and its join at 101
      // (the script repeats its last frame, so all six are spelled out).
      slots: [100, 101, 100, 101, 100, 101],
    });
    const result = await takeSnapshot(depsWith(rpc, () => NOW), TARGET);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("SNAPSHOT_UNSTABLE");
      expect(result.failure.measured).toContain("reward join read slot 101 differs from pool read slot 100");
    }
    expect(rpc.reads.length).toBe(6);
  });

  it("a required tick array that is missing fails with tick_state_unsupported, immediately", async () => {
    const rpc = new FakeRpc(
      stableScripts({
        [TICK_ARRAY_ADDRESSES[0]]: [null],
      }),
    );
    const result = await takeSnapshot(depsWith(rpc, () => NOW), TARGET);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe("SNAPSHOT_UNSTABLE");
      expect(result.failure.measured).toContain("tick_state_unsupported");
      expect(result.failure.measured).toContain(TICK_ARRAY_ADDRESSES[0]);
    }
    // Terminal at the first pass's join read — no retry over missing state.
    expect(rpc.reads.length).toBe(2);
  });

  it("snapshotId covers exactly positionMint, chainSlot and dataAsOfUtc", async () => {
    const first = await takeSnapshot(depsWith(new FakeRpc(stableScripts()), () => NOW), TARGET);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("expected ok snapshot");
    expect(first.snapshot.snapshotId).toBe(
      hashScope({ positionMint: POSITION_MINT, chainSlot: 100, dataAsOfUtc: NOW }),
    );

    // computedAt is NOT an id input: a later computation instant with the same
    // three inputs reproduces the id bit-identically.
    const LATER = "2026-12-05T00:05:00.000Z";
    const second = await takeSnapshot(depsWith(new FakeRpc(stableScripts()), scriptedClock(NOW, NOW, LATER)), TARGET);
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("expected ok snapshot");
    expect(second.snapshot.computedAt).toBe(LATER);
    expect(second.snapshot.snapshotId).toBe(first.snapshot.snapshotId);

    // A new chainSlot is one of the three inputs: it yields a new id.
    const third = await takeSnapshot(
      depsWith(new FakeRpc({ ...stableScripts(), slots: [101] }), () => NOW),
      TARGET,
    );
    expect(third.ok).toBe(true);
    if (!third.ok) throw new Error("expected ok snapshot");
    expect(third.snapshot.chainSlot).toBe(101);
    expect(third.snapshot.snapshotId).not.toBe(first.snapshot.snapshotId);
    expect(third.snapshot.snapshotId).toBe(
      hashScope({ positionMint: POSITION_MINT, chainSlot: 101, dataAsOfUtc: NOW }),
    );
  });

  it("loop bounds come from the ratified policy", () => {
    expect(loadPolicy().snapshotMaxAttempts).toBe(3);
    expect(loadPolicy().snapshotWindowSeconds).toBe(90);
  });
});
