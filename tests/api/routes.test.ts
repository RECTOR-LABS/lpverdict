import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { address, getBase58Decoder, getBase64Encoder, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";
import { getWhirlpoolAddress, getWhirlpoolCodec, type WhirlpoolArgs } from "@orca-so/whirlpools-client";

import { runMigrations } from "@/storage/migrate";
import { openClient, createStoreForClient, type SnapshotStore } from "@/storage/store";
import { buildDeps, type Deps } from "@/pipeline/deps";
import { takeSnapshot } from "@/pipeline/snapshot";
import { collectFeesQuote, decreaseLiquidityQuote } from "@/providers/orca-quotes";
import { parseInspectReceipt, parseInspectRejected, RequestExitReceiptSchema, SourceManifestSchema, type VerdictReceipt } from "@/schema/receipt";

import { POST as verdictPost } from "@/app/api/verdict/route";
import { GET as verdictGet } from "@/app/api/verdict/[snapshotId]/route";
import { POST as inspectPost } from "@/app/api/inspect/route";
import { GET as evidenceGet } from "@/app/api/evidence/[snapshotId]/route";
import { GET as demoCandidateGet } from "@/app/api/demo-candidate/route";
import { errorResponse } from "@/app/api/_handler";
import { RpcRequestError } from "@/providers/rpc";
import { CoinGeckoHttpError } from "@/providers/coingecko";
import { POST as requestExitPost } from "@/app/api/request-exit/route";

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
 * A second listed pool ranked FIRST by volume with no positions, so the §2
 * walk records its skip and falls to the next pool (never a different
 * position within the failed pool).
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

/** The routes-main scenario: a demo-capable world whose inspection is stable. */
function writeScenarioWorld(root: string): void {
  const dir = path.join(root, "scenarios", "routes-main");
  mkdirSync(path.join(dir, "rpc"), { recursive: true });

  // Two consistent passes: import consumes the slot-100 frames, the
  // snapshot/inspection loops replay the slot-200 frames (bytes identical, §5).
  const pass1 = 100;
  const pass2 = 200;
  const manifest = {
    slots: [pass1],
    blockhashes: [
      { blockhash: literalAddress(30), lastValidBlockHeight: 1000 },
      { blockhash: literalAddress(31), lastValidBlockHeight: 2000 },
    ],
    feesForMessage: [
      { lamports: 5000, slotContext: pass1 },
      { lamports: 5000, slotContext: pass2 },
    ],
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
      [POSITION_MINT]: [
        accountFrame(base64Bytes(FIXTURE.blobs.positionMintAccount), pass1, TOKEN_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.positionMintAccount), pass2, TOKEN_PROGRAM),
      ],
      [MINT_A]: [
        accountFrame(base64Bytes(FIXTURE.blobs.mintA), pass1, TOKEN_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.mintA), pass2, TOKEN_PROGRAM),
      ],
      [MINT_B]: [
        accountFrame(base64Bytes(FIXTURE.blobs.mintB), pass1, TOKEN_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.mintB), pass2, TOKEN_PROGRAM),
      ],
      [REWARD_MINT]: [
        accountFrame(base64Bytes(FIXTURE.blobs.rewardMint), pass1, TOKEN_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.rewardMint), pass2, TOKEN_PROGRAM),
      ],
      [REWARD_VAULT]: [
        accountFrame(base64Bytes(FIXTURE.blobs.rewardVault), pass1, TOKEN_PROGRAM),
        accountFrame(base64Bytes(FIXTURE.blobs.rewardVault), pass2, TOKEN_PROGRAM),
      ],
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

  // CoinGecko surface: pools listing (trail ranked first on h24 volume),
  // minute grid pages, per-pool day candles, trades, prices, token info.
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
  writeFileSync(path.join(dir, `onchain_networks_solana_tokens_${MINT_A}_info.json`), JSON.stringify(poolInfoBody()));
  writeFileSync(path.join(dir, "onchain_simple_networks_solana_token_price_So11111111111111111111111111111111111111112," + [MINT_A, MINT_B, REWARD_MINT].join(",") + ".json"), JSON.stringify(tokenPriceBody()));
}

/** The canonical simulation evidence the inspection parser consumes (§8 grammar). */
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

/* ───────────────── test rig ───────────────── */

const SCENARIO = "routes-main";
const BASE_URL = "http://routes.test";
const savedEnv: Record<string, string | undefined> = {};
let fixtureRoot: string;

