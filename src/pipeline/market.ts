/**
 * Market-data ingestion, data-quality controls, orientation and price
 * tolerance (Task 27; SPEC-BE §7.1, §7.2, §7.3, §6.15, §10.1).
 *
 * One `loadMarketData` call assembles everything the scenario engine needs
 * about the verdict pool's market:
 *
 * - **Orientation (§7.1)** — the CoinGecko pool-info `included` block names
 *   `base_token_address`/`quote_token_address`; those are mapped onto the
 *   Orca A/B mints **by mint address and decimals, never symbol** (a
 *   swapped-symbol CoinGecko record still maps). A mapping that cannot be
 *   verified is a typed failure (`POOL_PRICE_MISMATCH`,
 *   `orientation_unverified`) — it never guesses.
 * - **OHLCV (§7.2)** — `currency=token` (price and volume in the pool's
 *   quote token B, directly comparable with the sqrt-price path),
 *   `aggregate=1`, `include_empty_intervals=true`, `limit=1000`, paged back
 *   with `before_timestamp = oldest − 1`. Missing intervals (pool younger
 *   than the span, provider holes) are synthesized as `missing: true` bars
 *   with a flat forward-filled price, so the expected grid is contiguous
 *   and coverage math stays honest.
 * - **Per-run τ (§6.15)** — `tauBps = toleranceTau(oneMinuteP95Bps(observable
 *   bars), caps.lagCapSeconds)` from this pool's own provider-returned bars
 *   (synthesized missing bars carry flat zero-return prices and would
 *   corrupt the p95); the gate-written `r1mP95Bps` is measurement-pool
 *   evidence only.
 * - **Candle-versus-now (§7.1)** — latest *completed* close vs the current
 *   `sqrt_price`, within τ or the typed `POOL_PRICE_MISMATCH`.
 * - **Data quality (§7.3)** — named, unit-tested controls:
 *   `validateTradeStream` (duplicate trade IDs, nonmonotonic block times,
 *   repeated timestamps), `validateCandles` (overlapping candles, repeated
 *   timestamps, missing expected bars), `assertBase58`. Findings are
 *   surfaced on `MarketData.dataQuality` — never silently dropped
 *   (volume.ts deliberately collapses duplicates fail-closed; this module
 *   is what reports them).
 * - **Anomaly sample (§6.7/§7.2)** — trades requested with
 *   `include_anomalous=true`, bounded at 10 pages, cached per UTC day in a
 *   module-level map. Volumes handed to `analyzeAnomalySample` carry the
 *   same B × 10^((dA+dB)/2) convention as its notional: the scale is
 *   irrational whenever `dA + dB` is odd, so it goes through `sqrtDec` (a
 *   Dec-level integer square root) — never a decimal shift.
 * - **USD prices** — `GET /onchain/simple/networks/solana/token_price/…`
 *   for wrapped SOL, A, B and the caller-supplied reward mints. Unpriced
 *   reward mints are simply absent from `rewardUsds` (the rewards module
 *   excludes them as unpriceable); a missing SOL/A/B price throws — the
 *   run cannot denominate economics. `usdFetchedAtUtc` pins the provenance
 *   instant: the snapshot carries the computation instant, and the engine
 *   owns any receipt-assembly re-anchoring.
 * - **Token risk** — `GET /onchain/networks/solana/tokens/<base>/info`
 *   holder context (beta data). Unknown stays unknown (`null`); the one
 *   text field leaving this module is sanitized as untrusted text.
 *
 * §6.15 coverage/threshold aggregation (returned/swap coverage, complete
 * windows, lag) stays with the engine's `checkThresholds` — this module
 * reports `coverageDays`, the measured `lagSeconds` (age of the newest
 * bar the provider returned, so a stale feed ages the gate) and the τ
 * pair those rows need. `loadMarketData` gates only the §7.1 checks it
 * owns: orientation and candle-versus-now.
 */

import { address } from "@solana/kit";

import {
  analyzeAnomalySample,
  type AnomalyResult,
  type Trade,
} from "@/econ/anomaly";
import { lvrCoverageGate } from "@/econ/lvr";
import {
  MIN_BARS_FOR_P95,
  loadCaps,
  oneMinuteP95Bps,
  toleranceTau,
  type Day1Caps,
} from "@/econ/thresholds";
import type { Bar } from "@/econ/tir";
import {
  addDec,
  cmpDec,
  divDec,
  mulDec,
  sqrtDec,
  sqrtPriceX64ToPrice,
  type Dec,
} from "@/econ/units";
import {
  completeWindows,
  volumeQuantiles,
  type Window,
} from "@/econ/volume";
import type { GateFailure } from "@/econ/verdict";
import type { CoinGeckoClient } from "@/providers/coingecko";
import { CursorFailureError } from "@/providers/coingecko";
import type { PoolState } from "@/schema/receipt";

