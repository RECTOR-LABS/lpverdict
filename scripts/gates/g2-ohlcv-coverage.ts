// Gate G2 (Task 7, SPEC-BE §6.15/§9.2): measures minute-OHLCV lag, swap and
// returned coverage, and retention against a top Orca pool, derives the
// Day-1 caps and the per-run volatility input, writes
// config/day1-caps.json (gate evidence only) and the dated gate evidence.
//
// Importing this module is side-effect free (tests import its helpers); the
// gate body runs only when the script is executed directly.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import {
  LAG_CAP_MAX_SECONDS,
  lagCapSeconds,
  oneMinuteP95Bps,
  p95NearestRank,
  type Day1Caps,
  type Dec,
} from "../../src/econ/thresholds";
import { CoinGeckoClient } from "../../src/providers/coingecko";
import type { GateEvidence } from "../../src/schema/gate";
import { env, runGate } from "./lib";

const NETWORK = "solana";
const DEX = "orca";
/** Measurement-pool endpoints verified against the public docs (2026-12-04). */
const PRIMARY_POOLS_PATH = `onchain/networks/${NETWORK}/dexes/${DEX}/pools`;
const FALLBACK_POOLS_PATH = `onchain/networks/${NETWORK}/pools`;
const minuteOhlcvPath = (poolAddress: string): string =>
  `onchain/networks/${NETWORK}/pools/${poolAddress}/ohlcv/minute`;

const LAG_SAMPLES = 30;
const LAG_SAMPLE_GAP_MS = 20_500;
const LAG_PAGE_LIMIT = "1000";
/** A lag sample whose page holds no closed candle: the whole page window is the lower bound. */
const NO_CANDLE_LAG_LOWER_BOUND_S = 60_000;

const HISTORY_WINDOW_DAYS = 28;
const OHLCV_PAGE_LIMIT = "1000";
const OHLCV_MAX_PAGES = 60;
export const EXPECTED_BARS_7D = 7 * 24 * 60;
const DAY_SECONDS = 86_400;
const SWAP_COVERAGE_FLOOR = 0.5;

/** Structural slice of the CoinGecko client the gate needs (tests stub it). */
export interface PoolSource {
  get(path: string, params?: Record<string, string>): Promise<unknown>;
}

/** One closed minute candle of the pool's base-token USD chart. */
export interface Candle {
  openTimeSec: number;
  close: Dec;
  volumeUsd: number;
}

interface OhlcvPage {
  data?: { attributes?: { ohlcv_list?: unknown } };
}

export interface PoolListPage {
  data?: unknown;
}

function ohlcvRows(page: OhlcvPage): unknown[][] {
  const list = page.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list)) {
    throw new Error("coingecko ohlcv page missing data.attributes.ohlcv_list");
  }
  return list.filter((row): row is unknown[] => Array.isArray(row));
}

/**
 * Coerces ohlcv rows ([openTs, o, h, l, c, v], newest first) into closed
 * minute candles: a candle closes at open + 60s, so the in-progress candle
 * is dropped. Rows with unusable numbers are counted, not fatal.
 */
export function candlesFromRows(
  rows: unknown[][],
  nowSec: number,
): { candles: Candle[]; invalidRows: number } {
  const candles: Candle[] = [];
  let invalidRows = 0;
  for (const row of rows) {
    if (row.length < 6) {
      invalidRows += 1;
      continue;
    }
    const openTimeSec = Number(row[0]);
    const close = Number(row[4]);
    const volumeUsd = Number(row[5]);
    if (!Number.isFinite(openTimeSec) || !Number.isFinite(close) || !Number.isFinite(volumeUsd)) {
      invalidRows += 1;
      continue;
    }
    if (openTimeSec + 60 > nowSec) continue;
    candles.push({ openTimeSec, close: String(close), volumeUsd });
  }
  return { candles, invalidRows };
}

/** Keeps the first candle seen per open time; later copies are page-boundary repeats. */
export function dedupeCandles(candles: Candle[]): { candles: Candle[]; duplicates: number } {
  const seen = new Set<number>();
  const kept: Candle[] = [];
  let duplicates = 0;
  for (const candle of candles) {
    if (seen.has(candle.openTimeSec)) {
      duplicates += 1;
      continue;
    }
    seen.add(candle.openTimeSec);
    kept.push(candle);
  }
  return { candles: kept, duplicates };
}

