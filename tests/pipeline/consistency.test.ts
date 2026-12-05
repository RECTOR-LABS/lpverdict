import { describe, expect, it } from "vitest";

import { address } from "@solana/kit";
import { getPositionCodec, type PositionArgs } from "@orca-so/whirlpools-client";
import { tickIndexToSqrtPrice } from "@orca-so/whirlpools-core";

import { loadPolicy } from "@/econ/policy";
import { snapshotConsistent, type RawSnapshot } from "@/pipeline/consistency";

/** In-range price (tick 100 sits inside the ±1280 range). */
const BASE_SQRT_PRICE_X64 = tickIndexToSqrtPrice(100);

/** A literal position blob; the checkpoint row re-encodes it with one field changed. */
const POSITION_ARGS: PositionArgs = {
  whirlpool: address("AcitKE9K8yK6YmML8PaziuYbtJAoXC77af2GqPk25VMN"),
  positionMint: address("3GaJ9PdK8A2ksifmERgKgVokXRAG397FAZzEbzDGx2K7"),
  liquidity: BigInt("100000"),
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
};

const POSITION_BYTES = Uint8Array.from(getPositionCodec().encode(POSITION_ARGS));

/** sqrtPriceX64 whose |Δln P| against the base equals `deltaLnP` (ln-units drift). */
function driftedX64(deltaLnP: number): bigint {
  return BigInt(Math.floor(Number(BASE_SQRT_PRICE_X64) * Math.exp(deltaLnP / 2)));
}

function rawSnapshot(overrides: Partial<RawSnapshot> = {}): RawSnapshot {
  return {
    chainSlot: 100,
    positionBytes: POSITION_BYTES,
    positionLiquidity: BigInt(100000),
    positionLowerTick: -1280,
    positionUpperTick: 1280,
    poolCurrentTick: 100,
    poolLiquidity: BigInt(1000000),
    sqrtPriceX64: BASE_SQRT_PRICE_X64,
    feeGrowthGlobalA: BigInt(1000),
    feeGrowthGlobalB: BigInt(2000),
    ...overrides,
  };
}

describe("snapshotConsistent — §6.15 materiality boundaries", () => {
  it("price drift of 9.99bps stays consistent", () => {
    const verdict = snapshotConsistent(rawSnapshot(), rawSnapshot({ sqrtPriceX64: driftedX64(0.000999) }));
    expect(verdict.ok).toBe(true);
  });

  it("price drift of 10.01bps is SNAPSHOT_CHANGED", () => {
    const verdict = snapshotConsistent(rawSnapshot(), rawSnapshot({ sqrtPriceX64: driftedX64(0.001001) }));
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe("SNAPSHOT_CHANGED");
    expect(verdict.reason).toBe("price_drift");
  });

  it("other-liquidity drift of 1.9% stays consistent", () => {
    // In-range position: L_other_before = 1_000_000 − 100_000 = 900_000;
    // +1.9% → L_other_after = 917_100 → pool liquidity 1_017_100.
    const verdict = snapshotConsistent(rawSnapshot(), rawSnapshot({ poolLiquidity: BigInt(1017100) }));
    expect(verdict.ok).toBe(true);
  });

  it("other-liquidity drift of 2.1% is SNAPSHOT_CHANGED", () => {
    const verdict = snapshotConsistent(rawSnapshot(), rawSnapshot({ poolLiquidity: BigInt(1018900) }));
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe("SNAPSHOT_CHANGED");
    expect(verdict.reason).toBe("other_liquidity_drift");
  });

  it("an out-of-range position measures other-liquidity drift against the pool liquidity", () => {
    // Price above the range: the position contributes nothing to active
    // liquidity, so a 2% pool drift is exactly at the ≤2% bound (and would
    // read ~2.2% against the in-range denominator 900_000).
    const outOfRange = rawSnapshot({ sqrtPriceX64: tickIndexToSqrtPrice(2000), poolCurrentTick: 2000 });
    const verdict = snapshotConsistent(outOfRange, { ...outOfRange, poolLiquidity: BigInt(1020000), chainSlot: 101 });
    expect(verdict.ok).toBe(true);
  });

  it("pool fee-growth drift of 0.9% stays consistent", () => {
    const verdict = snapshotConsistent(rawSnapshot(), rawSnapshot({ feeGrowthGlobalA: BigInt(1009) }));
    expect(verdict.ok).toBe(true);
  });

  it("pool fee-growth drift of 1.1% is SNAPSHOT_CHANGED", () => {
    const verdict = snapshotConsistent(rawSnapshot(), rawSnapshot({ feeGrowthGlobalA: BigInt(1011) }));
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe("SNAPSHOT_CHANGED");
    expect(verdict.reason).toBe("fee_growth_drift_a");
  });

  it("a zero→nonzero fee-growth transition is material", () => {
    const verdict = snapshotConsistent(
      rawSnapshot({ feeGrowthGlobalA: BigInt(0), feeGrowthGlobalB: BigInt(0) }),
      rawSnapshot({ feeGrowthGlobalA: BigInt(0), feeGrowthGlobalB: BigInt(1000) }),
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe("SNAPSHOT_CHANGED");
    expect(verdict.reason).toBe("fee_growth_drift_b");
  });

  it("both fee-growth values zero in both passes stay consistent", () => {
    const verdict = snapshotConsistent(
      rawSnapshot({ feeGrowthGlobalA: BigInt(0), feeGrowthGlobalB: BigInt(0) }),
      rawSnapshot({ feeGrowthGlobalA: BigInt(0), feeGrowthGlobalB: BigInt(0), sqrtPriceX64: driftedX64(0.0002) }),
    );
    expect(verdict.ok).toBe(true);
  });

  it("a position checkpoint byte difference is material regardless of everything else", () => {
    const changedCheckpointBytes = Uint8Array.from(
      getPositionCodec().encode({
        ...POSITION_ARGS,
        feeGrowthCheckpointA: BigInt(8),
      }),
    );
    const verdict = snapshotConsistent(rawSnapshot(), rawSnapshot({ positionBytes: changedCheckpointBytes }));
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe("SNAPSHOT_CHANGED");
    expect(verdict.reason).toBe("position_bytes_changed");
  });

  it("a regressed context slot between passes is STALE_RPC_RETRY", () => {
    const verdict = snapshotConsistent(rawSnapshot(), rawSnapshot({ chainSlot: 99 }));
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe("STALE_RPC_RETRY");
    expect(verdict.reason).toBe("slot_regression");
  });

  it("identical passes are consistent", () => {
    const before = rawSnapshot();
    expect(snapshotConsistent(before, { ...before, chainSlot: before.chainSlot + 1 }).ok).toBe(true);
    expect(snapshotConsistent(before, before, loadPolicy()).ok).toBe(true);
  });
});