/** CoinGecko onchain network this pipeline runs against. */
const NETWORK = "solana";
/** Wrapped SOL mint: the "sol" leg of the §7.1 USD price surface. */
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
/** Complete-horizon span ceiling (§7.2: ≥4 seven-day windows ⇒ 28 days). */
const HISTORY_SPAN_DAYS_MAX = 28;
const OHLCV_PAGE_LIMIT = "1000";
/** §7.2/§6.7: the bounded anomaly sample never exceeds ten pages. */
const TRADE_SAMPLE_MAX_PAGES = 10;
const ANOMALY_WINDOW_SECONDS = 86_400;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_DAY = 1440;
/** Longest sanitized untrusted metadata string this module emits. */
const MAX_METADATA_CHARS = 240;

const poolInfoPath = (poolAddress: string): string =>
  `onchain/networks/${NETWORK}/pools/${poolAddress}/info`;
const ohlcvPath = (poolAddress: string): string =>
  `onchain/networks/${NETWORK}/pools/${poolAddress}/ohlcv/minute`;
const tradesPath = (poolAddress: string): string =>
  `onchain/networks/${NETWORK}/pools/${poolAddress}/trades`;
const tokenPricePath = (addresses: string[]): string =>
  `onchain/simple/networks/${NETWORK}/token_price/${addresses.join(",")}`;
const tokenInfoPath = (mint: string): string =>
  `onchain/networks/${NETWORK}/tokens/${mint}/info`;

/* ───────────────────────── produced types ───────────────────────── */

export type MarketData = {
  bars: Bar[];
  completeWindows: Window[];
  quantiles: { q25: Dec; q50: Dec; q75: Dec } | null;
  low7: Dec;
  high7: Dec;
  anomaly: AnomalyResult;
  /**
   * The §6.7 inputs `anomaly` was derived from, exposed verbatim so the
   * §9.3 gate (Task 31) re-derives its reconciliation from the identical
   * sample instead of re-fetching (§7.2 quota; the UTC-day cache stays the
   * one sample per day). Trades carry raw base units; volumes carry the
   * B × 10^((dA+dB)/2) match-scale convention through `sqrtDec` — never a
   * decimal shift.
   */
  anomalyInputs: {
    sample: Trade[];
    candleByMinute: Map<number, { low: Dec; high: Dec }>;
    ohlcvVolumeB: Dec;
    sampledWindowVolumeB: Dec;
  };
  coverageDays: {
    dayUtc: string;
    returnedCoverage: Dec;
    swapCoverage: Dec;
    lagSeconds: number;
  }[];
  orientation: { baseMint: string; quoteMint: string; decimalsA: number; decimalsB: number };
  horizonDays: number;
  horizonDisclosure: string | null;
  tauBps: Dec;
  /**
   * Run-level §6.15 lag row input: age of the newest bar the provider
   * returned (candle open + 60s against the run clock). What
   * `checkThresholds` gates against `caps.lagCapSeconds` — also the
   * current UTC day's `coverageDays` row value.
   */
  lagSeconds: number;
  usdPrices: { solUsd: Dec; aUsd: Dec; bUsd: Dec; rewardUsds: Record<string, Dec> };
  /** Provenance: instant the CoinGecko price surface was fetched (§4/§7.2). */
  usdFetchedAtUtc: string;
  tokenRisk: { address: string; holderContext: string } | null;
  lvrGate: { enabled: boolean; reason?: string };
  priceBperA: (t: Trade) => Dec;
  /** §7.3 findings, surfaced for the caller — never silently dropped. */
  dataQuality: { tradeFindings: string[]; candleFindings: string[] };
};

export type MarketDataResult =
  | { ok: true; data: MarketData }
  | { ok: false; failure: GateFailure };

export interface MarketDataDeps {
  /** CoinGecko evidence adapter (Task 6); fixture mode resolves everything offline. */
  cg: Pick<CoinGeckoClient, "get" | "paginate">;
  /** ISO-8601 UTC clock, injectable for deterministic tests. */
  nowUtc?(): string;
  /** Gate-written Day-1 caps (defaults to `loadCaps()`); τ uses its lag cap. */
  caps?: Day1Caps;
  /** OHLCV span in whole days (defaults to the retention the caps measured, ≤28). */
  spanDays?: number;
  /** Reward mints to price alongside SOL/A/B (engine wires the snapshot's active rewards). */
  rewardMints?: string[];
}

/* ───────────────────────── §7.3 data-quality controls ───────────────────────── */

/** Minimal stream entry the trade-stream controls inspect. */
export type TradeStreamEntry = { tradeId: string; blockTimeUtc: number };

/**
 * CoinGecko pool trades arrive newest-first. Findings (§7.3):
 * `duplicate_trade_id_<n>` — the same trade id twice; `nonmonotonic_block_time_<n>`
 * — a trade newer than its predecessor in a newest-first stream;
 * `repeated_timestamp_<n>` — distinct trades sharing a block time (same-second
 * swaps are legitimate pool state, so this surfaces without failing the run).
 */