beforeAll(async () => {
  fixtureRoot = mkdtempSync(path.join(tmpdir(), "lpverdict-routes-"));
  writeScenarioWorld(fixtureRoot);

  for (const name of ["LPVERDICT_FIXTURE_DIR", "LOCAL_LIBSQL_FILE", "TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"]) {
    savedEnv[name] = process.env[name];
  }
  process.env.LPVERDICT_FIXTURE_DIR = fixtureRoot;
  // The handlers construct their own store via buildDeps; point that
  // construction at a test-local file database (never a live service).
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  process.env.LOCAL_LIBSQL_FILE = path.join(fixtureRoot, "routes.db");
  await runMigrations(openClient());

  // The expected token deltas are the SDK quotes over the same world the
  // scenario pins — computed here, then written as the simulation evidence,
  // so the parser round-trips protocol-derived values.
  const client = createClient({ url: ":memory:" });
  await runMigrations(client);
  const probe: Deps = buildDeps(SCENARIO, { store: createStoreForClient(client) });
  const probeResult = await takeSnapshot(
    { rpc: probe.rpc, nowUtc: probe.nowUtc },
    { poolAddress: POOL, positionMint: POSITION_MINT, owner: OWNER },
  );
  if (!probeResult.ok) throw new Error(`probe snapshot failed: ${probeResult.failure.code}`);
  const snapshot = probeResult.snapshot;
  const fees = collectFeesQuote({ snapshot }, snapshot);
  const full = decreaseLiquidityQuote({ snapshot }, snapshot, 1);
  writeFileSync(
    path.join(fixtureRoot, "scenarios", SCENARIO, "rpc", "simulations.json"),
    JSON.stringify({
      simulations: [{ logs: simulationLogs(full.withdrawnA + fees.feeOwedA, full.withdrawnB + fees.feeOwedB), unitsConsumed: 149_000 }],
    }),
  );
});

afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(fixtureRoot, { recursive: true, force: true });
});

/** The same file-backed store the handlers construct through buildDeps. */
function fileStore(): SnapshotStore {
  return createStoreForClient(openClient());
}

