import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import {
  address,
  getBase58Decoder,
  getBase64Encoder,
  getProgramDerivedAddress,
  getAddressEncoder,
} from "@solana/kit";
import { getWhirlpoolCodec, getPositionCodec } from "@orca-so/whirlpools-client";

import { runMigrations } from "@/storage/migrate";
import { createStoreForClient } from "@/storage/store";
import { buildDeps, type Deps } from "@/pipeline/deps";
import { computeVerdict } from "@/pipeline/engine";
import { takeSnapshot } from "@/pipeline/snapshot";
import { collectFeesQuote, decreaseLiquidityQuote } from "@/providers/orca-quotes";
import { parseSimulateLogs, policyReduceFraction, runInspection } from "@/pipeline/inspect";
import { parseInspectReceipt, parseInspectRejected } from "@/schema/receipt";
import { loadPolicy, policyNumberAsDec } from "@/econ/policy";
import { cmpDec } from "@/econ/units";
import { otherLiquidity, postActionShare } from "@/econ/share";
import type { NormalizedSnapshot } from "@/pipeline/snapshot";

/* ───────────────── deterministic literals (byte-tagged, never signed) ───────────────── */

const PINNED_PROGRAM = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

function literalAddress(seed: number): string {
  const bytes = new Uint8Array(32);
  bytes[0] = seed;
  bytes[31] = (seed + 1) & 0xff;
  return getBase58Decoder().decode(bytes);
}

const OWNER = literalAddress(9);

/** The holder TOKEN ACCOUNT largestAccounts names; its owner is the wallet. */
const HOLDER_ACCOUNT = literalAddress(90);

/* The synthesized SDK-comparison blob seeds the whole scenario world. */
const FIXTURE = JSON.parse(
  readFileSync(new URL("../../fixtures/sdk-comparison/position-fixture.json", import.meta.url), "utf8"),
) as {
  addresses: Record<string, string> & { tickArrays: string[] };
  literals: Record<string, unknown>;
  blobs: Record<string, unknown>;
};

const POOL = FIXTURE.addresses.pool;
const POSITION_ACCOUNT = FIXTURE.addresses.positionAccount;
const POSITION_MINT = FIXTURE.addresses.positionMint;
const MINT_A = FIXTURE.addresses.mintA;
const MINT_B = FIXTURE.addresses.mintB;
const REWARD_MINT = FIXTURE.addresses.rewardMint;
const REWARD_VAULT = FIXTURE.addresses.rewardVault;
const TICK_ARRAY_ADDRESSES = FIXTURE.addresses.tickArrays;

/** The candidate holder's ATA (import derives the same address). */
const OWNER_ATA: string = (
  await getProgramDerivedAddress({
    seeds: [
      getAddressEncoder().encode(address(OWNER)),
      getAddressEncoder().encode(address(TOKEN_PROGRAM)),
      getAddressEncoder().encode(address(POSITION_MINT)),
    ],
    programAddress: address(ATA_PROGRAM),
  })
)[0];

/* ───────────────── blob helpers (SDK codecs over literal layouts) ───────────────── */

const base64Bytes = (value: unknown): Uint8Array => new Uint8Array(getBase64Encoder().encode(value as string));

const POOL_BLOB = base64Bytes(FIXTURE.blobs.whirlpool);
const POSITION_BLOB = base64Bytes(FIXTURE.blobs.position);

/** The drifted position: one liquidity granule above the stored state (decodes differently). */
const DRIFTED_POSITION_BLOB: Uint8Array = new Uint8Array(
  getPositionCodec().encode({
    ...getPositionCodec().decode(POSITION_BLOB),
    liquidity: getPositionCodec().decode(POSITION_BLOB).liquidity + BigInt(1),
  }),
);

/** The concentrated pool: this position holds ⅓ of the active liquidity (> the 25% block). */
const CONCENTRATED_POOL_BLOB: Uint8Array = new Uint8Array(
  getWhirlpoolCodec().encode({
    ...getWhirlpoolCodec().decode(POOL_BLOB),
    liquidity: getPositionCodec().decode(POSITION_BLOB).liquidity * BigInt(3),
  }),
);

/* ───────────────── scenario world: the run clock and its grid ───────────────── */