/**
 * Lag of the feed: now − close of the newest completed minute candle,
 * clamped at 0 (a provider clock ahead of ours means no lag). With no closed
 * candle in the page, the full page window is returned as a lower bound.
 */
export function lagFromPage(page: OhlcvPage, nowSec: number): number {
  let newestClosedClose = Number.NEGATIVE_INFINITY;
  for (const row of ohlcvRows(page)) {
    const openTimeSec = Number(row[0]);
    if (!Number.isFinite(openTimeSec)) continue;
    const closeTimeSec = openTimeSec + 60;
    if (closeTimeSec <= nowSec && closeTimeSec > newestClosedClose) {
      newestClosedClose = closeTimeSec;
    }
  }
  if (newestClosedClose === Number.NEGATIVE_INFINITY) return NO_CANDLE_LAG_LOWER_BOUND_S;
  return Math.max(0, nowSec - newestClosedClose);
}

function poolAddressFrom(page: PoolListPage, requireDex?: string): string {
  const data = page.data;
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error("coingecko pool page has no pools");
  }
  const first = data[0] as {
    attributes?: { address?: unknown };
    relationships?: { dex?: { data?: { id?: unknown } } };
  };
  if (requireDex !== undefined && first.relationships?.dex?.data?.id !== requireDex) {
    throw new Error(`pool filter mismatch: top pool is not dex "${requireDex}"`);
  }
  const address = first.attributes?.address;
  if (typeof address !== "string" || address === "") {
    throw new Error("coingecko pool page missing attributes.address");
  }
  return address;
}

/**
 * Resolves the measurement pool: the verified dexes endpoint first, the
 * network pools endpoint (with the dex filter) as fallback. The confirmed
 * path is returned for the evidence. The fallback page is checked to really
 * be an orca pool — a network-wide list that ignores the filter param would
 * otherwise hand back a foreign pool silently.
 */
export async function resolveMeasurementPool(
  source: PoolSource,
): Promise<{ poolAddress: string; endpoint: string }> {
  try {
    const page = (await source.get(PRIMARY_POOLS_PATH, {
      page: "1",
    })) as PoolListPage;
    return {
      poolAddress: poolAddressFrom(page),
      endpoint: `GET /${PRIMARY_POOLS_PATH}?page=1`,
    };
  } catch (primaryError) {
    const primaryMessage =
      primaryError instanceof Error ? primaryError.message : String(primaryError);
    const page = await source
      .get(FALLBACK_POOLS_PATH, { dex: DEX })
      .then((value) => value as PoolListPage)
      .catch((fallbackError: unknown) => {
        const fallbackMessage =
          fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
        throw new Error(
          `both measurement-pool endpoints failed — primary: ${primaryMessage}; fallback: ${fallbackMessage}`,
        );
      });
    try {
      return {
        poolAddress: poolAddressFrom(page, DEX),
        endpoint: `GET /${FALLBACK_POOLS_PATH}?dex=${DEX}`,
      };
    } catch (fallbackError) {
      const fallbackMessage =
        fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      throw new Error(
        `both measurement-pool endpoints failed — primary: ${primaryMessage}; fallback: ${fallbackMessage}`,
      );
    }
  }
}

/**
 * Coverage, retention and per-run volatility input over the measured bars
 * (§6.15). Coverage counts the trailing 10080 completed minutes (7 × 24 ×
 * 60): returned coverage against that grid, swap coverage as minutes with
 * USD volume > 0. Retention is how many whole days the candles reach back;
 * a shorter horizon yields the largest complete horizon instead. The
 * volatility p95 needs ≥30 in-window bars — a thinner window cannot anchor
 * r1mP95Bps and throws (gate fail evidence).
 */
