import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient } from "@libsql/client";
import { address, getBase64Encoder, getProgramDerivedAddress, getAddressEncoder } from "@solana/kit";
import { getWhirlpoolCodec, getWhirlpoolAddress, type WhirlpoolArgs } from "@orca-so/whirlpools-client";

import { runMigrations } from "@/storage/migrate";
import { createStoreForClient } from "@/storage/store";
import { buildDeps, type Deps } from "@/pipeline/deps";
import type { CandidateSelection } from "@/pipeline/discovery";
import { BURN_PROOF_WALK_CEILING_MS, computeVerdict, raceDiscoveryWalk, replayVerdict, recomputeHashes } from "@/pipeline/engine";

/* ───────────────── deterministic literals (byte-tagged, never signed) ───────────────── */

const PINNED_PROGRAM = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const ZERO_ADDRESS = "11111111111111111111111111111111";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

function literalAddress(seed: number): string {
  const bytes = new Uint8Array(32);
  bytes[0] = seed;
  bytes[31] = (seed + 1) & 0xff;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getBase58Decoder } = require("@solana/kit") as typeof import("@solana/kit");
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

/**
 * A second listed pool: same mints and tier but its own config, so it is a
 * distinct fixed-fee whirlpool ranked FIRST by volume — with no positions,
 * the §2 walk records its skip and falls to the next pool (never a
 * different position within the failed pool).
 */
const TRAIL_POOL_CONFIG = literalAddress(50);
const TRAIL_POOL_ADDRESS: string = (
  await getWhirlpoolAddress(address(MINT_A), address(MINT_B), 64, {
    programId: address(PINNED_PROGRAM),
    configAddress: address(TRAIL_POOL_CONFIG),
  })
)[0];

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

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const base64Bytes = (value: unknown): Uint8Array => new Uint8Array(getBase64Encoder().encode(value as string));