/** The pinned scenario instant: minute-aligned, one hour into a UTC day. */
const BASE_MS = Date.UTC(2026, 11, 6, 1, 0, 0);
const BASE_SEC = Math.floor(BASE_MS / 1000);
const SPAN_MINUTES = 28 * 1440;
const LAST_COMPLETED = BASE_SEC - 60;
const GRID_START = LAST_COMPLETED - (SPAN_MINUTES - 1) * 60;
const OLD_PRICE = 978;
const NEW_PRICE = 1000;
const SPLIT_OPEN = LAST_COMPLETED - Math.floor(SPAN_MINUTES * 0.4) * 60;
const VOLUME_PER_MINUTE = 400_000_000;
/** Stems the first OHLCV page may be requested under (one per fixture-run ordinal). */
const PAGE1_STEMS = Array.from({ length: 40 }, (_, i) => BASE_SEC + i);

function ohlcvRow(open: number): number[] {
  const price = open > SPLIT_OPEN ? NEW_PRICE : OLD_PRICE;
  return [open, price, price, price, price, VOLUME_PER_MINUTE];
}

function minutePage(page: number): number[][] {
  const rows: number[][] = [];
  const newestOfPage = LAST_COMPLETED - (page - 1) * 1000 * 60;
  for (let i = 0; i < 1000; i++) {
    const open = newestOfPage - i * 60;
    if (open < GRID_START) break;
    rows.push(ohlcvRow(open));
  }
  return rows;
}

function minutePageStem(pool: string, before: number): string {
  return `onchain_networks_solana_pools_${pool}_ohlcv_minute__aggregate_1__before_timestamp_${before}__currency_token__include_empty_intervals_true__limit_1000.json`;
}

function tradesPage(): unknown {
  const trades: unknown[] = [];
  for (let i = 99; i >= 0; i--) {
    const open = LAST_COMPLETED - i * 60;
    const anomalous = i >= 98;
    trades.push({
      id: `t_${open}`,
      attributes: {
        from_token_address: MINT_A,
        to_token_address: MINT_B,
        from_token_amount: "400000",
        to_token_amount: "400000000",
        block_timestamp: new Date(open * 1000).toISOString(),
        is_anomalous: anomalous,
      },
    });
  }
  return { data: trades, cursor: null };
}

function poolInfoBody(): unknown {
  return {
    data: [
      {
        attributes: {
          address: MINT_A,
          symbol: "AAA",
          decimals: 9,
          holders: { count: 12345, distribution_percentage: { top_10: "32.5" } },
        },
      },
      { attributes: { address: MINT_B, symbol: "BBB", decimals: 6 } },
    ],
    included: [{ attributes: { base_token_address: MINT_A, quote_token_address: MINT_B } }],
  };
}

function tokenPriceBody(): unknown {
  return {
    data: {
      attributes: {
        token_prices: {
          So11111111111111111111111111111111111111112: "150",
          [MINT_A]: "1",
          [MINT_B]: "1",
          [REWARD_MINT]: "0.5",
        },
      },
    },
  };
}

/** The shared CoinGecko surface every scenario hardlinks (import mode: no ranking reads). */
function writeCgCache(root: string): void {
  const dir = path.join(root, "_cg");
  mkdirSync(dir, { recursive: true });
  for (const before of PAGE1_STEMS) {
    writeFileSync(path.join(dir, minutePageStem(POOL, before)), JSON.stringify({ data: { attributes: { ohlcv_list: minutePage(1) } } }));
  }
  for (let page = 2; page <= 41; page++) {
    const oldestOfPrev = LAST_COMPLETED - (page - 2) * 1000 * 60 - 999 * 60;
    writeFileSync(
      path.join(dir, minutePageStem(POOL, oldestOfPrev - 1)),
      JSON.stringify({ data: { attributes: { ohlcv_list: minutePage(page) } } }),
    );
  }
  writeFileSync(path.join(dir, `onchain_networks_solana_pools_${POOL}_trades__include_anomalous_true.json`), JSON.stringify(tradesPage()));
  writeFileSync(path.join(dir, `onchain_networks_solana_pools_${POOL}_info__include_pool.json`), JSON.stringify(poolInfoBody()));
  writeFileSync(path.join(dir, `onchain_networks_solana_tokens_${MINT_A}_info.json`), JSON.stringify(poolInfoBody()));
  writeFileSync(
    path.join(dir, "onchain_simple_networks_solana_token_price_So11111111111111111111111111111111111111112," + [MINT_A, MINT_B, REWARD_MINT].join(",") + ".json"),
    JSON.stringify(tokenPriceBody()),
  );
}