export function summarizeBars(
  candles: Candle[],
  nowSec: number,
): {
  returnedCoverage7d: number;
  swapCoverage: number;
  retentionDays: number;
  largestCompleteHorizonDays: number | null;
  r1mP95Bps: number;
} {
  const ordered = [...candles].sort((a, b) => a.openTimeSec - b.openTimeSec);
  if (ordered.length === 0) throw new Error("no minute candles returned — nothing to summarize");
  const lastClosedOpen = Math.floor(nowSec / 60) * 60 - 60;
  const windowStartOpen = lastClosedOpen - (EXPECTED_BARS_7D - 1) * 60;
  const inWindow = ordered.filter(
    (c) => c.openTimeSec >= windowStartOpen && c.openTimeSec <= lastClosedOpen,
  );
  const swapBars = inWindow.filter((c) => c.volumeUsd > 0).length;
  const oldestOpen = ordered[0]!.openTimeSec;
  const retentionDays = Math.floor((nowSec - oldestOpen) / DAY_SECONDS);
  return {
    returnedCoverage7d: inWindow.length / EXPECTED_BARS_7D,
    swapCoverage: swapBars / EXPECTED_BARS_7D,
    retentionDays,
    largestCompleteHorizonDays: retentionDays >= HISTORY_WINDOW_DAYS ? null : retentionDays,
    r1mP95Bps: oneMinuteP95Bps(inWindow.map((c) => ({ close: c.close }))),
  };
}

/**
 * Pages minute OHLCV back from `anchorSec` until an empty page, the 28-day
 * horizon, or the provider stops advancing — via the documented recipe
 * before_timestamp = oldest returned timestamp − 1. Empty-interval filling
 * is requested so returned coverage measures the provider grid, not swap
 * density.
 */
async function fetchHistory(
  source: PoolSource,
  poolAddress: string,
  anchorSec: number,
): Promise<{ candles: Candle[]; duplicates: number; invalidRows: number; pages: number }> {
  let before = anchorSec;
  let lastOldestOpen = Number.POSITIVE_INFINITY;
  const all: Candle[] = [];
  let duplicates = 0;
  let invalidRows = 0;
  let pages = 0;
  for (;;) {
    if (pages >= OHLCV_MAX_PAGES) {
      throw new Error(
        `OHLCV pagination exceeded ${OHLCV_MAX_PAGES} pages for 28 days of minute bars`,
      );
    }
    const page = (await source.get(minuteOhlcvPath(poolAddress), {
      aggregate: "1",
      before_timestamp: String(before),
      currency: "usd",
      include_empty_intervals: "true",
      limit: OHLCV_PAGE_LIMIT,
      token: "base",
    })) as OhlcvPage;
    pages += 1;
    const rows = ohlcvRows(page);
    if (rows.length === 0) break;
    let oldestOpen = Number.POSITIVE_INFINITY;
    for (const row of rows) {
      const ts = Number(row[0]);
      if (Number.isFinite(ts) && ts < oldestOpen) oldestOpen = ts;
    }
    const parsed = candlesFromRows(rows, anchorSec);
    invalidRows += parsed.invalidRows;
    const deduped = dedupeCandles(parsed.candles);
    duplicates += deduped.duplicates;
    all.push(...deduped.candles);
    if (anchorSec - oldestOpen >= HISTORY_WINDOW_DAYS * DAY_SECONDS) break;
    if (oldestOpen >= lastOldestOpen) break;
    lastOldestOpen = oldestOpen;
    before = oldestOpen - 1;
  }
  return { candles: all, duplicates, invalidRows, pages };
}

const CAPS_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../../config/day1-caps.json");

function writeCaps(caps: Day1Caps): void {
  mkdirSync(dirname(CAPS_FILE), { recursive: true });
  writeFileSync(CAPS_FILE, `${JSON.stringify(caps, null, 2)}\n`, "utf8");
}

const PASS_CRITERION =
  "Minute-OHLCV p95 lag (≥30 one-minute samples) within cap (measured p95 + 60s, capped 300s); " +
  "swap-minute coverage ≥50%; ≥28-day retention, or the largest complete horizon is measured and disclosed.";
const FAIL_ACTION =
  "Degrade (fallback horizon disclosed in caps and evidence) or re-target before Day 7 — " +
  "surface to RECTOR, never silently proceed";

const meta: Omit<GateEvidence, "verdict" | "measured" | "runAtUtc"> = {
  gate: "g2-ohlcv-coverage",
  passCriterion: PASS_CRITERION,
  failAction: FAIL_ACTION,
  inputs: [
    "pro-api.coingecko.com GET /onchain/networks/solana/dexes/orca/pools?page=1 (fallback GET /onchain/networks/solana/pools?dex=orca)",
    "pro-api.coingecko.com GET /onchain/networks/solana/pools/<address>/ohlcv/minute",
    "COINGECKO_API_KEY (header only, never URL)",
  ],
};