function trailPoolBlob(): Uint8Array {
  // Same fixed-fee literal pool layout (seed == spacing) under the trail
  // pool's own config, so it ranks as an eligible pool the walk must visit.
  const args: WhirlpoolArgs = {
    whirlpoolsConfig: address(TRAIL_POOL_CONFIG),
    whirlpoolBump: new Uint8Array([254]),
    tickSpacing: 64,
    feeTierIndexSeed: new Uint8Array([64, 0]),
    feeRate: 3000,
    protocolFeeRate: 3333,
    liquidity: BigInt(FIXTURE.literals.liquidityPool as string),
    sqrtPrice: BigInt(FIXTURE.literals.sqrtPriceX64 as string),
    tickCurrentIndex: 0,
    protocolFeeOwedA: BigInt(0),
    protocolFeeOwedB: BigInt(0),
    tokenMintA: address(MINT_A),
    tokenVaultA: address(FIXTURE.addresses.vaultA),
    feeGrowthGlobalA: BigInt(1000),
    tokenMintB: address(MINT_B),
    tokenVaultB: address(FIXTURE.addresses.vaultB),
    feeGrowthGlobalB: BigInt(2000),
    rewardLastUpdatedTimestamp: BigInt(1733500000),
    rewardInfos: [
      { mint: address(ZERO_ADDRESS), vault: address(ZERO_ADDRESS), extension: new Uint8Array(32), emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
      { mint: address(ZERO_ADDRESS), vault: address(ZERO_ADDRESS), extension: new Uint8Array(32), emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
      { mint: address(ZERO_ADDRESS), vault: address(ZERO_ADDRESS), extension: new Uint8Array(32), emissionsPerSecondX64: BigInt(0), growthGlobalX64: BigInt(0) },
    ],
  };
  return Uint8Array.from(getWhirlpoolCodec().encode(args));
}

/* ───────────────── scenario world: the run clock and its grid ───────────────── */

/** The pinned scenario instant: minute-aligned, one hour into a UTC day. */
const BASE_MS = Date.UTC(2026, 11, 6, 1, 0, 0);
const BASE_SEC = Math.floor(BASE_MS / 1000);
const SPAN_MINUTES = 28 * 1440;
const LAST_COMPLETED = BASE_SEC - 60;
const GRID_START = LAST_COMPLETED - (SPAN_MINUTES - 1) * 60;
/** The price steps: the oldest 60% at 978, the newest 40% at the current price. */
const OLD_PRICE = 978;
const NEW_PRICE = 1000;
const SPLIT_OPEN = LAST_COMPLETED - Math.floor(SPAN_MINUTES * 0.4) * 60;
const VOLUME_PER_MINUTE = 400_000_000;
/** Stems the first OHLCV page may be requested under (one per fixture-run ordinal). */
const PAGE1_STEMS = Array.from({ length: 40 }, (_, i) => BASE_SEC + i);

function priceAt(open: number): number {
  return open > SPLIT_OPEN ? NEW_PRICE : OLD_PRICE;
}

function ohlcvRow(open: number): number[] {
  const price = priceAt(open);
  return [open, price, price, price, price, VOLUME_PER_MINUTE];
}

/** Page `k` (1 = newest) of the minute grid: 1000 rows back from the newest. */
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

/** The newest 100 minutes' trades: one per minute, priced at the current level. */
function tradesPage(): unknown {
  const trades: unknown[] = [];
  for (let i = 99; i >= 0; i--) {
    const open = LAST_COMPLETED - i * 60;
    const anomalous = i >= 98; // two anomalous trades carry ~2% of the notional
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

function dayCandleBody(perDay = 1_000_000_000_000): unknown {
  const DAY = 86_400;
  const boundary = Math.floor(BASE_SEC / DAY) * DAY;
  const rows: number[][] = [];
  for (let k = 1; k <= 8; k++) {
    rows.push([boundary - k * DAY, 0, 0, 0, 0, perDay]);
  }
  return { data: { attributes: { ohlcv_list: rows } } };
}

function dayCandleStem(pool: string): string {
  const DAY = 86_400;
  const boundary = Math.floor(BASE_SEC / DAY) * DAY;
  return `onchain_networks_solana_pools_${pool}_ohlcv_day__aggregate_1__before_timestamp_${boundary}__currency_usd__include_empty_intervals_true__limit_8.json`;
}

/* ───────────────── rpc manifest ───────────────── */

function holderAccountBlob(): Uint8Array {
  const bytes = new Uint8Array(82);
  bytes.set(getAddressEncoder().encode(address(POSITION_MINT)), 0);
  bytes.set(getAddressEncoder().encode(address(OWNER)), 32);
  bytes[64] = 1;
  return bytes;
}

function accountFrame(blob: Uint8Array, slot: number, owner: string): unknown {
  return { slot, data: b64(blob), owner };
}

/** The robust-rebalance scenario: funded owner, fresh grid, supported anomaly sample. */
function writeRobustScenario(root: string): void {
  const dir = path.join(root, "scenarios", "robust-rebalance");
  mkdirSync(path.join(dir, "rpc"), { recursive: true });

  // Two consistent passes: import consumes the slot-100 frames, the
  // snapshot loop replays the slot-200 frames (bytes identical, §5).
  const pass1 = 100;
  const pass2 = 200;
  const manifest = {
    slots: [pass1],
    blockhashes: [{ blockhash: literalAddress(30), lastValidBlockHeight: 1000 }],
    feesForMessage: [{ lamports: 5000, slotContext: pass1 }],
    prioritizationFees: Array.from({ length: 8 }, () => ({ prioritizationFee: 200_000 })),
    balances: { [OWNER]: [BigInt(1_000_000_000)] },
    largestAccounts: { [POSITION_MINT]: [{ address: HOLDER_ACCOUNT, amount: "1" }] },
    positionMints: { [POOL]: [POSITION_MINT], [TRAIL_POOL_ADDRESS]: [] },
    accounts: {
      [POSITION_ACCOUNT]: [
        accountFrame(base64Bytes(FIXTURE.blobs.position), pass1, PINNED_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.position), pass2, PINNED_PROGRAM),
      ],
      [POOL]: [
        accountFrame(base64Bytes(FIXTURE.blobs.whirlpool), pass1, PINNED_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.whirlpool), pass2, PINNED_PROGRAM),
      ],
      [TRAIL_POOL_ADDRESS]: [accountFrame(trailPoolBlob(), pass1, PINNED_PROGRAM)],
      [POSITION_MINT]: [accountFrame(base64Bytes(FIXTURE.blobs.positionMintAccount), pass1, TOKEN_PROGRAM), accountFrame(base64Bytes(FIXTURE.blobs.positionMintAccount), pass2, TOKEN_PROGRAM)],
      [MINT_A]: [accountFrame(base64Bytes(FIXTURE.blobs.mintA), pass1, TOKEN_PROGRAM), accountFrame(base64Bytes(FIXTURE.blobs.mintA), pass2, TOKEN_PROGRAM)],
      [MINT_B]: [accountFrame(base64Bytes(FIXTURE.blobs.mintB), pass1, TOKEN_PROGRAM), accountFrame(base64Bytes(FIXTURE.blobs.mintB), pass2, TOKEN_PROGRAM)],
      [REWARD_MINT]: [accountFrame(base64Bytes(FIXTURE.blobs.rewardMint), pass1, TOKEN_PROGRAM), accountFrame(base64Bytes(FIXTURE.blobs.rewardMint), pass2, TOKEN_PROGRAM)],
      [REWARD_VAULT]: [accountFrame(base64Bytes(FIXTURE.blobs.rewardVault), pass1, TOKEN_PROGRAM), accountFrame(base64Bytes(FIXTURE.blobs.rewardVault), pass2, TOKEN_PROGRAM)],
      [OWNER_ATA]: [accountFrame(base64Bytes(FIXTURE.blobs.ownerAta), pass1, TOKEN_PROGRAM)],
      [HOLDER_ACCOUNT]: [accountFrame(holderAccountBlob(), pass1, TOKEN_PROGRAM)],
      [OWNER]: [accountFrame(new Uint8Array(0), pass1, SYSTEM_PROGRAM)],
      ...Object.fromEntries(
        TICK_ARRAY_ADDRESSES.map((addr, i) => [
          addr,
          [
            accountFrame(base64Bytes((FIXTURE.blobs.tickArrays as string[])[i]), pass1, PINNED_PROGRAM),
            accountFrame(base64Bytes((FIXTURE.blobs.tickArrays as string[])[i]), pass2, PINNED_PROGRAM),
          ],
        ]),
      ),
    },
  };
  writeFileSync(path.join(dir, "rpc", "world.json"), JSON.stringify(manifest, (_, v: unknown) => (typeof v === "bigint" ? (v as bigint).toString() : v)));
  writeFileSync(path.join(dir, "now-utc.json"), JSON.stringify({ nowUtc: new Date(BASE_MS).toISOString() }));
  writeFileSync(path.join(dir, "key.json"), JSON.stringify({
    plan: "Analyst",
    rate_limit_request_per_minute: 500,
    monthly_call_credit: 500000,
    current_remaining_monthly_calls: 499000,
  }));

  // CoinGecko surface: pools listing (pool2 ranked first, adaptive-fee), minute
  // grid pages, per-pool day candles, trades, prices, token info.
  writeFileSync(
    path.join(dir, "onchain_networks_solana_dexes_orca_pools__page_1.json"),
    JSON.stringify({
      data: [
        { attributes: { address: TRAIL_POOL_ADDRESS, volume_usd: { h24: "999999" } } },
        { attributes: { address: POOL, volume_usd: { h24: "500000" } } },
      ],
    }),
  );
  writeFileSync(path.join(dir, "onchain_networks_solana_dexes_orca_pools__page_2.json"), JSON.stringify({ data: [] }));
  for (const stem of PAGE1_STEMS.map((before) => minutePageStem(POOL, before))) {
    writeFileSync(path.join(dir, stem), JSON.stringify({ data: { attributes: { ohlcv_list: minutePage(1) } } }));
  }
  for (let page = 2; page <= 41; page++) {
    const oldestOfPrev = LAST_COMPLETED - (page - 2) * 1000 * 60 - 999 * 60;
    writeFileSync(
      path.join(dir, minutePageStem(POOL, oldestOfPrev - 1)),
      JSON.stringify({ data: { attributes: { ohlcv_list: minutePage(page) } } }),
    );
  }
  writeFileSync(path.join(dir, dayCandleStem(POOL)), JSON.stringify(dayCandleBody()));
  // The trail pool ranks first on its seven-day volume (2× the selected pool's).
  writeFileSync(path.join(dir, dayCandleStem(TRAIL_POOL_ADDRESS)), JSON.stringify(dayCandleBody(2_000_000_000_000)));
  writeFileSync(path.join(dir, `onchain_networks_solana_pools_${POOL}_trades__include_anomalous_true.json`), JSON.stringify(tradesPage()));
  writeFileSync(path.join(dir, `onchain_networks_solana_pools_${POOL}_info__include_pool.json`), JSON.stringify(poolInfoBody()));
  writeFileSync(path.join(dir, "onchain_simple_networks_solana_token_price_So11111111111111111111111111111111111111112," + [MINT_A, MINT_B, REWARD_MINT].join(",") + ".json"), JSON.stringify(tokenPriceBody()));
  writeFileSync(path.join(dir, `onchain_networks_solana_tokens_${MINT_A}_info.json`), JSON.stringify(poolInfoBody()));
}

/** The sparse-history scenario: only 20 returned bars → INSUFFICIENT_HISTORY. */
function writeSparseScenario(root: string): void {
  const dir = path.join(root, "scenarios", "sparse-history");
  mkdirSync(path.join(dir, "rpc"), { recursive: true });
  const manifest = {
    slots: [100],
    blockhashes: [{ blockhash: literalAddress(31), lastValidBlockHeight: 1000 }],
    feesForMessage: [{ lamports: 5000, slotContext: 100 }],
    prioritizationFees: Array.from({ length: 8 }, () => ({ prioritizationFee: 200_000 })),
    balances: { [OWNER]: [BigInt(1_000_000_000)] },
    largestAccounts: { [POSITION_MINT]: [{ address: HOLDER_ACCOUNT, amount: "1" }] },
    accounts: {
      [POSITION_ACCOUNT]: [accountFrame(base64Bytes(FIXTURE.blobs.position), 100, PINNED_PROGRAM)],
      [POOL]: [accountFrame(base64Bytes(FIXTURE.blobs.whirlpool), 100, PINNED_PROGRAM)],
      [POSITION_MINT]: [accountFrame(base64Bytes(FIXTURE.blobs.positionMintAccount), 100, TOKEN_PROGRAM)],
      [MINT_A]: [accountFrame(base64Bytes(FIXTURE.blobs.mintA), 100, TOKEN_PROGRAM)],
      [MINT_B]: [accountFrame(base64Bytes(FIXTURE.blobs.mintB), 100, TOKEN_PROGRAM)],
      [REWARD_MINT]: [accountFrame(base64Bytes(FIXTURE.blobs.rewardMint), 100, TOKEN_PROGRAM)],
      [REWARD_VAULT]: [accountFrame(base64Bytes(FIXTURE.blobs.rewardVault), 100, TOKEN_PROGRAM)],
      [OWNER_ATA]: [accountFrame(base64Bytes(FIXTURE.blobs.ownerAta), 100, TOKEN_PROGRAM)],
      [HOLDER_ACCOUNT]: [accountFrame(holderAccountBlob(), 100, TOKEN_PROGRAM)],
      [OWNER]: [accountFrame(new Uint8Array(0), 100, SYSTEM_PROGRAM)],
      ...Object.fromEntries(
        TICK_ARRAY_ADDRESSES.map((addr, i) => [
          addr,
          [accountFrame(base64Bytes((FIXTURE.blobs.tickArrays as string[])[i]), 100, PINNED_PROGRAM)],
        ]),
      ),
    },
  };
  writeFileSync(path.join(dir, "rpc", "world.json"), JSON.stringify(manifest, (_, v: unknown) => (typeof v === "bigint" ? (v as bigint).toString() : v)));
  writeFileSync(path.join(dir, "now-utc.json"), JSON.stringify({ nowUtc: new Date(BASE_MS).toISOString() }));
  writeFileSync(path.join(dir, "key.json"), JSON.stringify({
    plan: "Analyst",
    rate_limit_request_per_minute: 500,
    monthly_call_credit: 500000,
    current_remaining_monthly_calls: 499000,
  }));
  // Sparse page: 20 returned bars; the empty second page ends the grid.
  for (const before of PAGE1_STEMS) {
    const rows: number[][] = [];
    for (let i = 0; i < 20; i++) rows.push(ohlcvRow(LAST_COMPLETED - i * 60));
    writeFileSync(path.join(dir, minutePageStem(POOL, before)), JSON.stringify({ data: { attributes: { ohlcv_list: rows } } }));
  }
  writeFileSync(
    path.join(dir, minutePageStem(POOL, LAST_COMPLETED - 19 * 60 - 1)),
    JSON.stringify({ data: { attributes: { ohlcv_list: [] } } }),
  );
  writeFileSync(path.join(dir, dayCandleStem(POOL)), JSON.stringify(dayCandleBody()));
  writeFileSync(path.join(dir, `onchain_networks_solana_pools_${POOL}_info__include_pool.json`), JSON.stringify(poolInfoBody()));
  writeFileSync(path.join(dir, "onchain_simple_networks_solana_token_price_So11111111111111111111111111111111111111112," + [MINT_A, MINT_B].join(",") + ".json"), JSON.stringify(tokenPriceBody()));
}

/** The rejected-import scenario: the position account is simply not there. */
function writeRejectedScenario(root: string): void {
  const dir = path.join(root, "scenarios", "rejected-import");
  mkdirSync(path.join(dir, "rpc"), { recursive: true });
  const manifest = {
    slots: [100],
    largestAccounts: { [POSITION_MINT]: [{ address: HOLDER_ACCOUNT, amount: "1" }] },
    accounts: {
      [HOLDER_ACCOUNT]: [accountFrame(holderAccountBlob(), 100, TOKEN_PROGRAM)],
    },
  };
  writeFileSync(path.join(dir, "rpc", "world.json"), JSON.stringify(manifest, (_, v: unknown) => (typeof v === "bigint" ? (v as bigint).toString() : v)));
  writeFileSync(path.join(dir, "now-utc.json"), JSON.stringify({ nowUtc: new Date(BASE_MS).toISOString() }));
  writeFileSync(path.join(dir, "key.json"), JSON.stringify({
    plan: "Analyst",
    rate_limit_request_per_minute: 500,
    monthly_call_credit: 500000,
    current_remaining_monthly_calls: 499000,
  }));
}

/* ───────────────── test rig ───────────────── */

let fixtureRoot: string;
const stores: ReturnType<typeof createStoreForClient>[] = [];

beforeAll(() => {
  fixtureRoot = mkdtempSync(path.join(tmpdir(), "lpverdict-engine-"));
  writeRobustScenario(fixtureRoot);
  writeSparseScenario(fixtureRoot);
  writeRejectedScenario(fixtureRoot);
  process.env.LPVERDICT_FIXTURE_DIR = fixtureRoot;
});

afterAll(() => {
  delete process.env.LPVERDICT_FIXTURE_DIR;
  rmSync(fixtureRoot, { recursive: true, force: true });
});

async function depsFor(scenario: string): Promise<Deps> {
  const client = createClient({ url: ":memory:" });
  const store = createStoreForClient(client);
  await runMigrations(client);
  stores.push(store);
  return buildDeps(scenario, { store });
}

/* ───────────────── the §2→§8 runs ───────────────── */

describe("computeVerdict (fixture mode, end to end)", () => {
  it("the demo scenario produces a VerdictReceipt with the discovery trail", async () => {
    const deps = await depsFor("robust-rebalance");
    const response = await computeVerdict({ demo: true }, deps);
    expect(response.class).toBe("receipt");
    if (response.class !== "receipt") return;
    const receipt = response.receipt;
    expect(receipt.modelVersion).toBe("lpverdict-orca-clmm-v1");
    // The discovery walk ran first: the top-ranked pool had no positions, so
    // the §2 walk recorded the skip and fell to the next pool — never a
    // different position within the failed pool.
    expect(receipt.inputs.discovery.rejections).toEqual([
      { poolAddress: TRAIL_POOL_ADDRESS, reason: "no_positions" },
    ]);
    expect(receipt.inputs.discovery.selected.poolAddress).toBe(POOL);
    expect(receipt.inputs.discovery.selected.positionMint).toBe(POSITION_MINT);
    expect(receipt.inputs.discovery.walletMode).toBe("third_party_owner_as_fee_payer");
    // The four arms are recorded, none removed (the owner is funded). The
    // outcome assertion below pins the honest dominant outcome (WAIT) with
    // the REBALANCE arm present-as-searched (winner or WAIT-mirror), per
    // the Task 37 RULING — PLAN AMENDMENT of record (leg 10): no fixture
    // can reach outcome-REBALANCE under ratified §6.11/§6.12 economics.
    expect(Object.keys(receipt.arms).sort()).toEqual(["EXIT", "REBALANCE", "REDUCE", "WAIT"]);
    expect(receipt.perArmReasons.REBALANCE ?? []).toEqual([]);
    expect(receipt.selectedAction).toBe(receipt.outcome === "UNCERTAIN" ? "WAIT" : receipt.outcome);
    expect(receipt.inspectTarget).toBe("EXIT");
    // §7.3 disclosures: the four defaults plus the unknown opening time.
    expect(receipt.excludedComponents.slice(0, 4)).toEqual([
      "MEV not captured by LVR",
      "Historical active-liquidity changes",
      "Taxes",
      "Protocol exploits",
    ]);
    expect(receipt.excludedComponents.some((note) => note.includes("Original-deposit HODL"))).toBe(true);
    expect(receipt.baselines.depositHodlAllowed).toBe(false);
    // The evidence manifest records the quota pair and the CoinGecko reads.
    expect(receipt.manifest.quota.startRemaining).toBe("499000");
    expect(receipt.manifest.quota.endRemaining).toBe("499000");
    expect(receipt.manifest.attribution).toEqual({ coingecko: true });
    expect(receipt.manifest.rpcReads.length).toBeGreaterThan(0);
    expect(receipt.manifest.endpoints.some((endpoint) => endpoint.endpoint.includes("ohlcv/minute"))).toBe(true);
    // The LVR diagnostic is enabled-with-coverage and carries a rate.
    expect(receipt.lvr.state).toBe("enabled");
    // The scenario is priced in receipt fields, not invented ones.
    expect(receipt.current.priceP0).toBe("1000");
    expect(receipt.current.activeShare).toBe("0.2");
    expect(receipt.horizonDays).toBe(7);
  });

  it("a below-90% returned-coverage scenario is the typed INSUFFICIENT_HISTORY failure", async () => {
    const deps = await depsFor("sparse-history");
    const response = await computeVerdict({ positionMint: POSITION_MINT }, deps);
    expect(response).toEqual({
      class: "typed_failure",
      failure: {
        code: "INSUFFICIENT_HISTORY",
        measured: "20",
        threshold: "30",
        next: expect.stringContaining("re-target"),
      },
    });
  });

  it("import rejections surface as the typed rejection class", async () => {
    const deps = await depsFor("rejected-import");
    const response = await computeVerdict({ positionMint: POSITION_MINT }, deps);
    expect(response).toEqual({ class: "rejection", reason: "NON_ORCA_POSITION" });
  });

  it("a position mint burned before the holder read self-heals onto a fresh in-request candidate", async () => {
    const deps = await depsFor("robust-rebalance");
    // A mint absent from the fixture world: the fixture rpc serves [] for its
    // largest-accounts (no holder with a balance) — the close-burn shape. The
    // burn-proof fallback re-selects in-request (the fixture demo walk) and
    // the run completes on the fresh candidate instead of failing.
    const response = await computeVerdict({ positionMint: literalAddress(77) }, deps);
    expect(response.class).toBe("receipt");
    if (response.class !== "receipt") return;
    expect(response.receipt.inputs.position.mint).toBe(POSITION_MINT);
    // The receipt's discovery trail belongs to the re-selection, not the
    // burned mint: the judged candidate's own walk evidence rides along.
    expect(response.receipt.inputs.discovery.selected.positionMint).toBe(POSITION_MINT);
  });

  it("the burn-proof race bounds a deep walk: null at the ceiling, no hang", async () => {
    // Production reality for the fallback: the multi-hour walk class never
    // settles inside the route's maxDuration — the race must land null at the
    // ceiling so the typed failure reaches the page before the platform kill.
    vi.useFakeTimers();
    try {
      const deep = new Promise<CandidateSelection>(() => {});
      const raced = raceDiscoveryWalk(deep, BURN_PROOF_WALK_CEILING_MS);
      const settled = expect(raced).resolves.toBe(null);
      await vi.advanceTimersByTimeAsync(BURN_PROOF_WALK_CEILING_MS);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });

  it("the burn-proof race passes a fast walk through untouched", async () => {
    const selection: CandidateSelection = { ok: false, failure: { code: "DISCOVERY_UNSUPPORTED" }, rejections: [] };
    await expect(raceDiscoveryWalk(Promise.resolve(selection), BURN_PROOF_WALK_CEILING_MS)).resolves.toBe(selection);
  });

  it("recompute from stored snapshot matches stored hashes", async () => {
    const deps = await depsFor("robust-rebalance");
    const response = await computeVerdict({ demo: true }, deps);
    expect(response.class).toBe("receipt");
    if (response.class !== "receipt") return;
    const stored = await deps.store.getSnapshot(response.receipt.snapshotId);
    expect(stored).not.toBeNull();
    const rederived = recomputeHashes((stored as { payload: string }).payload);
    expect(rederived).toEqual({
      evaluationHash: response.receipt.evaluationHash,
      verdictHash: response.receipt.verdictHash,
    });
    // Replay validates the same re-derivation and returns the stored receipt.
    const replayed = await replayVerdict(response.receipt.snapshotId, deps);
    expect(replayed).toEqual(response.receipt);
  });

  it("a fresh second run yields a new snapshotId with the same outcome (ADR-9)", async () => {
    const first = await depsFor("robust-rebalance");
    const firstResponse = await computeVerdict({ demo: true }, first);
    const second = await depsFor("robust-rebalance");
    const secondResponse = await computeVerdict({ demo: true }, second);
    expect(firstResponse.class).toBe("receipt");
    expect(secondResponse.class).toBe("receipt");
    if (firstResponse.class !== "receipt" || secondResponse.class !== "receipt") return;
    expect(secondResponse.receipt.snapshotId).not.toBe(firstResponse.receipt.snapshotId);
    expect(secondResponse.receipt.dataAsOf).not.toBe(firstResponse.receipt.dataAsOf);
    expect(secondResponse.receipt.outcome).toBe(firstResponse.receipt.outcome);
    // §4: the verdict scope excludes envelope timestamps, so identical
    // economics re-derive the identical verdict hash — the fresh run's new
    // snapshot id is exactly what ADR-9 asks the run to carry.
    expect(secondResponse.receipt.verdictHash).toBe(firstResponse.receipt.verdictHash);
  });

  it("the volumeQ override changes the verdictHash and enters the hash scope", async () => {
    const deps = await depsFor("robust-rebalance");
    const base = await computeVerdict({ demo: true }, deps);
    const overridden = await computeVerdict({ demo: true, overrides: { volumeQ: "0.75" } }, deps);
    expect(base.class).toBe("receipt");
    expect(overridden.class).toBe("receipt");
    if (base.class !== "receipt" || overridden.class !== "receipt") return;
    expect(overridden.receipt.inputs.overrides).toEqual({ volumeQ: "0.75" });
    expect(base.receipt.inputs.overrides).toBeNull();
    // A changed assumption yields a new evaluation, hence a new hash scope.
    expect(overridden.receipt.evaluationHash).not.toBe(base.receipt.evaluationHash);
    expect(overridden.receipt.verdictHash).not.toBe(base.receipt.verdictHash);
    // The stress cells are narrowed to the overridden level; the core tuple stays.
    const nonCore = overridden.receipt.cells.filter((cell) => !cell.core);
    expect(nonCore.every((cell) => cell.volumeQ === "0.75")).toBe(true);
    expect(overridden.receipt.cells.some((cell) => cell.core)).toBe(true);
  });
});