/* ───────────────── rpc manifests ───────────────── */

function holderAccountBlob(): Uint8Array {
  const bytes = new Uint8Array(82);
  bytes.set(getAddressEncoder().encode(address(POSITION_MINT)), 0);
  bytes.set(getAddressEncoder().encode(address(OWNER)), 32);
  bytes[64] = 1;
  return bytes;
}

function accountFrame(blob: Uint8Array, slot: number, owner: string): unknown {
  return { slot, data: Buffer.from(blob).toString("base64"), owner };
}

interface ScenarioOptions {
  /** Position-account frames; defaults to the stable two-frame pair. */
  positionFrames?: { slot: number; blob: Uint8Array }[];
  /** Whirlpool-account blob used at every slot; defaults to the fixture pool. */
  poolBlob?: Uint8Array;
  /** `feesForMessage` script; frame 0 is the verdict run's, frame 1 the inspection's. */
  feesForMessage?: unknown[];
}

function writeScenarioWorld(root: string, name: string, options: ScenarioOptions = {}): string {
  const dir = path.join(root, "scenarios", name);
  mkdirSync(path.join(dir, "rpc"), { recursive: true });
  // The CoinGecko surface is shared across scenarios: hardlink the cached files.
  const cgCache = path.join(root, "_cg");
  for (const entry of readdirSync(cgCache)) {
    linkSync(path.join(cgCache, entry), path.join(dir, entry));
  }
  writeFileSync(path.join(dir, "now-utc.json"), JSON.stringify({ nowUtc: new Date(BASE_MS).toISOString() }));
  writeFileSync(
    path.join(dir, "key.json"),
    JSON.stringify({
      plan: "Analyst",
      rate_limit_request_per_minute: 500,
      monthly_call_credit: 500000,
      current_remaining_monthly_calls: 499000,
    }),
  );

  const positionFrames = options.positionFrames ?? [
    { slot: 100, blob: POSITION_BLOB },
    { slot: 200, blob: POSITION_BLOB },
  ];
  const poolBlob = options.poolBlob ?? POOL_BLOB;
  const manifest = {
    slots: [100],
    blockhashes: [
      { blockhash: literalAddress(30), lastValidBlockHeight: 1000 },
      { blockhash: literalAddress(31), lastValidBlockHeight: 2000 },
    ],
    feesForMessage: options.feesForMessage ?? [
      { lamports: 5000, slotContext: 100 },
      { lamports: 5000, slotContext: 200 },
    ],
    prioritizationFees: Array.from({ length: 8 }, () => ({ prioritizationFee: 200_000 })),
    balances: { [OWNER]: [BigInt(1_000_000_000)] },
    largestAccounts: { [POSITION_MINT]: [{ address: HOLDER_ACCOUNT, amount: "1" }] },
    accounts: {
      [POSITION_ACCOUNT]: positionFrames.map((frame) => accountFrame(frame.blob, frame.slot, PINNED_PROGRAM)),
      [POOL]: [accountFrame(poolBlob, 100, PINNED_PROGRAM), accountFrame(poolBlob, 200, PINNED_PROGRAM)],
      [POSITION_MINT]: [
        accountFrame(base64Bytes(FIXTURE.blobs.positionMintAccount), 100, TOKEN_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.positionMintAccount), 200, TOKEN_PROGRAM),
      ],
      [MINT_A]: [
        accountFrame(base64Bytes(FIXTURE.blobs.mintA), 100, TOKEN_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.mintA), 200, TOKEN_PROGRAM),
      ],
      [MINT_B]: [
        accountFrame(base64Bytes(FIXTURE.blobs.mintB), 100, TOKEN_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.mintB), 200, TOKEN_PROGRAM),
      ],
      [REWARD_MINT]: [
        accountFrame(base64Bytes(FIXTURE.blobs.rewardMint), 100, TOKEN_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.rewardMint), 200, TOKEN_PROGRAM),
      ],
      [REWARD_VAULT]: [
        accountFrame(base64Bytes(FIXTURE.blobs.rewardVault), 100, TOKEN_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.rewardVault), 200, TOKEN_PROGRAM),
      ],
      [OWNER_ATA]: [accountFrame(base64Bytes(FIXTURE.blobs.ownerAta), 100, TOKEN_PROGRAM)],
      [HOLDER_ACCOUNT]: [accountFrame(holderAccountBlob(), 100, TOKEN_PROGRAM)],
      [OWNER]: [accountFrame(new Uint8Array(0), 100, SYSTEM_PROGRAM)],
      ...Object.fromEntries(
        TICK_ARRAY_ADDRESSES.map((addr, i) => [
          addr,
          [
            accountFrame(base64Bytes((FIXTURE.blobs.tickArrays as string[])[i]), 100, PINNED_PROGRAM),
            accountFrame(base64Bytes((FIXTURE.blobs.tickArrays as string[])[i]), 200, PINNED_PROGRAM),
          ],
        ]),
      ),
    },
  };
  writeFileSync(
    path.join(dir, "rpc", "world.json"),
    JSON.stringify(manifest, (_, v: unknown) => (typeof v === "bigint" ? (v as bigint).toString() : v)),
  );
  return dir;
}

