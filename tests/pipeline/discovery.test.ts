import { describe, expect, it, vi } from "vitest";

import {
  deterministicCandidate,
  rankPools,
  selectPosition,
  type DiscoveredPosition,
  type DiscoveryDeps,
  type PoolRanking,
} from "@/pipeline/discovery";

/* Deterministic fixture addresses: lexicographic order follows the leading
 * letter, which is all the pure ranking/selection logic reads. */
const POOL_A = "Aq5wpPZsXqzB9fYmXvC2rQhctLJs7KxSnNxLxYrgxf7W";
const POOL_B = "Bq5wpPZsXqzB9fYmXvC2rQhctLJs7KxSnNxLxYrgxf7W";
const POOL_C = "Cq5wpPZsXqzB9fYmXvC2rQhctLJs7KxSnNxLxYrgxf7W";
const POOL_Z = "Zq5wpPZsXqzB9fYmXvC2rQhctLJs7KxSnNxLxYrgxf7W";
const MINT_LOW = "MaYowbSEQxR4JzmJQqSvHXNpwVPZLnPgS9c8jNyYgtfN";
const MINT_HIGH = "MzYowbSEQxR4JzmJQqSvHXNpwVPZLnPgS9c8jNyYgtfN";

function pool(overrides: Partial<PoolRanking> = {}): PoolRanking {
  return {
    poolAddress: POOL_A,
    volume7dB: "1000",
    feeTierIndex: 64,
    tickSpacing: 64,
    cgTracked: true,
    ...overrides,
  };
}

function position(overrides: Partial<DiscoveredPosition> = {}): DiscoveredPosition {
  return {
    positionMint: MINT_LOW,
    positionAccount: "PaYowbSEQxR4JzmJQqSvHXNpwVPZLnPgS9c8jNyYgtfN",
    liquidityL: BigInt(100),
    activeShare: "0.001100",
    inRange: true,
    vaultOwned: false,
    transferable: true,
    unsupportedExtensions: [],
    ...overrides,
  };
}

/** DiscoveryDeps fake driven by plain lookup tables — no network, no RPC. */
function fakeDeps(
  pools: PoolRanking[],
  mintsByPool: Record<string, string[]> = {},
  positions: Record<string, DiscoveredPosition> = {},
): DiscoveryDeps {
  return {
    candidatePools: vi.fn(async () => pools),
    positionMints: vi.fn(async (poolAddress: string) => mintsByPool[poolAddress] ?? []),
    readPosition: vi.fn(async (_pool: PoolRanking, mint: string) => positions[mint] ?? null),
  };
}

describe("rankPools — SPEC-BE §2.1", () => {
  it("ranks by seven-day volume descending, ties by pool address lexicographic", () => {
    const ranked = rankPools([
      pool({ poolAddress: POOL_B, volume7dB: "900" }),
      pool({ poolAddress: POOL_A, volume7dB: "900" }),
      pool({ poolAddress: POOL_C, volume7dB: "1000" }),
    ]);
    expect(ranked.map((p) => p.poolAddress)).toEqual([POOL_C, POOL_A, POOL_B]);
  });

  it("sorts an adaptive-fee pool last and marks it ADAPTIVE_FEE_POOL", () => {
    const adaptive = pool({
      poolAddress: POOL_Z,
      volume7dB: "5000",
      feeTierIndex: 5,
      tickSpacing: 64,
    });
    const ranked = rankPools([adaptive, pool({ poolAddress: POOL_A, volume7dB: "10" })]);
    expect(ranked.map((p) => p.poolAddress)).toEqual([POOL_A, POOL_Z]);
    expect(ranked[1].rejectedReason).toBe("ADAPTIVE_FEE_POOL");
  });

  it("sorts non-tracked pools last even at higher volume", () => {
    const untracked = pool({ poolAddress: POOL_Z, volume7dB: "5000", cgTracked: false });
    const ranked = rankPools([untracked, pool({ poolAddress: POOL_A, volume7dB: "10" })]);
    expect(ranked.map((p) => p.poolAddress)).toEqual([POOL_A, POOL_Z]);
    // The receipt's frozen DiscoveryRecord reason enum has no tracking value;
    // the honest trail records "not_cg_tracked" as a free string instead.
    expect(ranked[1].rejectedReason).toBeUndefined();
  });

  it("keeps a caller-supplied rejection reason and sorts that pool last", () => {
    const splash = pool({
      poolAddress: POOL_Z,
      volume7dB: "5000",
      rejectedReason: "SPLASH_FULL_RANGE_POOL",
    });
    const ranked = rankPools([splash, pool({ poolAddress: POOL_A, volume7dB: "10" })]);
    expect(ranked.map((p) => p.poolAddress)).toEqual([POOL_A, POOL_Z]);
    expect(ranked[1].rejectedReason).toBe("SPLASH_FULL_RANGE_POOL");
  });
});

