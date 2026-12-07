// Gate G1 (Task 30, SPEC-BE §9.1): the deterministic candidate exists and is
// discoverable — the §2 walk runs live: CoinGecko-tracked Orca pools ranked
// by seven-day volume, chain pool state decoded for the fixed-fee screen,
// position mints discovered through the memcmp-filter getProgramAccounts
// read, and the first fully passing candidate selected with the full
// rejection trail printed and written as sanitized evidence (addresses
// only, no keys).
//
// Pool-scale wiring: top pools hold tens of thousands of positions, so the
// §2.2 per-position facts (liquidity, tick bounds, transferability) arrive
// through one provider-side filtered read per pool plus batched mint reads
// — same facts the per-position path would decode, without five figures of
// RPC calls. The per-pool facts are read once, at walk time, on the live
// chain; nothing is substituted or inferred from outcomes.
//
// Importing this module is side-effect free; the gate body runs only when
// the script is executed directly.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { address, lamports, type Address, type EncodedAccount, type ReadonlyUint8Array } from "@solana/kit";
import { decodeWhirlpool, type Whirlpool } from "@orca-so/whirlpools-client";

import { addDec, divDec, type Dec } from "../../src/econ/units";
import { loadPolicy } from "../../src/econ/policy";
import { parseMintAccount, unsupportedOf } from "../../src/pipeline/import";
import {
  deterministicCandidate,
  rankPools,
  type CandidateSelection,
  type DiscoveryDeps,
  type PoolRanking,
} from "../../src/pipeline/discovery";
import { CoinGeckoClient } from "../../src/providers/coingecko";
import {
  RpcClient,
  RpcRequestError,
  type WhirlpoolPositionSummary,
} from "../../src/providers/rpc";
import type { GateEvidence } from "../../src/schema/gate";
import { env, runGate } from "./lib";

const NETWORK = "solana";
const DEX = "orca";
/** Verified dexes listing first; the network-wide listing filtered by dex as fallback. */
const PRIMARY_POOLS_PATH = `onchain/networks/${NETWORK}/dexes/${DEX}/pools`;
const FALLBACK_POOLS_PATH = `onchain/networks/${NETWORK}/pools`;
/** Typical-run CoinGecko budget (§7.2): 2 list pages + one daily-candle call per candidate. */
const RUN_BUDGET_CALLS = 25;
const LIST_PAGES = 2;
/** Top h24-volume pools joined with chain state and entered into the §2 ranking. */
const MAX_CANDIDATE_POOLS = 12;
const DAY_SECONDS = 86_400;
/** The ranking volume window: seven days of completed daily candles. */
const VOLUME_WINDOW_DAYS = 7;
const EVIDENCE_RANKING_TOP = 10;
/** getMultipleAccounts ceiling on the pinned provider: one chunk per batch keeps
 * every batch trivially same-slot (no consistency-retry loop over 20k mints). */
const MINT_BATCH_SIZE = 100;
/** Provider rate-limit headroom: the discovery burst can trip a 429; retry
 * transient transport failures only (429/5xx, never 400/401/403). */
const RPC_TRANSIENT_RETRIES = 3;
const RPC_RETRY_DELAY_MS = 20_000;