async function runDemoVerdict(): Promise<VerdictReceipt> {
  const response = await verdictPost(
    new Request(`${BASE_URL}/api/verdict?scenario=${SCENARIO}`, { method: "POST", body: JSON.stringify({ demo: true }) }),
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { class: string; receipt?: VerdictReceipt };
  expect(body.class).toBe("receipt");
  expect(body.receipt).toBeDefined();
  return body.receipt as VerdictReceipt;
}

function jsonPost(url: string, body: unknown): Request {
  return new Request(url, { method: "POST", body: JSON.stringify(body) });
}

function paramsContext(snapshotId: string): { params: Promise<{ snapshotId: string }> } {
  return { params: Promise.resolve({ snapshotId }) };
}

/* ───────────────── the route handlers (invoked directly, Next signature) ───────────────── */

describe("POST /api/verdict", () => {
  it("returns the receipt class for the fixture demo run and persists it", async () => {
    const receipt = await runDemoVerdict();
    expect(receipt.modelVersion).toBe("lpverdict-orca-clmm-v1");
    expect(receipt.inspectTarget).toBe("EXIT");
    expect(receipt.verdictHash).toMatch(/^[0-9a-f]{64}$/);
    // The receipt row survives through the route's own store construction.
    expect(await fileStore().getReceipt(receipt.snapshotId, "verdict")).not.toBeNull();
  });

  it("rejects a malformed body with 400 before any provider is built", async () => {
    const wrongType = await verdictPost(jsonPost(`${BASE_URL}/api/verdict?scenario=${SCENARIO}`, { demo: "yes" }));
    expect(wrongType.status).toBe(400);
    const neither = await verdictPost(jsonPost(`${BASE_URL}/api/verdict?scenario=${SCENARIO}`, {}));
    expect(neither.status).toBe(400);
    const body = (await neither.json()) as { error: string; issues: unknown[] };
    expect(body.error).toContain("invalid request body");
    expect(body.issues.length).toBeGreaterThan(0);
  });
});

describe("GET /api/demo-candidate", () => {
  it("returns the fixture discovery candidate with its rejection trail", async () => {
    // Cross-check the chip's fields against the discovery record a full run
    // records — the endpoint runs discovery only, never a verdict.
    const receipt = await runDemoVerdict();
    const response = await demoCandidateGet(
      new Request(`${BASE_URL}/api/demo-candidate?scenario=${SCENARIO}`),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      candidate?: { poolAddress: string; positionMint: string; activeShare: string };
      rejections?: { poolAddress: string; reason: string }[];
    };
    expect(body).toEqual({
      ok: true,
      candidate: {
        poolAddress: receipt.inputs.discovery.selected.poolAddress,
        positionMint: receipt.inputs.discovery.selected.positionMint,
        activeShare: receipt.inputs.discovery.selected.activeShare,
      },
      rejections: [{ poolAddress: TRAIL_POOL_ADDRESS, reason: "no_positions" }],
    });
  });

  it("maps an invalid scenario name to 400", async () => {
    const response = await demoCandidateGet(
      new Request(`${BASE_URL}/api/demo-candidate?scenario=${encodeURIComponent("../escape")}`),
    );
    expect(response.status).toBe(400);
  });
});

describe("RPC transport failures map to a typed 503, never a 500", () => {
  it("maps an exhausted-429 RpcRequestError to 503 with Retry-After", () => {
    const response = errorResponse(new RpcRequestError("getSlot", -1, "http 429"));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("2");
  });

  it("carries a structured body only — method name and code, no provider free text", async () => {
    const response = errorResponse(new RpcRequestError("getSlot", -1, "http 429"));
    const body = (await response.json()) as { error: string; method: string; code: number };
    expect(body).toEqual({ error: "rpc transport failure", method: "getSlot", code: -1 });
  });

  it("maps a provider JSON-RPC error to the same typed 503, without Retry-After", async () => {
    const response = errorResponse(new RpcRequestError("getAccountInfo", -32000, "AccountNotFound"));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBeNull();
    const body = (await response.json()) as { method: string; code: number };
    expect(body).toEqual({ error: "rpc transport failure", method: "getAccountInfo", code: -32000 });
  });

  it("maps a CoinGecko transport failure to the same typed 503, honoring the provider Retry-After", async () => {
    const response = errorResponse(new CoinGeckoHttpError(429, "Too Many Requests", 5000));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("5");
    const body = (await response.json()) as { error: string; status: number };
    expect(body).toEqual({ error: "coingecko transport failure", status: 429 });
  });

  it("maps a 429 without a Retry-After hint to the 2 s floor", async () => {
    const response = errorResponse(new CoinGeckoHttpError(429, "Too Many Requests", null));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("2");
  });

  it("maps a 5xx CoinGecko outage to the typed 503 without a fabricated Retry-After", async () => {
    const response = errorResponse(new CoinGeckoHttpError(503, "upstream outage", null));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBeNull();
    const body = (await response.json()) as { error: string; status: number };
    expect(body).toEqual({ error: "coingecko transport failure", status: 503 });
  });

  it("maps a status-0 network failure to the typed 503 without any Retry-After", async () => {
    const response = errorResponse(new CoinGeckoHttpError(0, "network failure", null));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBeNull();
    const body = (await response.json()) as { error: string; status: number };
    expect(body).toEqual({ error: "coingecko transport failure", status: 0 });
  });

  it("rounds a sub-second provider Retry-After hint up to at least one second", async () => {
    const response = errorResponse(new CoinGeckoHttpError(429, "Too Many Requests", 250));
    expect(response.headers.get("Retry-After")).toBe("1");
  });

  it("leaves a non-transport CoinGecko 4xx (revoked key) at the 500 catch-all, not a retryable 503", async () => {
    const response = errorResponse(new CoinGeckoHttpError(401, "invalid key", null));
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error: string };
    expect(body).toEqual({ error: "internal_error" });
  });

  it("leaves non-RPC errors at the 500 catch-all", () => {
    expect(errorResponse(new Error("internal trouble")).status).toBe(500);
  });
});