describe("selectPosition — SPEC-BE §2.2", () => {
  it("breaks a liquidity tie by lexicographic position mint", () => {
    const picked = selectPosition([
      position({ positionMint: MINT_HIGH, liquidityL: BigInt(100) }),
      position({ positionMint: MINT_LOW, liquidityL: BigInt(100) }),
    ]);
    expect(picked?.positionMint).toBe(MINT_LOW);
  });

  it("excludes vault-owned positions before ranking", () => {
    const picked = selectPosition([
      position({ positionMint: MINT_HIGH, liquidityL: BigInt(200), vaultOwned: true }),
      position({ positionMint: MINT_LOW, liquidityL: BigInt(100) }),
    ]);
    expect(picked?.positionMint).toBe(MINT_LOW);
  });

  it("excludes out-of-range positions", () => {
    const picked = selectPosition([
      position({ positionMint: MINT_HIGH, liquidityL: BigInt(200), inRange: false }),
      position({ positionMint: MINT_LOW, liquidityL: BigInt(100) }),
    ]);
    expect(picked?.positionMint).toBe(MINT_LOW);
  });

  it("excludes non-transferable positions", () => {
    const picked = selectPosition([
      position({ positionMint: MINT_HIGH, liquidityL: BigInt(200), transferable: false }),
      position({ positionMint: MINT_LOW, liquidityL: BigInt(100) }),
    ]);
    expect(picked?.positionMint).toBe(MINT_LOW);
  });

  it("enforces minDiscoveryActiveShare strictly (0.09% out, 0.11% in)", () => {
    expect(selectPosition([position({ activeShare: "0.000900" })])).toBeNull();
    expect(selectPosition([position({ activeShare: "0.001100" })])?.positionMint).toBe(MINT_LOW);
    // The threshold itself is not "above" it — §2.2 says *above* 0.10%.
    expect(selectPosition([position({ activeShare: "0.001000" })])).toBeNull();
  });

  it("returns null for no positions and for nothing passing", () => {
    expect(selectPosition([])).toBeNull();
    expect(selectPosition([position({ inRange: false })])).toBeNull();
  });
});