/** True for transport states worth retrying: http 429 or a 5xx on the RPC. */
function isTransientRpcError(error: unknown): boolean {
  return error instanceof RpcRequestError && /\bhttp (429|5\d\d)\b/.test(error.message);
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/** SPL Token program — position NFT mints and vault-held accounts. */
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
/** Token-2022: mints under it get per-mint vault checks (the provider's
 * programId-filtered listing rejects Token-2022 with `WrongSize`). */
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNjLzt6CfTDu9tPqXLNBRdsS9su9tM4hRSo3";

interface PoolListPage {
  data?: unknown;
}

interface PoolEntry {
  poolAddress: string;
  /** CoinGecko's h24 USD volume — the candidate-set pre-selection order. */
  h24VolumeUsd: number;
}

function poolEntries(page: PoolListPage): PoolEntry[] {
  const rows = Array.isArray(page.data) ? page.data : [];
  const entries: PoolEntry[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const attributes = (row as Record<string, unknown>).attributes;
    if (typeof attributes !== "object" || attributes === null) continue;
    const attrs = attributes as Record<string, unknown>;
    const poolAddress = attrs.address;
    if (typeof poolAddress !== "string" || poolAddress === "") continue;
    const volume = attrs.volume_usd;
    let h24 = 0;
    if (typeof volume === "object" && volume !== null) {
      const raw = (volume as Record<string, unknown>).h24;
      const parsed = typeof raw === "string" ? Number(raw) : typeof raw === "number" ? raw : NaN;
      if (Number.isFinite(parsed) && parsed >= 0) h24 = parsed;
    }
    entries.push({ poolAddress, h24VolumeUsd: h24 });
  }
  return entries;
}

/** h24 volume descending, ties by pool address lexicographic (deterministic candidate set). */
export function preSelectCandidates(entries: PoolEntry[]): PoolEntry[] {
  return entries
    .toSorted((a, b) =>
      a.h24VolumeUsd !== b.h24VolumeUsd
        ? b.h24VolumeUsd - a.h24VolumeUsd
        : a.poolAddress < b.poolAddress
          ? -1
          : a.poolAddress > b.poolAddress
            ? 1
            : 0,
    )
    .slice(0, MAX_CANDIDATE_POOLS);
}

interface OhlcvPage {
  data?: { attributes?: { ohlcv_list?: unknown } };
}

/** Sum of seven-day volume over completed daily candles, plus row-quality counts. */
export function volume7dFromPage(
  page: OhlcvPage,
  nowSec: number,
): { volume: Dec; candles: number; invalidRows: number } {
  const rows = (page.data?.attributes?.ohlcv_list as unknown[] | undefined) ?? [];
  let volume = "0";
  let candles = 0;
  let invalidRows = 0;
  const seenOpens = new Set<number>();
  const currentDayStart = Math.floor(nowSec / DAY_SECONDS) * DAY_SECONDS;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) {
      invalidRows += 1;
      continue;
    }
    const openTs = Number(row[0]);
    const candleVolume = Number(row[5]);
    if (!Number.isFinite(openTs) || !Number.isFinite(candleVolume) || candleVolume < 0) {
      invalidRows += 1;
      continue;
    }
    // Completed daily candles of the seven UTC days preceding the current
    // one only; the in-progress day is dropped, not extrapolated. Repeated
    // open timestamps are page-boundary repeats and count once.
    const completed = openTs + DAY_SECONDS <= nowSec;
    const inWindow = openTs >= currentDayStart - VOLUME_WINDOW_DAYS * DAY_SECONDS;
    if (!completed || !inWindow || seenOpens.has(openTs)) continue;
    seenOpens.add(openTs);
    volume = addDec(volume, String(candleVolume));
    candles += 1;
  }
  return { volume, candles, invalidRows };
}

/** u16 PDA seed (`feeTierIndexSeed`) decoded little-endian, as import/snapshot decode it. */
function u16OfSeed(seed: ReadonlyUint8Array): number {
  return seed[0] | (seed[1] << 8);
}

/**
 * Decode-only carrier for the SDK account decoders — only `data` (and the
 * program address, for typing) is read; lamports and space are not fetched
 * by the RPC adapter and are never surfaced as chain facts.
 */
function asSdkAccount(
  accountAddress: Address,
  account: { data: Uint8Array; owner: string },
): EncodedAccount {
  return {
    address: accountAddress,
    data: account.data,
    executable: false,
    lamports: lamports(BigInt(0)),
    programAddress: address(account.owner),
    space: BigInt(account.data.length),
  };
}

/** One candidate pool's §2 facts, read once at walk time (§2.1/§2.2 screens). */
interface PreparedPool {
  ranking: PoolRanking;
  /** The pool read backing activeShare/inRange screens. */
  pool: Whirlpool;
  /** Position facts keyed by mint — null until `loadPositions` runs. */
  summaries: Map<string, WhirlpoolPositionSummary> | null;
  mints: string[];
  /** Mints a pool vault holds (vault-owned NFTs are excluded, §2.2). */
  vaultHeldMints: Set<string>;
  /** Mint → transferable (no `NonTransferable` Token-2022 extension). */
  transferable: Map<string, boolean>;
  /** Mint → extensions the import classifier rejects (NonTransferable excluded). */
  unsupported: Map<string, string[]>;
  /** Mints whose account was unreadable: excluded conservatively, counted. */
  unreadableMints: number;
}