/** The canonical simulation evidence the inspection parser consumes (same grammar, verbatim logs). */
function simulationLogs(deltaA: bigint, deltaB: bigint): string[] {
  return [
    `Program ${PINNED_PROGRAM} invoke [1]`,
    "Program log: Instruction: DecreaseLiquidity",
    `Program log: TOKEN_DELTA ${MINT_A} ${deltaA}`,
    `Program log: TOKEN_DELTA ${MINT_B} ${deltaB}`,
    `Program ${PINNED_PROGRAM} success`,
    "Program log: FEE_LAMPORTS 5000",
  ];
}

function writeSimulations(dir: string, logs: string[]): void {
  writeFileSync(
    path.join(dir, "rpc", "simulations.json"),
    JSON.stringify({ simulations: [{ logs, unitsConsumed: 149_000 }] }),
  );
}

/* ───────────────── test rig ───────────────── */

let fixtureRoot: string;
/** Protocol-derived expected deltas, computed from the scenario world before the runs. */
let EXIT_DELTA_A = BigInt(0);
let EXIT_DELTA_B = BigInt(0);
let REDUCE_DELTA_A = BigInt(0);
let REDUCE_DELTA_B = BigInt(0);

beforeAll(async () => {
  fixtureRoot = mkdtempSync(path.join(tmpdir(), "lpverdict-inspect-"));
  writeCgCache(fixtureRoot);
  writeScenarioWorld(fixtureRoot, "inspect-stable");
  writeScenarioWorld(fixtureRoot, "inspect-unstable", {
    // Four frames feed the verdict (import + three bounded-loop attempts,
    // the first join always slot-mismatches); the drifted pair then belongs
    // to the inspection's re-reads alone.
    positionFrames: [
      { slot: 100, blob: POSITION_BLOB },
      { slot: 200, blob: POSITION_BLOB },
      { slot: 200, blob: POSITION_BLOB },
      { slot: 200, blob: POSITION_BLOB },
      { slot: 300, blob: DRIFTED_POSITION_BLOB },
      { slot: 300, blob: DRIFTED_POSITION_BLOB },
    ],
  });
  writeScenarioWorld(fixtureRoot, "inspect-delta-mismatch");
  writeScenarioWorld(fixtureRoot, "inspect-reduce-target", { poolBlob: CONCENTRATED_POOL_BLOB });
  writeScenarioWorld(fixtureRoot, "inspect-fee-null", {
    feesForMessage: [{ lamports: 5000, slotContext: 100 }, null],
  });
  process.env.LPVERDICT_FIXTURE_DIR = fixtureRoot;

  // The expected token deltas are the SDK quotes over the same world the
  // scenarios pin — computed here, then written into each scenario's
  // simulation evidence, so the parser round-trips protocol-derived values.
  const probe = await depsFor("inspect-stable");
  const probeResult = await takeSnapshot(
    { rpc: probe.rpc, nowUtc: probe.nowUtc },
    { poolAddress: POOL, positionMint: POSITION_MINT, owner: OWNER },
  );
  if (!probeResult.ok) throw new Error(`probe snapshot failed: ${probeResult.failure.code}`);
  const snapshot = probeResult.snapshot;
  const fees = collectFeesQuote({ snapshot }, snapshot);
  const full = decreaseLiquidityQuote({ snapshot }, snapshot, 1);
  EXIT_DELTA_A = full.withdrawnA + fees.feeOwedA;
  EXIT_DELTA_B = full.withdrawnB + fees.feeOwedB;

  const reduced = await depsFor("inspect-reduce-target");
  const reducedResult = await takeSnapshot(
    { rpc: reduced.rpc, nowUtc: reduced.nowUtc },
    { poolAddress: POOL, positionMint: POSITION_MINT, owner: OWNER },
  );
  if (!reducedResult.ok) throw new Error(`reduced probe snapshot failed: ${reducedResult.failure.code}`);
  const reducedSnapshot = reducedResult.snapshot;
  const reducedFees = collectFeesQuote({ snapshot: reducedSnapshot }, reducedSnapshot);
  const quarter = decreaseLiquidityQuote({ snapshot: reducedSnapshot }, reducedSnapshot, 0.25);
  REDUCE_DELTA_A = quarter.withdrawnA + reducedFees.feeOwedA;
  REDUCE_DELTA_B = quarter.withdrawnB + reducedFees.feeOwedB;

  writeSimulations(path.join(fixtureRoot, "scenarios", "inspect-stable"), simulationLogs(EXIT_DELTA_A, EXIT_DELTA_B));
  writeSimulations(path.join(fixtureRoot, "scenarios", "inspect-fee-null"), simulationLogs(EXIT_DELTA_A, EXIT_DELTA_B));
  writeSimulations(
    path.join(fixtureRoot, "scenarios", "inspect-delta-mismatch"),
    simulationLogs(EXIT_DELTA_A * BigInt(2), EXIT_DELTA_B * BigInt(2)),
  );
  writeSimulations(path.join(fixtureRoot, "scenarios", "inspect-reduce-target"), simulationLogs(REDUCE_DELTA_A, REDUCE_DELTA_B));
});