export function validateTradeStream(trades: TradeStreamEntry[]): string[] {
  let duplicates = 0;
  let nonmonotonic = 0;
  const seenIds = new Set<string>();
  const timestamps = new Map<number, number>();
  for (let i = 0; i < trades.length; i++) {
    const trade = trades[i]!;
    if (seenIds.has(trade.tradeId)) duplicates += 1;
    else seenIds.add(trade.tradeId);
    timestamps.set(trade.blockTimeUtc, (timestamps.get(trade.blockTimeUtc) ?? 0) + 1);
    if (i > 0 && trade.blockTimeUtc > trades[i - 1]!.blockTimeUtc) nonmonotonic += 1;
  }
  let repeated = 0;
  for (const count of timestamps.values()) repeated += Math.max(0, count - 1);

  const findings: string[] = [];
  if (duplicates > 0) findings.push(`duplicate_trade_id_${duplicates}`);
  if (nonmonotonic > 0) findings.push(`nonmonotonic_block_time_${nonmonotonic}`);
  if (repeated > 0) findings.push(`repeated_timestamp_${repeated}`);
  return findings;
}

/**
 * Candle-grid findings (§7.3) over minute bars:
 * `repeated_timestamp_<n>` — two bars on the same interval open (volume.ts
 * collapses these fail-closed, shortening a window; this reports them);
 * `overlapping_candle_<n>` — off-grid interval starts and sub-minute spacing,
 * whose intervals intersect; `missing_expected_bar_<n>` — explicit
 * `missing: true` bars plus contiguous-span gaps between returned bars.
 */
export function validateCandles(bars: Bar[]): string[] {
  const sorted = [...bars].sort((a, b) => a.intervalStartUtc - b.intervalStartUtc);
  let repeated = 0;
  let overlaps = 0;
  let missing = 0;
  const opens = new Map<number, number>();
  for (const bar of sorted) {
    if (bar.intervalStartUtc % SECONDS_PER_MINUTE !== 0) overlaps += 1;
    opens.set(bar.intervalStartUtc, (opens.get(bar.intervalStartUtc) ?? 0) + 1);
    if (bar.missing) missing += 1;
  }
  for (const count of opens.values()) repeated += Math.max(0, count - 1);
  for (let i = 1; i < sorted.length; i++) {
    const diff = sorted[i]!.intervalStartUtc - sorted[i - 1]!.intervalStartUtc;
    if (diff === 0) continue; // repeated, already counted above
    if (diff < SECONDS_PER_MINUTE) overlaps += 1;
    else if (diff > SECONDS_PER_MINUTE) missing += Math.ceil(diff / SECONDS_PER_MINUTE) - 1;
  }

  const findings: string[] = [];
  if (repeated > 0) findings.push(`repeated_timestamp_${repeated}`);
  if (overlaps > 0) findings.push(`overlapping_candle_${overlaps}`);
  if (missing > 0) findings.push(`missing_expected_bar_${missing}`);
  return findings;
}

/**
 * §7.3 base58 address validation — every address this module fetches by is
 * checked before use; a malformed address is caller garbage and throws
 * (routes map it to 4xx).
 */
export function assertBase58(addresses: string[]): void {
  for (const candidate of addresses) {
    try {
      address(candidate);
    } catch {
      throw new Error(`not a valid base58 Solana address: ${candidate}`);
    }
  }
}

/* ───────────────────────── price surface ───────────────────────── */

/** `10^k` as a canonical `Dec` (negative k shifts under the decimal point). */
function pow10Dec(k: number): Dec {
  if (!Number.isInteger(k)) throw new RangeError(`exponent must be an integer, got ${k}`);
  return k >= 0 ? `1${"0".repeat(k)}` : `0.${"0".repeat(-k - 1)}1`;
}

/**
 * Per-trade price of A in B (§7.1, the G3 pair — Task 31's gate consumes
 * this helper directly): input A `(toRawB/fromRawA) × 10^(decimalsA−decimalsB)`,
 * input B `(fromRawB/toRawA) × 10^(decimalsA−decimalsB)`. Both directions
 * divide the same raw legs, so a mid-candle trade prices identically either
 * way, and raw legs keep the convention the anomaly notional relies on.
 */
export function priceBperA(t: Trade, decimalsA: number, decimalsB: number, mintA: string): Dec {
  const shift = pow10Dec(decimalsA - decimalsB);
  const ratio =
    t.inputMint === mintA
      ? divDec(t.amountOutRaw.toString(), t.amountInRaw.toString())
      : divDec(t.amountInRaw.toString(), t.amountOutRaw.toString());
  return mulDec(ratio, shift);
}

/* ───────────────────────── horizon (§6.7) ───────────────────────── */

/**
 * The mandatory horizon is seven days; if minute retention cannot complete
 * one, the largest complete horizon is used and disclosed. `days` is the
 * largest `h ≤ 7` with at least one complete `h`-day UTC window, floored at
 * 1 — a grid too thin for even one complete day still yields a horizon of
 * 1, disclosed, and the §6.15 coverage gates fire downstream.
 */