/**
 * Decodes one listed pool's chain state into a §2.1 ranking row plus the
 * screen facts the walk reuses. `volume7d` is the CoinGecko-denominated
 * seven-day volume (USD — the provider's cross-pool ranking surface), a
 * ranking-order input only. `cgTracked` is true by construction: the
 * candidate set comes from CoinGecko's own Orca listing. Adaptive-fee
 * detection and any class-(i) annotation are rankPools' own rule
 * (feeTierIndex ≠ tickSpacing). A pool whose chain state cannot be decoded
 * fails the gate — never silently dropped (§7.3 fail-closed).
 */
async function preparePool(
  rpc: RpcClient,
  entry: PoolEntry,
  volume: Dec,
): Promise<PreparedPool> {
  const poolAddress = address(entry.poolAddress);
  const finalized = await rpc.getSlotFinalized();
  const read = await rpc.getMultipleAccountsSameSlot([entry.poolAddress]);
  rpc.assertSlotFresh(finalized, read.slot);
  const poolData = read.accounts[0];
  if (poolData === null) {
    throw new Error(`listed pool ${entry.poolAddress} has no account on chain`);
  }
  const pool: Whirlpool = decodeWhirlpool(asSdkAccount(poolAddress, poolData)).data;
  return {
    ranking: {
      poolAddress: entry.poolAddress,
      volume7dB: volume,
      feeTierIndex: u16OfSeed(pool.feeTierIndexSeed),
      tickSpacing: pool.tickSpacing,
      cgTracked: true,
    },
    pool,
    summaries: null,
    mints: [],
    vaultHeldMints: new Set(),
    transferable: new Map(),
    unsupported: new Map(),
    unreadableMints: 0,
  };
}

/**
 * The §2.3 discovery mechanism plus the per-position facts the §2.2 screens
 * need, for one pool, in O(1) filtered reads + O(mints/100) batched reads:
 *
 * - one memcmp-filtered `getProgramAccounts` (whirlpool at offset 8, data
 *   slice 8..96) returns every position with whirlpool, mint, liquidity and
 *   tick bounds — the same fields the per-position decode path reads;
 * - the pool vaults' owned token accounts are listed once per vault (SPL);
 *   a vault holding a position's NFT marks it vault-owned exactly as the
 *   import path's owner-keyed mint lookup does. Token-2022 mints (rare; the
 *   provider's programId-filtered listing rejects the program) fall back to
 *   the import path's per-mint lookup against both vaults;
 * - the position mints are batch-read (100 per single-chunk same-slot call)
 *   and parsed: transferability (no `NonTransferable` extension) plus the
 *   token program behind each mint. An unreadable mint excludes its
 *   position conservatively and is counted, never invented around.
 */
async function loadPositions(rpc: RpcClient, prepared: PreparedPool): Promise<string[]> {
  const poolAddress = prepared.ranking.poolAddress;
  const summaries = await rpc.getWhirlpoolPositionSummaries(poolAddress);
  const byMint = new Map<string, WhirlpoolPositionSummary>();
  for (const summary of summaries) {
    if (summary.whirlpool !== poolAddress) {
      throw new Error(
        `position ${summary.positionAccount} carries whirlpool ${summary.whirlpool}, expected ${poolAddress}`,
      );
    }
    byMint.set(summary.positionMint, summary);
  }
  prepared.summaries = byMint;

  const vaultHeld = new Set(
    (
      await Promise.all([
        rpc.getTokenAccountMintsByOwner(prepared.pool.tokenVaultA, TOKEN_PROGRAM_ID),
        rpc.getTokenAccountMintsByOwner(prepared.pool.tokenVaultB, TOKEN_PROGRAM_ID),
      ])
    ).flat(),
  );

  const mints = [...byMint.keys()];
  const token2022Mints: string[] = [];
  for (let i = 0; i < mints.length; i += MINT_BATCH_SIZE) {
    const batch = mints.slice(i, i + MINT_BATCH_SIZE);
    const read = await rpc.getMultipleAccountsSameSlot(batch);
    for (const [j, account] of read.accounts.entries()) {
      const mint = batch[j] as string;
      if (account === null) {
        // A mint account missing while positions reference it is pathological:
        // exclude the position conservatively, count it, never invent state.
        prepared.transferable.set(mint, false);
        prepared.unsupported.set(mint, ["unreadable_mint"]);
        prepared.unreadableMints += 1;
        continue;
      }
      if (account.owner === TOKEN_2022_PROGRAM_ID) token2022Mints.push(mint);
      prepared.unsupported.set(mint, unsupportedOf(parseMintAccount(account.data)).filter((name) => name !== "NonTransferable"));
      prepared.transferable.set(mint, !parseMintAccount(account.data).extensions.includes("NonTransferable"));
    }
  }

  // Token-2022 vault-held NFTs: the import path's per-mint lookup. A lookup
  // that cannot complete excludes the position conservatively (vault-owned),
  // counted — never assumes the NFT is user-held.
  for (const mint of token2022Mints) {
    try {
      const held = await Promise.all([
        rpc.getTokenAccountsByOwner(prepared.pool.tokenVaultA, mint),
        rpc.getTokenAccountsByOwner(prepared.pool.tokenVaultB, mint),
      ]);
      if (held[0].length > 0 || held[1].length > 0) vaultHeld.add(mint);
    } catch {
      vaultHeld.add(mint);
      prepared.unreadableMints += 1;
    }
  }
  prepared.vaultHeldMints = vaultHeld;
  prepared.mints = mints;
  console.log(
    `g1 pool ${poolAddress}: ${mints.length} position(s), ${vaultHeld.size} vault-held mint(s), ` +
      `${token2022Mints.length} Token-2022, ${prepared.unreadableMints} unreadable`,
  );
  return mints;
}