afterAll(() => {
  delete process.env.LPVERDICT_FIXTURE_DIR;
  rmSync(fixtureRoot, { recursive: true, force: true });
});

async function depsFor(scenario: string): Promise<Deps> {
  const client = createClient({ url: ":memory:" });
  await runMigrations(client);
  return buildDeps(scenario, { store: createStoreForClient(client) });
}

/* ───────────────── the log parser (pure, synthesized evidence) ───────────────── */

describe("parseSimulateLogs", () => {
  it("yields the canonical delta and fee lines and ignores the rest", () => {
    const parsed = parseSimulateLogs(simulationLogs(BigInt(123), BigInt(456)));
    expect(parsed.tokenDeltas).toEqual([
      { mint: MINT_A, deltaRaw: "123" },
      { mint: MINT_B, deltaRaw: "456" },
    ]);
    expect(parsed.feeLamports).toBe("5000");
  });

  it("aggregates repeated mints and keeps first-seen order", () => {
    const parsed = parseSimulateLogs([
      `Program log: TOKEN_DELTA ${MINT_B} 10`,
      `Program log: TOKEN_DELTA ${MINT_A} 7`,
      `Program log: TOKEN_DELTA ${MINT_B} 5`,
    ]);
    expect(parsed.tokenDeltas).toEqual([
      { mint: MINT_B, deltaRaw: "15" },
      { mint: MINT_A, deltaRaw: "7" },
    ]);
  });

  it("reports no evidence for plain program logs", () => {
    const parsed = parseSimulateLogs([
      `Program ${PINNED_PROGRAM} invoke [1]`,
      "Program log: Instruction: CollectFees",
      `Program ${PINNED_PROGRAM} success`,
    ]);
    expect(parsed.tokenDeltas).toEqual([]);
    expect(parsed.feeLamports).toBeNull();
  });

  it("parses signed withdrawals and ignores malformed amounts", () => {
    const parsed = parseSimulateLogs([
      `Program log: TOKEN_DELTA ${MINT_A} -42`,
      `Program log: TOKEN_DELTA ${MINT_B} 1.5`,
      "Program log: FEE_LAMPORTS notanumber",
    ]);
    expect(parsed.tokenDeltas).toEqual([{ mint: MINT_A, deltaRaw: "-42" }]);
    expect(parsed.feeLamports).toBeNull();
  });
});