export function resolveHorizon(bars: Bar[]): { days: number; disclosure: string | null } {
  for (let days = 7; days >= 1; days--) {
    if (completeWindows(bars, days).length > 0) {
      return days === 7
        ? { days, disclosure: null }
        : {
            days,
            disclosure: `minute retention supports only a ${days}-day complete horizon; the mandatory seven-day horizon is unavailable (§6.7)`,
          };
    }
  }
  return {
    days: 1,
    disclosure:
      "minute retention supports less than one complete day; the verdict horizon is reduced to 1 day (§6.7)",
  };
}

/* ───────────────────────── CoinGecko shapes ───────────────────────── */

interface OhlcvPage {
  data?: { attributes?: { ohlcv_list?: unknown } };
}

interface PoolTokensInfo {
  data?: unknown;
  included?: unknown;
}

interface TokenPriceResponse {
  data?: { attributes?: { token_prices?: unknown } };
}

/** Provider numbers arrive as JSON floats; pin them to plain decimal strings. */
function numToDec(n: number): Dec {
  const s = String(n);
  if (/^-?\d+(\.\d+)?$/.test(s)) return s;
  // Beyond ±1e21 both String() and toFixed() go exponential ("1e+21"); such
  // doubles are integral, so the BigInt rendering is exact and never
  // exponential — parseExact downstream must always accept it.
  if (Math.abs(n) >= 1e21) return BigInt(n).toString();
  return n.toFixed(12);
}

/**
 * CoinGecko trade amounts are human decimals of the token; the Task 13
 * trade shape needs raw base units. A provider amount with more fractional
 * digits than the token's decimals is corruption and throws.
 */
function humanToRaw(amount: string, decimals: number): bigint {
  if (!/^\d+(\.\d+)?$/.test(amount)) {
    throw new Error(`coingecko trade amount is not a plain nonnegative decimal: ${amount}`);
  }
  const [intPart, fracPart = ""] = amount.split(".");
  if (fracPart.length > decimals) {
    throw new Error(
      `coingecko trade amount precision ${fracPart.length} exceeds the token's ${decimals} decimals: ${amount}`,
    );
  }
  return BigInt(intPart + fracPart.padEnd(decimals, "0"));
}

/** Untrusted metadata leaves this module as bounded, control-char-free text. */
function sanitizeText(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_METADATA_CHARS);
}

/**
 * Runtime narrowing for outside-controlled JSON: `null` unless a plain
 * object, so member reads stay checked (`typeof`/`in` guards at each use).
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "") {
    throw new Error(`coingecko response field ${what} is missing or not a string`);
  }
  return value;
}

/**
 * §7.1 orientation proof: the pool-info `included` block names the pool's
 * registered base/quote; both must equal the Orca mints exactly, and the
 * token records must carry matching decimals — all by address, never
 * symbol (a swapped-symbol record still maps). Returns the base token's
 * (untrusted) symbol for the risk context, or null when unverifiable.
 */
function verifyOrientation(
  raw: PoolTokensInfo,
  pool: PoolState,
): { baseSymbol: string } | null {
  const records = Array.isArray(raw.data) ? raw.data : [];
  const included = Array.isArray(raw.included) ? raw.included : [];
  const poolAttrs = asRecord(asRecord(included[0])?.attributes);
  const baseMint = poolAttrs?.base_token_address;
  const quoteMint = poolAttrs?.quote_token_address;
  if (typeof baseMint !== "string" || typeof quoteMint !== "string") return null;
  if (baseMint !== pool.mints.a.address || quoteMint !== pool.mints.b.address) return null;

  const byAddress = new Map<string, { decimals: number; symbol: string }>();
  for (const record of records) {
    const attrs = asRecord(asRecord(record)?.attributes);
    const mint = attrs?.address;
    const decimals = attrs?.decimals;
    if (typeof mint !== "string" || typeof decimals !== "number") continue;
    const symbol = attrs?.symbol;
    byAddress.set(mint, {
      decimals,
      symbol: typeof symbol === "string" ? symbol : "",
    });
  }
  const recordA = byAddress.get(pool.mints.a.address);
  const recordB = byAddress.get(pool.mints.b.address);
  if (recordA === undefined || recordB === undefined) return null;
  if (recordA.decimals !== pool.mints.a.decimals) return null;
  if (recordB.decimals !== pool.mints.b.decimals) return null;
  return { baseSymbol: recordA.symbol };
}