const PASS_CRITERION =
  "Candidate fixed-fee Orca pool with CoinGecko tracking and a transferable non-vault NFT " +
  "position above minDiscoveryActiveShare = 0.10% exists and is discoverable (SPEC-BE §9.1, §2 walk)";
const FAIL_ACTION =
  "Re-target (pre-Day-7 hard stop) — the lane holds and the decision is surfaced to RECTOR; " +
  "never worked around";

const meta: Omit<GateEvidence, "verdict" | "measured" | "runAtUtc"> = {
  gate: "g1-candidate",
  passCriterion: PASS_CRITERION,
  failAction: FAIL_ACTION,
  inputs: [
    `pro-api.coingecko.com GET /${PRIMARY_POOLS_PATH} (pages 1-${LIST_PAGES}; fallback GET /${FALLBACK_POOLS_PATH}?dex=${DEX})`,
    "pro-api.coingecko.com GET /onchain/networks/solana/pools/<address>/ohlcv/day (seven-day volume, completed daily candles)",
    "COINGECKO_API_KEY (header only, never URL)",
    "SOLANA_RPC_URL + SOLANA_RPC_ALLOWLIST (names only, values never printed)",
    "getProgramAccounts memcmp offset 8 whirlpool (position mints offset 40 len 32; selection facts offset 8 len 88)",
    "config/policy.json minDiscoveryActiveShare",
  ],
};

/** One completed live discovery walk: outcome, ranked order, provenance, scale. */
export interface DiscoveryRun {
  selection: CandidateSelection;
  ranked: PoolRanking[];
  listed: number;
  poolsEndpoint: string;
  screenedPositions: number;
  /** Ranked pools whose positions the lazy walk actually screened. */
  screenedPoolCount: number;
}