/* ───────────────── the inspection run ───────────────── */

describe("runInspection (fixture mode)", () => {
  it("the EXIT inspection simulates the server-selected target and persists one receipt", async () => {
    const deps = await depsFor("inspect-stable");
    const response = await computeVerdict({ positionMint: POSITION_MINT }, deps);
    expect(response.class).toBe("receipt");
    if (response.class !== "receipt") return;
    const snapshotId = response.receipt.snapshotId;
    const storedBefore = await deps.store.getReceipt(snapshotId, "verdict");
    expect(storedBefore).not.toBeNull();

    const result = await runInspection(snapshotId, null, deps);
    const receipt = parseInspectReceipt(result);
    expect(receipt.snapshotId).toBe(snapshotId);
    // The server selected the stored verdict's target: the WAIT outcome's
    // inspection is EXIT, never the recommendation (§6.14).
    expect(response.receipt.selectedAction).toBe("WAIT");
    expect(receipt.action).toBe("EXIT");
    expect(receipt.slot).toBe(200);
    expect(receipt.unitsConsumed).toBe(149_000);
    expect(receipt.feeLamports).toBe("5000");
    expect(receipt.logs).toEqual(simulationLogs(EXIT_DELTA_A, EXIT_DELTA_B));
    expect(receipt.tokenDeltas).toEqual([
      { mint: MINT_A, deltaRaw: EXIT_DELTA_A.toString() },
      { mint: MINT_B, deltaRaw: EXIT_DELTA_B.toString() },
    ]);
    // The inspection hash is its own scope — never the verdict's hashes.
    expect(receipt.inspectReceiptHash).not.toBe(response.receipt.verdictHash);
    expect(receipt.inspectReceiptHash).not.toBe(response.receipt.evaluationHash);
    // One inspection per run: the receipt is persisted under the inspect kind.
    expect(await deps.store.hasReceipt(snapshotId, "inspect")).toBe(true);
    // Inspection never mutates the stored verdict.
    const storedAfter = await deps.store.getReceipt(snapshotId, "verdict");
    expect(storedAfter).toEqual(storedBefore);
  });

  it("a second inspection of the same snapshot is rejected as spent", async () => {
    const deps = await depsFor("inspect-stable");
    const response = await computeVerdict({ positionMint: POSITION_MINT }, deps);
    if (response.class !== "receipt") throw new Error("verdict run failed");
    const snapshotId = response.receipt.snapshotId;
    expect(parseInspectReceipt(await runInspection(snapshotId, null, deps)).action).toBe("EXIT");
    const second = await runInspection(snapshotId, null, deps);
    expect(second).toEqual({ code: "INSPECT_ALREADY_RUN", snapshotId });
    expect(parseInspectRejected(second)).toEqual({ code: "INSPECT_ALREADY_RUN", snapshotId });
  });

  it("a requestedAction that differs from the server-selected target is rejected with the expected target", async () => {
    const deps = await depsFor("inspect-stable");
    const response = await computeVerdict({ positionMint: POSITION_MINT }, deps);
    if (response.class !== "receipt") throw new Error("verdict run failed");
    const snapshotId = response.receipt.snapshotId;
    const mismatch = await runInspection(snapshotId, "REBALANCE", deps);
    expect(mismatch).toEqual({ code: "INSPECT_TARGET_MISMATCH", snapshotId, expected: "EXIT" });
    expect(parseInspectRejected(mismatch)).toEqual({ code: "INSPECT_TARGET_MISMATCH", snapshotId, expected: "EXIT" });
    // The rejection spent nothing: the advisory-equal request still runs.
    const receipt = parseInspectReceipt(await runInspection(snapshotId, "EXIT", deps));
    expect(receipt.action).toBe("EXIT");
  });

  it("a position that drifts from the stored snapshot fails SNAPSHOT_UNSTABLE after the bounded loop", async () => {
    const deps = await depsFor("inspect-unstable");
    const response = await computeVerdict({ positionMint: POSITION_MINT }, deps);
    expect(response.class).toBe("receipt");
    if (response.class !== "receipt") return;
    const result = await runInspection(response.receipt.snapshotId, null, deps);
    expect(result).toEqual({
      code: "SNAPSHOT_UNSTABLE",
      measured: expect.stringContaining("position_state_changed"),
      next: expect.any(String),
    });
    expect(await deps.store.hasReceipt(response.receipt.snapshotId, "inspect")).toBe(false);
  });

  it("contradicting simulated deltas discard the candidate and exhaust to SNAPSHOT_UNSTABLE", async () => {
    const deps = await depsFor("inspect-delta-mismatch");
    const response = await computeVerdict({ positionMint: POSITION_MINT }, deps);
    if (response.class !== "receipt") throw new Error("verdict run failed");
    const result = await runInspection(response.receipt.snapshotId, null, deps);
    expect(result).toEqual({
      code: "SNAPSHOT_UNSTABLE",
      measured: expect.stringContaining("simulated_delta_mismatch"),
      next: expect.any(String),
    });
    expect(await deps.store.hasReceipt(response.receipt.snapshotId, "inspect")).toBe(false);
  });

  it("a policy-driven REDUCE target inspects the smallest sufficient ratified fraction", async () => {
    const deps = await depsFor("inspect-reduce-target");
    const response = await computeVerdict({ positionMint: POSITION_MINT }, deps);
    expect(response.class).toBe("receipt");
    if (response.class !== "receipt") return;
    // The concentrated fixture pool puts the position above the §6.10 block
    // threshold: policy-driven REDUCE with REDUCE as the inspection target.
    expect(response.receipt.outcome).toBe("REDUCE");
    expect(response.receipt.selectedAction).toBe("REDUCE");
    expect(response.receipt.inspectTarget).toBe("REDUCE");

    const receipt = parseInspectReceipt(await runInspection(response.receipt.snapshotId, null, deps));
    expect(receipt.action).toBe("REDUCE");
    // The simulated deltas are the quarter-fraction quotes: any other
    // fraction would contradict the evidence and discard the candidate.
    expect(receipt.tokenDeltas).toEqual([
      { mint: MINT_A, deltaRaw: REDUCE_DELTA_A.toString() },
      { mint: MINT_B, deltaRaw: REDUCE_DELTA_B.toString() },
    ]);
  });

  it("a missing stored verdict throws for the route to map", async () => {
    const deps = await depsFor("inspect-stable");
    await expect(runInspection("no-such-snapshot", null, deps)).rejects.toThrow(/no snapshot stored/);
  });

  it("a null fee estimate is recorded, never booked as zero", async () => {
    const deps = await depsFor("inspect-fee-null");
    const response = await computeVerdict({ positionMint: POSITION_MINT }, deps);
    if (response.class !== "receipt") throw new Error("verdict run failed");
    const receipt = parseInspectReceipt(await runInspection(response.receipt.snapshotId, null, deps));
    // The fee comes from the simulation evidence; the failed RPC estimate is
    // disclosed in the receipt's logs — never silently booked as zero.
    expect(receipt.feeLamports).toBe("5000");
    expect(receipt.logs.slice(0, -1)).toEqual(simulationLogs(EXIT_DELTA_A, EXIT_DELTA_B));
    expect(receipt.logs[receipt.logs.length - 1]).toContain("fee estimate unavailable");
  });
});