function toTrade(raw: unknown, decimalsByMint: Map<string, number>): Trade {
  const entry = asRecord(raw);
  const attrs = asRecord(entry?.attributes);
  if (entry === null || attrs === null) {
    throw new Error("coingecko trade page entry missing attributes");
  }
  const fromMint = str(attrs.from_token_address, "from_token_address");
  const toMint = str(attrs.to_token_address, "to_token_address");
  const decimalsIn = decimalsByMint.get(fromMint);
  const decimalsOut = decimalsByMint.get(toMint);
  if (decimalsIn === undefined || decimalsOut === undefined) {
    throw new Error(`coingecko pool trade feed references a foreign mint: ${fromMint} / ${toMint}`);
  }
  const blockTimeUtc = Math.floor(Date.parse(str(attrs.block_timestamp, "block_timestamp")) / 1000);
  if (!Number.isInteger(blockTimeUtc)) {
    throw new Error(`coingecko trade block_timestamp is not a parseable instant: ${String(attrs.block_timestamp)}`);
  }
  return {
    tradeId: str(entry.id, "trade id"),
    inputMint: fromMint,
    amountInRaw: humanToRaw(str(attrs.from_token_amount, "from_token_amount"), decimalsIn),
    amountOutRaw: humanToRaw(str(attrs.to_token_amount, "to_token_amount"), decimalsOut),
    blockTimeUtc,
    anomalous: attrs.is_anomalous === true,
  };
}

/* ───────────────────────── grid assembly ───────────────────────── */

/**
 * Loads the pool's minute OHLCV (`currency=token`) back from `nowSec` to
 * `gridStart`, pages via `before_timestamp = oldest − 1`, drops the
 * in-progress candle, and synthesizes `missing: true` bars over the
 * expected grid — flat forward-filled prices, zero volume. The page ceiling
 * is the grid's page count plus one: the run-budget ceiling (§7.2) remains
 * the real limit the engine arms.
 */
async function loadOhlcvBars(
  cg: Pick<CoinGeckoClient, "get">,
  poolAddress: string,
  nowSec: number,
  gridStart: number,
  lastCompletedOpen: number,
  expectedMinutes: number,
): Promise<Bar[]> {
  const maxPages = Math.ceil(expectedMinutes / 1000) + 1;
  const returned = new Map<number, Bar>();
  let before = nowSec;
  for (let page = 0; page < maxPages; page++) {
    const raw = await cg.get<OhlcvPage>(ohlcvPath(poolAddress), {
      aggregate: "1",
      currency: "token",
      include_empty_intervals: "true",
      limit: OHLCV_PAGE_LIMIT,
      before_timestamp: String(before),
    });
    const list = raw.data?.attributes?.ohlcv_list;
    if (!Array.isArray(list)) {
      throw new Error("coingecko ohlcv page missing data.attributes.ohlcv_list");
    }
    let oldest = Number.POSITIVE_INFINITY;
    for (const row of list) {
      if (!Array.isArray(row) || row.length < 6) {
        throw new Error("coingecko ohlcv row is malformed");
      }
      const numbers = row.slice(0, 6).map(Number);
      if (!numbers.every(Number.isFinite)) {
        throw new Error("coingecko ohlcv row has non-finite numbers");
      }
      const [openTimeSec, o, h, l, c, v] = numbers;
      if (openTimeSec + SECONDS_PER_MINUTE > nowSec) continue; // in-progress candle
      if (openTimeSec < gridStart || returned.has(openTimeSec)) continue; // beyond the run grid
      oldest = Math.min(oldest, openTimeSec);
      returned.set(openTimeSec, {
        intervalStartUtc: openTimeSec,
        open: numToDec(o),
        high: numToDec(h),
        low: numToDec(l),
        close: numToDec(c),
        volumeB: numToDec(v),
        empty: v === 0,
        missing: false,
      });
    }
    if (oldest === Number.POSITIVE_INFINITY) break; // provider has nothing older
    if (oldest <= gridStart) break; // grid covered
    before = oldest - 1;
  }

  // Synthesize the expected grid. Leading missing bars carry the earliest
  // observed open as their flat price — they are still `missing: true`, so
  // classification and coverage treat them as unreturned.
  const firstRealOpen = returned.size > 0 ? Math.min(...returned.keys()) : Number.NaN;
  const bars: Bar[] = [];
  let prevClose: Dec = Number.isNaN(firstRealOpen) ? "0" : returned.get(firstRealOpen)!.open;
  for (let ts = gridStart; ts <= lastCompletedOpen; ts += SECONDS_PER_MINUTE) {
    const bar = returned.get(ts);
    if (bar !== undefined) {
      prevClose = bar.close;
      bars.push(bar);
      continue;
    }
    bars.push({
      intervalStartUtc: ts,
      open: prevClose,
      high: prevClose,
      low: prevClose,
      close: prevClose,
      volumeB: "0",
      empty: false,
      missing: true,
    });
  }
  return bars;
}

/** Fixed-point sum of the bars' B volume (missing and empty bars add "0"). */
function sumVolume(bars: Bar[]): Dec {
  return bars.reduce<Dec>((sum, bar) => addDec(sum, bar.volumeB), "0");
}