describe("deterministicCandidate — SPEC-BE §2.4/§2.5", () => {
  it("falls back to the next ranked pool and records the vault_owned rejection", async () => {
    const pool1 = pool({ poolAddress: POOL_A, volume7dB: "2000" });
    const pool2 = pool({ poolAddress: POOL_B, volume7dB: "1000" });
    const rejected = position({ positionMint: MINT_HIGH, vaultOwned: true });
    const passing = position({ positionMint: MINT_LOW });
    const deps = fakeDeps(
      [pool1, pool2],
      { [POOL_A]: [MINT_HIGH], [POOL_B]: [MINT_LOW] },
      { [MINT_HIGH]: rejected, [MINT_LOW]: passing },
    );

    const selection = await deterministicCandidate(deps);

    expect(selection.ok).toBe(true);
    if (selection.ok) {
      expect(selection.candidate.pool.poolAddress).toBe(POOL_B);
      expect(selection.candidate.position.positionMint).toBe(MINT_LOW);
      expect(selection.rejections).toEqual([
        { poolAddress: POOL_A, reason: "vault_owned" },
      ]);
    }
    // One deterministic position per pool — never fishing other positions
    // inside the failed pool.
    expect(deps.positionMints).toHaveBeenCalledTimes(2);
    expect(deps.readPosition).toHaveBeenCalledTimes(2);
  });

  it("skips a pool-level rejection without reading its positions", async () => {
    const adaptive = pool({ poolAddress: POOL_Z, volume7dB: "5000", feeTierIndex: 5, tickSpacing: 64 });
    const eligible = pool({ poolAddress: POOL_A, volume7dB: "10" });
    const deps = fakeDeps(
      [adaptive, eligible],
      { [POOL_A]: [MINT_LOW] },
      { [MINT_LOW]: position() },
    );

    const selection = await deterministicCandidate(deps);

    // Ranked order walks the eligible pool first, so the rejected pool is
    // never passed over — its reason surfaces in the ranked list instead.
    expect(selection.ok).toBe(true);
    if (selection.ok) {
      expect(selection.candidate.pool.poolAddress).toBe(POOL_A);
      expect(selection.rejections).toEqual([]);
    }
    expect(deps.positionMints).toHaveBeenCalledWith(POOL_A);
    expect(deps.positionMints).not.toHaveBeenCalledWith(POOL_Z);
  });

  it("records not_cg_tracked when the walk reaches an untracked pool", async () => {
    const untracked = pool({ poolAddress: POOL_Z, volume7dB: "5000", cgTracked: false });
    const eligible = pool({ poolAddress: POOL_A, volume7dB: "10" });
    const belowShare = position({ positionMint: MINT_LOW, activeShare: "0.000900" });
    const deps = fakeDeps(
      [untracked, eligible],
      { [POOL_A]: [MINT_LOW] },
      { [MINT_LOW]: belowShare },
    );

    const selection = await deterministicCandidate(deps);

    // The eligible pool fails its position screen first; the untracked pool
    // is then walked last and recorded.
    expect(selection).toEqual({
      ok: false,
      failure: { code: "DISCOVERY_UNSUPPORTED" },
      rejections: [
        { poolAddress: POOL_A, reason: "below_min_active_share" },
        { poolAddress: POOL_Z, reason: "not_cg_tracked" },
      ],
    });
    expect(deps.positionMints).not.toHaveBeenCalledWith(POOL_Z);
  });

  it("picks the first pool in ranked order when several pass", async () => {
    const first = pool({ poolAddress: POOL_C, volume7dB: "3000" });
    const second = pool({ poolAddress: POOL_A, volume7dB: "1000" });
    const deps = fakeDeps(
      [second, first],
      { [POOL_C]: [MINT_LOW], [POOL_A]: [MINT_HIGH] },
      {
        [MINT_LOW]: position({ positionMint: MINT_LOW }),
        [MINT_HIGH]: position({ positionMint: MINT_HIGH }),
      },
    );

    const selection = await deterministicCandidate(deps);

    expect(selection.ok).toBe(true);
    if (selection.ok) expect(selection.candidate.pool.poolAddress).toBe(POOL_C);
    expect(selection.rejections).toEqual([]);
  });

  it("names the position screen that failed when a pool has no eligible position", async () => {
    const belowShare = position({ positionMint: MINT_HIGH, activeShare: "0.000900" });
    const deps = fakeDeps(
      [pool()],
      { [POOL_A]: [MINT_HIGH] },
      { [MINT_HIGH]: belowShare },
    );

    const selection = await deterministicCandidate(deps);

    expect(selection).toEqual({
      ok: false,
      failure: { code: "DISCOVERY_UNSUPPORTED" },
      rejections: [{ poolAddress: POOL_A, reason: "below_min_active_share" }],
    });
  });

  it("screens a position whose mint carries an unsupported extension", async () => {
    const extended = position({ positionMint: MINT_HIGH, unsupportedExtensions: ["TransferFeeAmount"] });
    const passing = position({ positionMint: MINT_LOW });
    const deps = fakeDeps(
      [pool({ poolAddress: POOL_A, volume7dB: "2000" }), pool({ poolAddress: POOL_B, volume7dB: "1000" })],
      { [POOL_A]: [MINT_HIGH], [POOL_B]: [MINT_LOW] },
      { [MINT_HIGH]: extended, [MINT_LOW]: passing },
    );

    const selection = await deterministicCandidate(deps);

    expect(selection.ok).toBe(true);
    if (selection.ok) {
      expect(selection.candidate.pool.poolAddress).toBe(POOL_B);
      expect(selection.rejections).toEqual([
        { poolAddress: POOL_A, reason: "unsupported_token_extension" },
      ]);
    }
  });

  it("returns DISCOVERY_UNSUPPORTED with the full rejection trail when everything fails", async () => {
    const adaptive = pool({ poolAddress: POOL_Z, volume7dB: "5000", feeTierIndex: 5, tickSpacing: 64 });
    const vaulted = pool({ poolAddress: POOL_A, volume7dB: "1000" });
    const empty = pool({ poolAddress: POOL_B, volume7dB: "10" });
    const deps = fakeDeps(
      [adaptive, vaulted, empty],
      { [POOL_A]: [MINT_HIGH], [POOL_B]: [] },
      { [MINT_HIGH]: position({ positionMint: MINT_HIGH, vaultOwned: true }) },
    );

    const selection = await deterministicCandidate(deps);

    expect(selection).toEqual({
      ok: false,
      failure: { code: "DISCOVERY_UNSUPPORTED" },
      rejections: [
        { poolAddress: POOL_A, reason: "vault_owned" },
        { poolAddress: POOL_B, reason: "no_positions" },
        { poolAddress: POOL_Z, reason: "ADAPTIVE_FEE_POOL" },
      ],
    });
  });

  it("continues on a dead position account and selects from the survivors", async () => {
    // fakeDeps throws for any mint missing from the positions table — a dead
    // onchain account. One dead mint must not kill the walk: the surviving
    // candidate still wins, and the winning pool's trail stays clean.
    const dead = "DeAdMiNt11111111111111111111111111111111111";
    const deps = fakeDeps(
      [pool()],
      { [POOL_A]: [dead, MINT_LOW] },
      { [MINT_LOW]: position({ positionMint: MINT_LOW }) },
    );

    const selection = await deterministicCandidate(deps);

    expect(selection.ok).toBe(true);
    if (selection.ok) {
      expect(selection.candidate.position.positionMint).toBe(MINT_LOW);
      expect(selection.rejections).toEqual([]);
    }
    expect(deps.readPosition).toHaveBeenCalledTimes(2);
  });

  it("records the dead mints on the trail when a carrying pool is passed over", async () => {
    const dead = "DeAdMiNt11111111111111111111111111111111111";
    const vaulted = position({ positionMint: MINT_HIGH, vaultOwned: true });
    const passing = position({ positionMint: MINT_LOW });
    const deps = fakeDeps(
      [pool({ poolAddress: POOL_A, volume7dB: "2000" }), pool({ poolAddress: POOL_B, volume7dB: "1000" })],
      { [POOL_A]: [MINT_HIGH, dead], [POOL_B]: [MINT_LOW] },
      { [MINT_HIGH]: vaulted, [MINT_LOW]: passing },
    );

    const selection = await deterministicCandidate(deps);

    expect(selection.ok).toBe(true);
    if (selection.ok) {
      expect(selection.candidate.pool.poolAddress).toBe(POOL_B);
      expect(selection.rejections).toEqual([
        { poolAddress: POOL_A, reason: "vault_owned", failedPositionMints: [dead] },
      ]);
    }
  });

  it("rejects a pool whose every position read is dead, then falls to the next pool", async () => {
    const dead1 = "DeAdMiNt11111111111111111111111111111111111";
    const dead2 = "DeAdMiNt22222222222222222222222222222222222";
    const deps = fakeDeps(
      [pool({ poolAddress: POOL_A, volume7dB: "2000" }), pool({ poolAddress: POOL_B, volume7dB: "1000" })],
      { [POOL_A]: [dead1, dead2], [POOL_B]: [MINT_LOW] },
      { [MINT_LOW]: position({ positionMint: MINT_LOW }) },
    );

    const selection = await deterministicCandidate(deps);

    expect(selection.ok).toBe(true);
    if (selection.ok) {
      expect(selection.candidate.pool.poolAddress).toBe(POOL_B);
      expect(selection.rejections).toEqual([
        { poolAddress: POOL_A, reason: "position_reads_failed", failedPositionMints: [dead1, dead2] },
      ]);
    }
  });
});