/* ───────────────── the re-derived REDUCE fraction's parity with arms ───────────────── */

/** Price 1.0 in x64: tick 0, inside the position bounds −192/320. */
const PARITY_SQRT_PRICE_X64 = "18446744073709551616";

/** A minimal snapshot carrying exactly what the fraction rule reads. */
function paritySnapshot(poolLiquidity: bigint, positionLiquidity: bigint): NormalizedSnapshot {
  return {
    snapshotId: "parity-probe",
    computedAt: "2026-12-06T00:00:00Z",
    chainSlot: 0,
    dataAsOf: "2026-12-06T00:00:00Z",
    usdAsOf: "2026-12-06T00:00:00Z",
    pool: {
      address: POOL,
      dexId: "orca",
      feeRateHundredthsBp: 3000,
      protocolFeeRateBp: 3333,
      tickSpacing: 64,
      sqrtPriceX64: PARITY_SQRT_PRICE_X64,
      currentTick: 0,
      liquidityPool: poolLiquidity.toString(),
      feeTierIndex: 64,
      isFixedFee: true,
      mints: {
        a: { address: MINT_A, decimals: 9, freezeAuthority: null },
        b: { address: MINT_B, decimals: 6, freezeAuthority: null },
      },
      lowerTick: -192,
      upperTick: 320,
    },
    position: {
      mint: POSITION_MINT,
      positionAccount: POSITION_ACCOUNT,
      owner: OWNER,
      lowerTick: -192,
      upperTick: 320,
      liquidityL: positionLiquidity.toString(),
      feeOwedA: "0",
      feeOwedB: "0",
      openingTimeUtc: null,
    },
    rewards: [],
    ticks: [],
    feeGrowth: {
      poolGlobalA: "0",
      poolGlobalB: "0",
      positionCheckpointA: "0",
      positionCheckpointB: "0",
      rewardLastUpdatedTimestamp: "0",
    },
  } as unknown as NormalizedSnapshot;
}