/** Observed 7-day extremes over returned bars only (missing bars carry no price). */
function sevenDayExtremes(bars: Bar[], lastCompletedOpen: number): { low7: Dec; high7: Dec } {
  const start = lastCompletedOpen - (7 * MINUTES_PER_DAY - 1) * SECONDS_PER_MINUTE;
  let low7: Dec | null = null;
  let high7: Dec | null = null;
  for (const bar of bars) {
    if (bar.missing || bar.intervalStartUtc < start) continue;
    if (low7 === null || cmpDec(bar.low, low7) < 0) low7 = bar.low;
    if (high7 === null || cmpDec(bar.high, high7) > 0) high7 = bar.high;
  }
  if (low7 === null || high7 === null) {
    throw new Error("seven-day price extremes require at least one returned bar");
  }
  return { low7, high7 };
}

/**
 * Per-UTC-day coverage over the expected grid: expected minutes per day,
 * returned (non-missing) and swap-bearing counts against them, and the
 * freshness lag — measured from the newest bar the provider actually
 * returned, never from the wall-clock minute grid (a provider minutes
 * behind must age the feed, and the §6.15 lag row must see it). The live
 * lag rides the current UTC day's row; days that finished before the run's
 * data edge carry 0.
 */
function coverageByUtcDay(
  bars: Bar[],
  nowSec: number,
): { rows: MarketData["coverageDays"]; lagSeconds: number } {
  const dayOf = (ts: number): string => new Date(ts * 1000).toISOString().slice(0, 10);
  const rows = new Map<string, { expected: number; returned: number; swapped: number }>();
  for (const bar of bars) {
    const day = dayOf(bar.intervalStartUtc);
    const row = rows.get(day) ?? { expected: 0, returned: 0, swapped: 0 };
    row.expected += 1;
    if (!bar.missing) {
      row.returned += 1;
      if (!bar.empty && bar.volumeB !== "0") row.swapped += 1;
    }
    rows.set(day, row);
  }
  const newestReturnedOpen = bars.reduce<number>(
    (newest, bar) => (bar.missing ? newest : Math.max(newest, bar.intervalStartUtc)),
    Number.NEGATIVE_INFINITY,
  );
  const lagSeconds = Math.max(0, nowSec - (newestReturnedOpen + SECONDS_PER_MINUTE));
  const currentDay = dayOf(nowSec);
  return {
    lagSeconds,
    rows: [...rows.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([dayUtc, row]) => ({
        dayUtc,
        returnedCoverage: divDec(String(row.returned), String(row.expected)),
        swapCoverage: divDec(String(row.swapped), String(row.expected)),
        lagSeconds: dayUtc === currentDay ? lagSeconds : 0,
      })),
  };
}

/* ───────────────────────── anomaly sample cache ───────────────────────── */

/**
 * §7.2: the bounded anomalous-trade sample refreshes once per UTC day, so
 * the derived result is cached in-process per pool and day — a re-load in
 * the same UTC day never re-paginates trades. The §7.3 stream findings are
 * cached with it: a cache hit must reproduce the same MarketData as the
 * load that populated it — findings and the §9.3 reconciliation inputs
 * included.
 */
const anomalyCache = new Map<
  string,
  { anomaly: AnomalyResult; tradeFindings: string[]; inputs: MarketData["anomalyInputs"] }
>();

export function resetAnomalySampleCache(): void {
  anomalyCache.clear();
}

/* ───────────────────────── the loader ───────────────────────── */