/** The live discovery walk. Throws on chain/decode defects — fail evidence, never a skip. */
export async function runCandidateDiscovery(
  rpc: RpcClient,
  cg: CoinGeckoClient,
): Promise<DiscoveryRun> {
  // CoinGecko candidate set: the top h24-volume Orca pools on Solana, then
  // the seven-day volume each candidate is ranked by (§2.1). The dexes
  // listing is tried first; the network-wide listing filtered by dex is the
  // fallback (the G2 recipe).
  const entries: PoolEntry[] = [];
  let poolsEndpoint = PRIMARY_POOLS_PATH;
  try {
    for (let page = 1; page <= LIST_PAGES; page++) {
      const pageData = await cg.get<PoolListPage>(PRIMARY_POOLS_PATH, { page: String(page) });
      const parsed = poolEntries(pageData);
      if (parsed.length === 0) break;
      entries.push(...parsed);
    }
  } catch (primaryError) {
    const primaryMessage = primaryError instanceof Error ? primaryError.message : String(primaryError);
    console.log(`g1 primary pools listing failed (${primaryMessage}); trying the network-wide fallback`);
    poolsEndpoint = `${FALLBACK_POOLS_PATH}?dex=${DEX}`;
    for (let page = 1; page <= LIST_PAGES; page++) {
      const pageData = await cg.get<PoolListPage>(FALLBACK_POOLS_PATH, {
        dex: DEX,
        page: String(page),
      });
      const parsed = poolEntries(pageData);
      if (parsed.length === 0) break;
      entries.push(...parsed);
    }
  }
  const listed = entries.length;
  const candidates = preSelectCandidates(entries);

  // Seven-day ranking volume per candidate, one daily-candle call each. The
  // anchor is the last UTC day boundary with limit 8: exactly the seven
  // completed days plus the boundary candle the completed-window check
  // drops — the ranking window is never a partial day short.
  const nowSec = Math.floor(Date.now() / 1000);
  const lastUtcDayBoundary = Math.floor(nowSec / DAY_SECONDS) * DAY_SECONDS;
  const volumes = new Map<string, Dec>();
  for (const candidate of candidates) {
    const page = await cg.get<OhlcvPage>(
      `onchain/networks/${NETWORK}/pools/${candidate.poolAddress}/ohlcv/day`,
      {
        aggregate: "1",
        before_timestamp: String(lastUtcDayBoundary),
        currency: "usd",
        include_empty_intervals: "true",
        limit: "8",
      },
    );
    volumes.set(candidate.poolAddress, volume7dFromPage(page, nowSec).volume);
  }

  const prepared = new Map<string, PreparedPool>();
  for (const candidate of candidates) {
    prepared.set(candidate.poolAddress, await preparePool(rpc, candidate, volumes.get(candidate.poolAddress) ?? "0"));
  }

  const deps: DiscoveryDeps = {
    candidatePools: async () => [...prepared.values()].map((pool) => pool.ranking),
    positionMints: async (poolAddress) => {
      const pool = prepared.get(poolAddress);
      if (pool === undefined) throw new Error(`position mints requested for unlisted pool ${poolAddress}`);
      if (pool.summaries === null) await loadPositions(rpc, pool);
      return pool.mints;
    },
    readPosition: async (pool, positionMint) => {
      const context = prepared.get(pool.poolAddress);
      const summary = context?.summaries?.get(positionMint);
      if (context === undefined || summary === undefined) {
        throw new Error(`no prepared facts for position ${positionMint} in pool ${pool.poolAddress}`);
      }
      const inRange =
        context.pool.tickCurrentIndex >= summary.tickLowerIndex &&
        context.pool.tickCurrentIndex <= summary.tickUpperIndex;
      return {
        positionMint,
        positionAccount: summary.positionAccount,
        liquidityL: summary.liquidity,
        // The position's share of the pool's active liquidity (§6.5), exactly
        // "0" out of range; range bounds inclusive, matching rebalance.
        activeShare: inRange
          ? divDec(summary.liquidity.toString(), context.pool.liquidity.toString())
          : "0",
        inRange,
        vaultOwned: context.vaultHeldMints.has(positionMint),
        transferable: context.transferable.get(positionMint) ?? false,
        unsupportedExtensions: context.unsupported.get(positionMint) ?? [],
      };
    },
  };

  const selection = await deterministicCandidate(deps);
  const ranked = rankPools([...prepared.values()].map((pool) => pool.ranking));
  const screenedPositions = [...prepared.values()].reduce((sum, pool) => sum + pool.mints.length, 0);
  // The walk is lazy and stops at the first passing pool: only the ranked
  // pools whose positions were actually screened count toward the evidence.
  const screenedPoolCount = [...prepared.values()].filter((pool) => pool.summaries !== null).length;
  return {
    selection,
    ranked,
    listed,
    poolsEndpoint,
    screenedPositions,
    screenedPoolCount,
  };
}

/** Serializes the walk outcome into the sanitized evidence shape (addresses only). */
function evidencePayload(
  selection: CandidateSelection,
  ranked: PoolRanking[],
  listing: { endpoint: string; listed: number },
): string {
  return JSON.stringify({
    candidate: selection.ok
      ? {
          poolAddress: selection.candidate.pool.poolAddress,
          positionMint: selection.candidate.position.positionMint,
          activeShare: selection.candidate.position.activeShare,
        }
      : { failure: selection.failure.code },
    listing: { endpoint: listing.endpoint, listed: listing.listed },
    ranking: ranked.slice(0, EVIDENCE_RANKING_TOP).map((pool) => ({
      poolAddress: pool.poolAddress,
      volume7d: pool.volume7dB,
      feeTierIndex: pool.feeTierIndex,
      tickSpacing: pool.tickSpacing,
      cgTracked: pool.cgTracked,
      ...(pool.rejectedReason !== undefined ? { rejectedReason: pool.rejectedReason } : {}),
    })),
    rejections: selection.rejections,
  });
}