/**
 * The arms-side selection restated verbatim from `buildArmEconomics`
 * (arms.ts REDUCE arm): the smallest ratified fraction whose post-action
 * share, computed through the same exported §6.5 helpers, sits within the
 * §6.10 block threshold — the largest tested fraction when none does.
 */
function armsReduceFraction(poolLiquidity: bigint, positionLiquidity: bigint, inRange: boolean): number {
  const policy = loadPolicy();
  const positionIfActive = inRange ? positionLiquidity : BigInt(0);
  const otherL = otherLiquidity(poolLiquidity, positionIfActive);
  const sufficient = policy.reduceFractions.find(
    (fraction) =>
      fraction < 1 &&
      cmpDec(
        postActionShare((positionLiquidity * BigInt(Math.round(fraction * 100))) / BigInt(100), otherL, inRange),
        policyNumberAsDec(policy.maxActiveLiquidityShareBlock),
      ) <= 0,
  );
  return sufficient ?? Math.max(...policy.reduceFractions);
}

describe("policyReduceFraction parity with the arms rule", () => {
  it("selects the same fraction at the round-6 boundary band and on the all-zero pool", () => {
    // Boundary band: r = 0.25 leaves 1_000_000 over L_other 2_999_999 — the
    // exact share 1_000_000/3_999_999 ≈ 0.2500000625 is ABOVE the exact
    // 0.25 block threshold but rounds (half-up, six digits) to "0.25",
    // inside arms' band. The DEC_SCALE-18 inline mirror this replaces read
    // the exact value and jumped to r = 0.5 — a different reduction than the
    // verdict modeled.
    const poolLiquidity = BigInt(6_999_999);
    const positionLiquidity = BigInt(4_000_000);
    expect(postActionShare(BigInt(1_000_000), otherLiquidity(poolLiquidity, positionLiquidity), true)).toBe("0.25");
    expect(policyReduceFraction(paritySnapshot(poolLiquidity, positionLiquidity))).toBe(0.25);
    expect(policyReduceFraction(paritySnapshot(poolLiquidity, positionLiquidity))).toBe(
      armsReduceFraction(poolLiquidity, positionLiquidity, true),
    );

    // Degenerate all-zero pool: no denominator, no share to report — the
    // §6.5 "0" guard yields the first ratified fraction; the inline mirror
    // threw a division-by-zero here.
    expect(policyReduceFraction(paritySnapshot(BigInt(0), BigInt(0)))).toBe(0.25);
    expect(policyReduceFraction(paritySnapshot(BigInt(0), BigInt(0)))).toBe(armsReduceFraction(BigInt(0), BigInt(0), true));
  });
});

/* ───────────────── the rejected-shape extension ───────────────── */

describe("InspectRejectedSchema extension", () => {
  it("carries the mismatch code with its expected target", () => {
    expect(
      parseInspectRejected({ code: "INSPECT_TARGET_MISMATCH", snapshotId: "s", expected: "EXIT" }),
    ).toEqual({ code: "INSPECT_TARGET_MISMATCH", snapshotId: "s", expected: "EXIT" });
  });

  it("keeps the spent shape without an expected target", () => {
    expect(parseInspectRejected({ code: "INSPECT_ALREADY_RUN", snapshotId: "s" })).toEqual({
      code: "INSPECT_ALREADY_RUN",
      snapshotId: "s",
    });
  });
});