export async function loadMarketData(
  deps: MarketDataDeps,
  pool: PoolState,
  currentSqrtPriceX64: bigint,
): Promise<MarketDataResult> {
  const nowIso = deps.nowUtc?.() ?? new Date().toISOString();
  const nowSec = Math.floor(Date.parse(nowIso) / 1000);
  const caps = deps.caps ?? loadCaps();
  const mintA = pool.mints.a.address;
  const mintB = pool.mints.b.address;
  const decimalsA = pool.mints.a.decimals;
  const decimalsB = pool.mints.b.decimals;
  const rewardMints = deps.rewardMints ?? [];

  assertBase58([pool.address, mintA, mintB, WRAPPED_SOL_MINT, ...rewardMints]);

  // §7.1 orientation — by mint address and decimals, never symbol.
  const poolInfo = await deps.cg.get<PoolTokensInfo>(poolInfoPath(pool.address), {
    include: "pool",
  });
  const orientationProof = verifyOrientation(poolInfo, pool);
  if (orientationProof === null) {
    return {
      ok: false,
      failure: { code: "POOL_PRICE_MISMATCH", measured: "orientation_unverified" },
    };
  }

  // §7.2 OHLCV over the run's expected grid.
  const spanDays =
    deps.spanDays ?? Math.min(HISTORY_SPAN_DAYS_MAX, Math.max(1, caps.retentionDays));
  const expectedMinutes = spanDays * MINUTES_PER_DAY;
  const lastCompletedOpen = Math.floor(nowSec / 60) * 60 - 60;
  const gridStart = lastCompletedOpen - (expectedMinutes - 1) * SECONDS_PER_MINUTE;
  const bars = await loadOhlcvBars(deps.cg, pool.address, nowSec, gridStart, lastCompletedOpen, expectedMinutes);
  const candleFindings = validateCandles(bars);

  const returnedBars = bars.filter((bar) => !bar.missing);
  if (returnedBars.length < MIN_BARS_FOR_P95) {
    return {
      ok: false,
      failure: {
        code: "INSUFFICIENT_HISTORY",
        measured: String(returnedBars.length),
        threshold: String(MIN_BARS_FOR_P95),
      },
    };
  }

  // Per-run τ (§6.15) from this pool's own OBSERVABLE bars — never the
  // caps' proxy value, and never over synthesized missing bars: their
  // forward-filled flat prices carry zero returns that collapse p95 to the
  // lag floor under sparse coverage (firing the candle gate before the
  // coverage gate can classify INSUFFICIENT_HISTORY) and hole-jump pairs
  // that inflate it under scattered holes. The toleranceTau formula is
  // unchanged; the measured population is the provider-observed minute
  // returns.
  const tauBps = toleranceTau(oneMinuteP95Bps(returnedBars), caps.lagCapSeconds);

  // §7.1 candle-versus-now: latest completed close vs the current sqrt price.
  const currentPrice = sqrtPriceX64ToPrice(currentSqrtPriceX64, decimalsA, decimalsB);
  const newestRealClose = returnedBars[returnedBars.length - 1]!.close;
  const priceGapBps = Math.abs(Math.log(Number(newestRealClose) / Number(currentPrice))) * 10_000;
  const priceGapDec: Dec = priceGapBps.toFixed(12);
  if (cmpDec(priceGapDec, tauBps) > 0) {
    return {
      ok: false,
      failure: { code: "POOL_PRICE_MISMATCH", measured: priceGapDec, threshold: tauBps },
    };
  }

  // Anomaly sample (§6.7): per-UTC-day cache, 10-page bound inside the client.
  const utcDay = nowIso.slice(0, 10);
  const cacheKey = `${pool.address}:${utcDay}`;
  const cachedSample = anomalyCache.get(cacheKey);
  let anomaly: AnomalyResult;
  let tradeFindings: string[];
  let anomalyInputs: MarketData["anomalyInputs"];
  if (cachedSample === undefined) {
    let tradesRaw: unknown[];
    try {
      tradesRaw = await deps.cg.paginate<unknown>(
        tradesPath(pool.address),
        { include_anomalous: "true" },
        { maxPages: TRADE_SAMPLE_MAX_PAGES },
      );
    } catch (error) {
      // §7.2: an unusable cursor surfaces the typed CURSOR_FAILURE, never a
      // partial page treated as complete.
      if (error instanceof CursorFailureError) {
        return { ok: false, failure: { code: "CURSOR_FAILURE" } };
      }
      throw error;
    }
    const decimalsByMint = new Map([
      [mintA, decimalsA],
      [mintB, decimalsB],
    ]);
    const trades = tradesRaw.map((raw) => toTrade(raw, decimalsByMint));
    // The §9.3 reconciliation must compare like-for-like minutes, and Task
    // 13's notional population IS its sample — so the sample itself is
    // bounded to fully covered minutes:
    // - Trades past the newest RETURNED bar are dropped: their minutes are
    //   synthesized (flat price, zero volume), so a band check there reads
    //   a fabricated price and their notional counts against no volume
    //   (G2 measured bar publication at p95 ≈ 58s lag).
    // - The feed's oldest page cuts mid-minute (its trades would count
    //   against a full boundary-minute volume) and the newest trade minute
    //   is partial on one or both provider sides (the trade feed head lags
    //   the fetch; a freshly published bar's volume can still be filling).
    //   One minute of margin each side removes both edges; a feed spanning
    //   no fully covered minute yields an empty sample and Task 13's
    //   `empty_sample` reason — fail-closed, never fabricated.
    const dataEdgeUnix = returnedBars[returnedBars.length - 1]!.intervalStartUtc;
    const edgeBounded = trades.filter(
      (t) => t.blockTimeUtc >= dataEdgeUnix - ANOMALY_WINDOW_SECONDS && t.blockTimeUtc < dataEdgeUnix,
    );
    // §7.3 stream hygiene runs on the trailing-day population at the data
    // edge, in the provider's newest-first order (the nonmonotonic check
    // reads that order) — the comparable trim below is a reconciliation
    // decision, not a hygiene one, so findings keep covering the full
    // bounded stream.
    tradeFindings = validateTradeStream(edgeBounded);
    const ordered = [...edgeBounded].sort((a, b) => a.blockTimeUtc - b.blockTimeUtc);
    const windowStartSec =
      Math.floor((ordered[0]?.blockTimeUtc ?? 0) / SECONDS_PER_MINUTE) * SECONDS_PER_MINUTE +
      SECONDS_PER_MINUTE;
    const windowEndSec =
      Math.floor((ordered[ordered.length - 1]?.blockTimeUtc ?? 0) / SECONDS_PER_MINUTE) *
        SECONDS_PER_MINUTE -
      SECONDS_PER_MINUTE;
    const sample = ordered.filter(
      (t) => t.blockTimeUtc >= windowStartSec && t.blockTimeUtc < windowEndSec + SECONDS_PER_MINUTE,
    );

    // Volumes for the notional reconciliation carry the anomaly module's
    // B × 10^((dA+dB)/2) convention; the factor is irrational for odd
    // dA+dB, so it comes from sqrtDec — never a decimal shift (off by √10).
    const matchScale = sqrtDec(pow10Dec(decimalsA + decimalsB));
    // Task 13's candle map is keyed by minute index, not epoch seconds.
    const candleByMinute = new Map(
      bars.map((bar) => [
        Math.floor(bar.intervalStartUtc / SECONDS_PER_MINUTE),
        { low: bar.low, high: bar.high },
      ]),
    );
    const subWindow = bars.filter(
      (bar) => bar.intervalStartUtc >= windowStartSec && bar.intervalStartUtc <= windowEndSec,
    );
    const ohlcvVolumeB = mulDec(sumVolume(bars), matchScale);
    const sampledWindowVolumeB = mulDec(sumVolume(subWindow), matchScale);
    anomaly = analyzeAnomalySample(
      sample,
      candleByMinute,
      (t) => priceBperA(t, decimalsA, decimalsB, mintA),
      ohlcvVolumeB,
      sampledWindowVolumeB,
    );
    anomalyInputs = { sample, candleByMinute, ohlcvVolumeB, sampledWindowVolumeB };
    anomalyCache.set(cacheKey, { anomaly, tradeFindings, inputs: anomalyInputs });
  } else {
    anomaly = cachedSample.anomaly;
    tradeFindings = cachedSample.tradeFindings;
    anomalyInputs = cachedSample.inputs;
  }

  // USD price surface at the run's provenance instant (§7.1, §6.11).
  const priceAddresses = [...new Set([WRAPPED_SOL_MINT, mintA, mintB, ...rewardMints])];
  const priceResponse = await deps.cg.get<TokenPriceResponse>(tokenPricePath(priceAddresses));
  const tokenPrices = asRecord(asRecord(asRecord(priceResponse.data)?.attributes)?.token_prices);
  if (tokenPrices === null) {
    throw new Error("coingecko token_price response missing data.attributes.token_prices");
  }
  const solUsd = tokenPrices[WRAPPED_SOL_MINT];
  const aUsd = tokenPrices[mintA];
  const bUsd = tokenPrices[mintB];
  if (typeof solUsd !== "string" || typeof aUsd !== "string" || typeof bUsd !== "string") {
    throw new Error(
      "coingecko token_price returned no price for the pool's SOL/A/B mints — economics cannot be denominated",
    );
  }
  const rewardUsds: Record<string, Dec> = {};
  for (const mint of rewardMints) {
    const price = tokenPrices[mint];
    if (typeof price === "string") rewardUsds[mint] = price; // absent = unpriced; rewards.ts excludes it
  }

  // Holder/risk context (beta): unknown stays unknown, never a fabricated grade.
  let tokenRisk: MarketData["tokenRisk"] = null;
  try {
    const tokenInfo = await deps.cg.get<unknown>(tokenInfoPath(mintA));
    const attrs = asRecord(asRecord(asRecord(tokenInfo)?.data)?.attributes);
    const holders = asRecord(attrs?.holders);
    const holderCount = holders?.count;
    if (holders !== null && typeof holderCount === "number") {
      const symbol = attrs?.symbol;
      const distribution = asRecord(holders.distribution_percentage);
      const top10 = distribution?.top_10;
      tokenRisk = {
        address: mintA,
        holderContext: sanitizeText(
          `${typeof symbol === "string" ? symbol : ""} — holders ${holderCount}; top 10 hold ${
            typeof top10 === "string" ? top10 : "unknown"
          }%`,
        ),
      };
    }
  } catch {
    // Beta data: an unavailable holder context stays unknown (§7.3).
  }

  const windows = completeWindows(bars, 7);
  const { low7, high7 } = sevenDayExtremes(bars, lastCompletedOpen);
  const horizon = resolveHorizon(bars);
  const coverage = coverageByUtcDay(bars, nowSec);

  return {
    ok: true,
    data: {
      bars,
      completeWindows: windows,
      quantiles: volumeQuantiles(windows),
      low7,
      high7,
      anomaly,
      anomalyInputs,
      coverageDays: coverage.rows,
      lagSeconds: coverage.lagSeconds,
      orientation: { baseMint: mintA, quoteMint: mintB, decimalsA, decimalsB },
      horizonDays: horizon.days,
      horizonDisclosure: horizon.disclosure,
      tauBps,
      usdPrices: { solUsd, aUsd, bUsd, rewardUsds },
      usdFetchedAtUtc: nowIso,
      tokenRisk,
      lvrGate: lvrCoverageGate(bars),
      priceBperA: (t: Trade) => priceBperA(t, decimalsA, decimalsB, mintA),
      dataQuality: { tradeFindings, candleFindings },
    },
  };
}