describe("POST /api/inspect", () => {
  it("runs once, then rejects a second inspection with 409 INSPECT_ALREADY_RUN", async () => {
    const receipt = await runDemoVerdict();
    const verdictBefore = await fileStore().getReceipt(receipt.snapshotId, "verdict");

    const first = await inspectPost(
      jsonPost(`${BASE_URL}/api/inspect?scenario=${SCENARIO}`, { snapshotId: receipt.snapshotId }),
    );
    expect(first.status).toBe(200);
    const inspectReceipt = parseInspectReceipt(await first.json());
    expect(inspectReceipt.snapshotId).toBe(receipt.snapshotId);
    // The server selected the stored verdict's target, never the recommendation.
    expect(inspectReceipt.action).toBe("EXIT");
    expect(inspectReceipt.feeLamports).toBe("5000");
    // Inspection never mutates the stored verdict.
    expect(await fileStore().getReceipt(receipt.snapshotId, "verdict")).toEqual(verdictBefore);

    const second = await inspectPost(
      jsonPost(`${BASE_URL}/api/inspect?scenario=${SCENARIO}`, { snapshotId: receipt.snapshotId }),
    );
    expect(second.status).toBe(409);
    expect(parseInspectRejected(await second.json())).toEqual({
      code: "INSPECT_ALREADY_RUN",
      snapshotId: receipt.snapshotId,
    });
  });

  it("rejects a mismatched advisory action with 409 INSPECT_TARGET_MISMATCH", async () => {
    const receipt = await runDemoVerdict();
    const mismatch = await inspectPost(
      jsonPost(`${BASE_URL}/api/inspect?scenario=${SCENARIO}`, { snapshotId: receipt.snapshotId, action: "REBALANCE" }),
    );
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toEqual({
      code: "INSPECT_TARGET_MISMATCH",
      snapshotId: receipt.snapshotId,
      expected: "EXIT",
    });
  });

  it("maps an unknown snapshot to 404", async () => {
    const response = await inspectPost(
      jsonPost(`${BASE_URL}/api/inspect?scenario=${SCENARIO}`, { snapshotId: "no-such-snapshot" }),
    );
    expect(response.status).toBe(404);
  });
});

describe("GET /api/verdict/{snapshotId}", () => {
  it("replays the identical stored payload", async () => {
    const receipt = await runDemoVerdict();
    const response = await verdictGet(
      new Request(`${BASE_URL}/api/verdict/${receipt.snapshotId}?scenario=${SCENARIO}`),
      paramsContext(receipt.snapshotId),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { class: string; receipt: VerdictReceipt };
    expect(body.class).toBe("receipt");
    expect(body.receipt).toEqual(receipt);
  });

  it("returns 404 for an unknown snapshot", async () => {
    const response = await verdictGet(
      new Request(`${BASE_URL}/api/verdict/no-such-snapshot?scenario=${SCENARIO}`),
      paramsContext("no-such-snapshot"),
    );
    expect(response.status).toBe(404);
  });
});

describe("GET /api/evidence/{snapshotId}", () => {
  it("serves the stored source manifest with attribution and no secrets", async () => {
    const receipt = await runDemoVerdict();
    const response = await evidenceGet(
      new Request(`${BASE_URL}/api/evidence/${receipt.snapshotId}?scenario=${SCENARIO}`),
      paramsContext(receipt.snapshotId),
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    // Secret scan: neither credential name may appear anywhere in the body.
    expect(text).not.toContain("COINGECKO_API_KEY");
    expect(text).not.toContain("TURSO_AUTH_TOKEN");
    const manifest = SourceManifestSchema.parse(JSON.parse(text));
    expect(manifest.attribution).toEqual({ coingecko: true });
    expect(manifest.quota.startRemaining).toBe("499000");
    expect(manifest.rpcReads.length).toBeGreaterThan(0);

    const missing = await evidenceGet(
      new Request(`${BASE_URL}/api/evidence/no-such-snapshot?scenario=${SCENARIO}`),
      paramsContext("no-such-snapshot"),
    );
    expect(missing.status).toBe(404);
  });
});

describe("POST /api/request-exit", () => {
  it("issues its own receipt hash and never mutates the stored verdict", async () => {
    const receipt = await runDemoVerdict();
    const verdictBefore = await fileStore().getReceipt(receipt.snapshotId, "verdict");

    const response = await requestExitPost(
      jsonPost(`${BASE_URL}/api/request-exit?scenario=${SCENARIO}`, { snapshotId: receipt.snapshotId }),
    );
    expect(response.status).toBe(200);
    const exitReceipt = RequestExitReceiptSchema.parse(await response.json());
    expect(exitReceipt.snapshotId).toBe(receipt.snapshotId);
    // Its own hash, distinct from the verdict's.
    expect(exitReceipt.requestExitReceiptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(exitReceipt.requestExitReceiptHash).not.toBe(receipt.verdictHash);
    // The stored verdict is untouched.
    expect(await fileStore().getReceipt(receipt.snapshotId, "verdict")).toEqual(verdictBefore);

    // Idempotent: a repeat request returns the stored receipt.
    const again = await requestExitPost(
      jsonPost(`${BASE_URL}/api/request-exit?scenario=${SCENARIO}`, { snapshotId: receipt.snapshotId }),
    );
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(exitReceipt);

    const missing = await requestExitPost(
      jsonPost(`${BASE_URL}/api/request-exit?scenario=${SCENARIO}`, { snapshotId: "no-such-snapshot" }),
    );
    expect(missing.status).toBe(404);
  });
});