/** History-mode budget (§7.2): ≤100 calls covers 31 + ~42 pages with retry margin. */
const RUN_BUDGET_CALLS = 100;

async function measureAndWriteCaps(): Promise<GateEvidence> {
  const client = new CoinGeckoClient({ apiKey: env("COINGECKO_API_KEY") ?? "" });
  client.startRunBudget(RUN_BUDGET_CALLS);

  const { poolAddress, endpoint } = await resolveMeasurementPool(client);

  // Lag: 30 samples ≥20s apart (~10 min wall clock), each the pool's newest
  // completed minute candle vs. now. The reference time is taken at the
  // response so a flap-retried sample is measured against the moment its
  // data actually arrived.
  const lags: number[] = [];
  for (let i = 0; i < LAG_SAMPLES; i++) {
    if (i > 0) await sleep(LAG_SAMPLE_GAP_MS);
    const page = (await client.get(minuteOhlcvPath(poolAddress), {
      aggregate: "1",
      before_timestamp: String(Math.floor(Date.now() / 1000)),
      currency: "usd",
      limit: LAG_PAGE_LIMIT,
      token: "base",
    })) as OhlcvPage;
    const nowSec = Math.floor(Date.now() / 1000);
    const lag = lagFromPage(page, nowSec);
    lags.push(lag);
    console.log(`g2 lag sample ${i + 1}/${LAG_SAMPLES}: ${lag}s`);
  }
  const measuredP95LagSeconds = p95NearestRank(lags);

  // Coverage, retention and r1m p95 from one 28-day page-back walk.
  const anchorSec = Math.floor(Date.now() / 1000);
  const history = await fetchHistory(client, poolAddress, anchorSec);
  const summary = summarizeBars(history.candles, anchorSec);

  const caps: Day1Caps = {
    measuredAtUtc: new Date().toISOString(),
    sampleCount: lags.length,
    measuredP95LagSeconds,
    lagCapSeconds: lagCapSeconds(measuredP95LagSeconds),
    lagCapMaxSeconds: LAG_CAP_MAX_SECONDS,
    swapCoverage: summary.swapCoverage,
    returnedCoverage7d: summary.returnedCoverage7d,
    retentionDays: summary.retentionDays,
    largestCompleteHorizonDays: summary.largestCompleteHorizonDays,
    r1mP95Bps: summary.r1mP95Bps,
  };
  writeCaps(caps);

  const lagPass = caps.sampleCount >= 30 && caps.measuredP95LagSeconds <= caps.lagCapSeconds;
  const coveragePass = caps.swapCoverage >= SWAP_COVERAGE_FLOOR;
  const retentionPass =
    caps.retentionDays >= HISTORY_WINDOW_DAYS || caps.largestCompleteHorizonDays !== null;
  const verdict = lagPass && coveragePass && retentionPass ? "pass" : "fail";

  const horizonNote =
    caps.largestCompleteHorizonDays === null
      ? ""
      : ` (largest complete horizon ${caps.largestCompleteHorizonDays}d disclosed)`;
  const measured =
    `pool ${poolAddress} via ${endpoint}; ` +
    `lag p95 ${caps.measuredP95LagSeconds}s vs cap ${caps.lagCapSeconds}s over ${caps.sampleCount} samples: ${lagPass ? "ok" : "FAIL"}; ` +
    `swap coverage ${(caps.swapCoverage * 100).toFixed(2)}% (floor 50%): ${coveragePass ? "ok" : "FAIL"}; ` +
    `returned 7d coverage ${(caps.returnedCoverage7d * 100).toFixed(2)}%; ` +
    `retention ${caps.retentionDays}d${horizonNote}: ${retentionPass ? "ok" : "FAIL"}; ` +
    `r1m p95 ${caps.r1mP95Bps} bps; pages ${history.pages}, duplicate timestamps ${history.duplicates}, invalid rows ${history.invalidRows}`;

  return { ...meta, runAtUtc: new Date().toISOString(), verdict, measured };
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
  const verdict = await runGate(meta, measureAndWriteCaps);
  console.log(`g2-ohlcv-coverage: ${verdict}`);
  if (verdict === "fail") {
    process.exitCode = 1;
  }
}