function printOutcome(selection: CandidateSelection, ranked: PoolRanking[], listed: number): void {
  console.log(`g1 listed ${listed} Orca pools, ${ranked.length} joined with chain state; ranked order (§2.1):`);
  for (const [index, pool] of ranked.entries()) {
    const flags = [
      pool.rejectedReason !== undefined ? `rejected: ${pool.rejectedReason}` : "fixed-fee",
      pool.cgTracked ? "cg-tracked" : "not_cg_tracked",
    ];
    console.log(`  #${index + 1} ${pool.poolAddress} 7d-vol ${pool.volume7dB} [${flags.join(", ")}]`);
  }
  console.log("rejection trail:");
  for (const rejection of selection.rejections) {
    console.log(`  ${rejection.poolAddress}: ${rejection.reason}`);
  }
  if (selection.ok) {
    const { pool, position } = selection.candidate;
    const sharePct = (Number(position.activeShare) * 100).toFixed(4);
    console.log(
      `candidate: pool ${pool.poolAddress} position mint ${position.positionMint} ` +
        `(account ${position.positionAccount}) activeShare ${position.activeShare} (${sharePct}%), ` +
        `liquidity ${position.liquidityL}, inRange ${position.inRange}, ` +
        `transferable ${position.transferable}, vaultOwned ${position.vaultOwned}`,
    );
  } else {
    console.log(`NO CANDIDATE: ${selection.failure.code} ${selection.failure.measured ?? ""}`);
  }
}

async function discoverAndRecord(): Promise<GateEvidence> {
  const rpc = RpcClient.fromEnv();
  const cg = new CoinGeckoClient({ apiKey: env("COINGECKO_API_KEY") ?? "" });
  cg.startRunBudget(RUN_BUDGET_CALLS);

  // Pool-scale reads can trip the provider's rate limit; retry transient
  // transport states only, backoff between attempts, rethrow otherwise.
  let discovery: DiscoveryRun;
  for (let attempt = 1; ; attempt++) {
    try {
      discovery = await runCandidateDiscovery(rpc, cg);
      break;
    } catch (error) {
      if (attempt >= RPC_TRANSIENT_RETRIES || !isTransientRpcError(error)) throw error;
      console.log(
        `g1 transient rpc failure (attempt ${attempt}): ${error instanceof Error ? error.message : String(error)}; retrying in ${RPC_RETRY_DELAY_MS / 1000}s`,
      );
      await delay(RPC_RETRY_DELAY_MS);
    }
  }
  const { selection, ranked, listed, poolsEndpoint, screenedPositions, screenedPoolCount } = discovery;
  printOutcome(selection, ranked, listed);
  const screenedBreadth =
    screenedPoolCount === 1
      ? `pool #1 of ${ranked.length} ranked`
      : `pools #1-${screenedPoolCount} of ${ranked.length} ranked`;

  const measured = selection.ok
    ? `candidate pool ${selection.candidate.pool.poolAddress}, position mint ` +
      `${selection.candidate.position.positionMint}, activeShare ${selection.candidate.position.activeShare} ` +
      `vs minDiscoveryActiveShare ${loadPolicy().minDiscoveryActiveShare}; ${screenedPositions} position(s) ` +
      `screened in ${screenedBreadth} (lazy walk) from ${listed} listed via GET /${poolsEndpoint}; ` +
      `rejections ${selection.rejections.length}; detail: ${evidencePayload(selection, ranked, { endpoint: poolsEndpoint, listed })}`
    : `no candidate: ${selection.failure.code}; ${screenedPositions} position(s) screened in ` +
      `${screenedBreadth} (lazy walk) from ${listed} listed via GET /${poolsEndpoint}; ` +
      `rejections ${selection.rejections.length}; ` +
      `detail: ${evidencePayload(selection, ranked, { endpoint: poolsEndpoint, listed })}`;

  return {
    ...meta,
    runAtUtc: new Date().toISOString(),
    verdict: selection.ok ? "pass" : "fail",
    measured,
  };
}

const INVOKED_DIRECTLY = (() => {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (INVOKED_DIRECTLY) {
  const verdict = await runGate(meta, discoverAndRecord);
  console.log(`g1-candidate: ${verdict}`);
  if (verdict === "fail") {
    process.exitCode = 1;
  }
}
