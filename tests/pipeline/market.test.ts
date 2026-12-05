import { beforeEach, describe, expect, it, vi } from "vitest";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { CoinGeckoClient } from "@/providers/coingecko";
import { loadCaps, oneMinuteP95Bps, toleranceTau } from "@/econ/thresholds";
import { checkThresholds } from "@/econ/verdict";
import { classifyIntervals } from "@/econ/tir";
import { priceToSqrtPriceX64 } from "@/econ/units";
import type { Trade } from "@/econ/anomaly";
import type { PoolState } from "@/schema/receipt";
import {
  assertBase58,
  loadMarketData,
  priceBperA,
  resetAnomalySampleCache,
  resolveHorizon,
  validateCandles,
  validateTradeStream,
} from "@/pipeline/market";
import type { Bar } from "@/econ/tir";

/* ───────────────── deterministic fixture literals ───────────────── */

const MINT_A = "2QyZaQEmmZPzaXXTgbbNoTeoSCsBpx93GDUea6Wu8ttd"; // decimals 6
const MINT_B = "2UsyDtxrfPthzDeSC6rphPQ2hDRxXuEwr5nY5HptrhYz"; // decimals 9
const MINT_R = "2YnNsPgwZEPRPumQhc8GbK9FxDzjErLrRx6RaV8taWDM"; // reward mint
const POOL1 = "361e3MVchvM8fSjCmeFqkj762JWttTA76tZXc3crLwWF"; // clean baseline
const POOL2 = "39v3grDhbkqr58rBH9XHeerKHK5fbQG1gksR7Evr4kAc"; // 5× τ price gap
const POOL3 = "3DpTLLwnVbLZUpy9nenjYabYYKeSJMMvGdBJcSEqnYpy"; // swapped symbols
const POOL4 = "3HiryqfsPRqGtX68JA4BSWLmoLDD1JTprVVC7dYqWMVL"; // decimals mismatch
const POOL5 = "3MdGdLPxHGKzJDD6ofKdLS614LmyiFZjSMo5cprqEA9h"; // temp-dir cursor set
const POOL6 = "3RXgGq83B6phhuL5KAb5EMqEKMLkRCfe2E6y82Apwxp4"; // temp-dir stale-feed set

/** Injection instant: every committed market fixture is built around it. */
const FIXED_NOW = "2026-12-05T12:00:30.000Z";
const PAGE1_BEFORE = 1796472030; // FIXED_NOW, epoch seconds
const OLDEST_REAL_OPEN = 1796468400; // the fixture's oldest returned bar
const SPAN_DAYS = 1;
const EXPECTED_MINUTES = SPAN_DAYS * 1440;

const FIXTURES_DIR = new URL("../../fixtures/coingecko/", import.meta.url).pathname;
const CAPS = loadCaps();

/**
 * Chronological closes of the committed fixture's loaded bar set: 1380
 * synthesized missing bars (flat at the earliest observed open) followed by
 * the 60 real alternating bars. τ is measured over exactly these entries,
 * so the missing-bar zero returns pull the per-run p95 to zero and the τ
 * lands on the §6.15 lag floor — the provenance assertion and the 5× τ
 * gap both key off this same value.
 */
const FIXTURE_BAR_CLOSES: string[] = [
  ...Array.from({ length: EXPECTED_MINUTES - 60 }, () => "100"),
  ...Array.from({ length: 60 }, (_, j) => (j % 2 === 0 ? "100" : "100.03")),
];
const FIXTURE_TAU = toleranceTau(
  oneMinuteP95Bps(FIXTURE_BAR_CLOSES.map((close) => ({ close }))),
  CAPS.lagCapSeconds,
);

function poolState(poolAddress: string): PoolState {
  return {
    address: poolAddress,
    dexId: "orca",
    feeRateHundredthsBp: 400,
    protocolFeeRateBp: 12,
    tickSpacing: 64,
    sqrtPriceX64: "0",
    currentTick: 0,
    liquidityPool: "0",
    feeTierIndex: 0,
    isFixedFee: true,
    mints: {
      a: { address: MINT_A, decimals: 6, freezeAuthority: null },
      b: { address: MINT_B, decimals: 9, freezeAuthority: null },
    },
    lowerTick: -1280,
    upperTick: 1280,
  };
}

function fixtureClient(): CoinGeckoClient {
  return new CoinGeckoClient({ apiKey: "cg-test-key-never-in-urls", fixtureDir: FIXTURES_DIR });
}

/** The committed bars, rebuilt for temp-dir fixture sets (same values). */
function ohlcvBody(): unknown {
  const rows: unknown[][] = [];
  for (let i = 0; i < 60; i++) {
    const ts = OLDEST_REAL_OPEN + (59 - i) * 60;
    const c = i % 2 === 0 ? 100 : 100.03;
    const o = i === 59 ? 100 : i % 2 === 0 ? 100.03 : 100;
    rows.push([ts, o, Math.max(o, c) + 0.01, Math.min(o, c) - 0.01, c, 167.5]);
  }
  return { data: { attributes: { ohlcv_list: rows } } };
}

/** The committed pool-info shape, parameterized for temp-dir fixture sets. */
function poolInfoBody(opts: { baseSymbol: string; quoteSymbol: string; baseDecimals: number }): unknown {
  return {
    data: [
      {
        attributes: {
          address: MINT_A,
          symbol: opts.baseSymbol,
          decimals: opts.baseDecimals,
          holders: { count: 12345, distribution_percentage: { top_10: "32.5" } },
        },
      },
      { attributes: { address: MINT_B, symbol: opts.quoteSymbol, decimals: 9 } },
    ],
    included: [{ attributes: { base_token_address: MINT_A, quote_token_address: MINT_B } }],
  };
}

function deps(overrides?: {
  nowUtc?(): string;
  spanDays?: number;
  rewardMints?: string[];
}): Parameters<typeof loadMarketData>[0] {
  return {
    cg: fixtureClient(),
    nowUtc: overrides?.nowUtc ?? (() => FIXED_NOW),
    spanDays: overrides?.spanDays ?? SPAN_DAYS,
    rewardMints: overrides?.rewardMints ?? [MINT_R],
  };
}

/** A trade whose B leg prices `price` B per A under the fixture decimals. */
function tradeA(price: string, amountInHuman: bigint): Trade {
  return {
    tradeId: `t_${price}_${amountInHuman}`,
    inputMint: MINT_A,
    amountInRaw: amountInHuman * BigInt(1_000_000),
    amountOutRaw: BigInt(price) * amountInHuman * BigInt(1_000_000_000),
    blockTimeUtc: 1796470000,
    anomalous: false,
  };
}

beforeEach(() => {
  resetAnomalySampleCache();
});

/* ───────────────── loadMarketData over committed fixtures ───────────────── */

describe("loadMarketData (fixture mode)", () => {
  it("resolves orientation by mint, passes within τ, and derives τ from the pool's own bars", async () => {
    const currentSqrtPriceX64 = priceToSqrtPriceX64("100", 6, 9);
    const result = await loadMarketData(deps(), poolState(POOL1), currentSqrtPriceX64);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.orientation).toEqual({
      baseMint: MINT_A,
      quoteMint: MINT_B,
      decimalsA: 6,
      decimalsB: 9,
    });
    // τ provenance: the same loaded bars feed oneMinuteP95Bps — never the caps' r1mP95Bps.
    expect(result.data.tauBps).toBe(
      toleranceTau(oneMinuteP95Bps(result.data.bars), CAPS.lagCapSeconds),
    );
    expect(result.data.tauBps).toBe(FIXTURE_TAU);
  });

  it("synthesizes missing bars, reports coverage per UTC day, and surfaces candle findings", async () => {
    const result = await loadMarketData(deps(), poolState(POOL1), priceToSqrtPriceX64("100", 6, 9));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { data } = result;

    expect(data.bars).toHaveLength(EXPECTED_MINUTES);
    expect(data.bars.filter((b) => !b.missing)).toHaveLength(60);
    const missingBars = data.bars.filter((b) => b.missing);
    expect(missingBars.length).toBe(EXPECTED_MINUTES - 60);
    expect(missingBars[0]?.missing).toBe(true);

    // §7.3 detection and surfacing — never a silent drop (volume.ts collapses, this reports).
    expect(data.dataQuality.candleFindings).toEqual(["missing_expected_bar_1380"]);
    expect(data.dataQuality.tradeFindings).toEqual([]);

    expect(data.coverageDays).toEqual([
      { dayUtc: "2026-12-04", returnedCoverage: "0", swapCoverage: "0", lagSeconds: 0 },
      {
        dayUtc: "2026-12-05",
        returnedCoverage: "0.083333333333333333",
        swapCoverage: "0.083333333333333333",
        lagSeconds: 30,
      },
    ]);
    expect(data.lagSeconds).toBe(30);

    // 60 real minutes: no complete window of any length → quantiles null, horizon falls back.
    expect(data.completeWindows).toEqual([]);
    expect(data.quantiles).toBeNull();
    expect(data.low7).toBe("99.99");
    expect(data.high7).toBe("100.04");
    expect(data.horizonDays).toBe(1);
    expect(data.horizonDisclosure).not.toBeNull();
    expect(data.lvrGate.enabled).toBe(false);
  });

  it("fails the candle-versus-now check as POOL_PRICE_MISMATCH at a 5× τ gap", async () => {
    const gapPrice = 100 * Math.exp((5 * Number(FIXTURE_TAU)) / 10_000);
    const currentSqrtPriceX64 = priceToSqrtPriceX64(String(gapPrice), 6, 9);
    const result = await loadMarketData(deps(), poolState(POOL2), currentSqrtPriceX64);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe("POOL_PRICE_MISMATCH");
    expect(result.failure.threshold).toBe(FIXTURE_TAU);
    expect(Number(result.failure.measured)).toBeGreaterThan(Number(FIXTURE_TAU));
  });

  it("maps swapped-symbol CoinGecko metadata by mint address, never symbol", async () => {
    const result = await loadMarketData(deps(), poolState(POOL3), priceToSqrtPriceX64("100", 6, 9));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The base record's symbol reads "BBB" and the quote record's "AAA"; the
    // mapping holds because the addresses match the Orca mints.
    expect(result.data.orientation).toEqual({
      baseMint: MINT_A,
      quoteMint: MINT_B,
      decimalsA: 6,
      decimalsB: 9,
    });
  });

  it("fails orientation as orientation_unverified when CoinGecko decimals disagree", async () => {
    const result = await loadMarketData(deps(), poolState(POOL4), priceToSqrtPriceX64("100", 6, 9));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe("POOL_PRICE_MISMATCH");
    expect(result.failure.measured).toBe("orientation_unverified");
  });

  it("wires trades, candle validation, OHLCV reconciliation, USD prices and token risk end to end", async () => {
    const result = await loadMarketData(deps(), poolState(POOL1), priceToSqrtPriceX64("100", 6, 9));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { data } = result;

    // Task 13 expectations re-verified through the wiring: 99/100 inside the
    // candle band, anomalous fraction ≈ 1.5811e9/317.8089e9, mismatch ≪ 2%.
    expect(data.anomaly.supported).toBe(true);
    expect(data.anomaly.tradesValidated).toBe(99);
    expect(data.anomaly.reasons).toEqual([]);
    const expectedFraction = 1.5811388300841898 / 317.8089048469221;
    expect(Math.abs(Number(data.anomaly.fraction) - expectedFraction) / expectedFraction).toBeLessThan(
      1e-3,
    );
    expect(Number(data.anomaly.notionalMismatchPct)).toBeLessThan(2);

    // priceBperA closure: both input directions price identically (G3 pair).
    const tA = tradeA("100", BigInt(1));
    const tB: Trade = { ...tA, inputMint: MINT_B, amountInRaw: tA.amountOutRaw, amountOutRaw: tA.amountInRaw };
    expect(data.priceBperA(tA)).toBe("100");
    expect(data.priceBperA(tB)).toBe("100");
    // The exported helper (Task 31's G3 seam) prices the pair identically.
    expect(priceBperA(tA, 6, 9, MINT_A)).toBe("100");
    expect(priceBperA(tB, 6, 9, MINT_A)).toBe("100");

    // USD prices at usdAsOf with the provenance instant pinned.
    expect(data.usdPrices).toEqual({
      solUsd: "150.25",
      aUsd: "0.85",
      bUsd: "1.0",
      rewardUsds: { [MINT_R]: "0.42" },
    });
    expect(data.usdFetchedAtUtc).toBe(FIXED_NOW);

    // Holder/risk context: sanitized untrusted text, never a fabricated grade.
    expect(data.tokenRisk).toEqual({
      address: MINT_A,
      holderContext: "AAA — holders 12345; top 10 hold 32.5%",
    });
  });

  it("reuses the per-UTC-day anomaly sample cache across loads", async () => {
    const cg = fixtureClient();
    const paginateSpy = vi.spyOn(cg, "paginate");
    const shared = {
      cg,
      nowUtc: () => FIXED_NOW,
      spanDays: SPAN_DAYS,
      rewardMints: [MINT_R],
    };
    const first = await loadMarketData(shared, poolState(POOL1), priceToSqrtPriceX64("100", 6, 9));
    expect(first.ok).toBe(true);
    expect(paginateSpy).toHaveBeenCalledTimes(1);
    const second = await loadMarketData(shared, poolState(POOL1), priceToSqrtPriceX64("100", 6, 9));
    expect(second.ok).toBe(true);
    // The second load in the same UTC day re-paginates nothing.
    expect(paginateSpy).toHaveBeenCalledTimes(1);
    if (!first.ok || !second.ok) return;
    expect(second.data.anomaly).toEqual(first.data.anomaly);
  });

  it("surfaces an unusable trade cursor as the typed CURSOR_FAILURE", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lpverdict-market-cursor-"));
    try {
      const cg = new CoinGeckoClient({ apiKey: "cg-test-key-never-in-urls", fixtureDir: dir });
      const ohlcvName = (before: number): string =>
        `onchain_networks_solana_pools_${POOL5}_ohlcv_minute__aggregate_1__before_timestamp_${before}__currency_token__include_empty_intervals_true__limit_1000.json`;
      await writeFile(
        path.join(dir, `onchain_networks_solana_pools_${POOL5}_info__include_pool.json`),
        JSON.stringify(poolInfoBody({ baseSymbol: "AAA", quoteSymbol: "BBB", baseDecimals: 6 })),
      );
      await writeFile(path.join(dir, ohlcvName(PAGE1_BEFORE)), JSON.stringify(ohlcvBody()));
      await writeFile(
        path.join(dir, ohlcvName(OLDEST_REAL_OPEN - 1)),
        JSON.stringify({ data: { attributes: { ohlcv_list: [] } } }),
      );
      await writeFile(
        path.join(dir, `onchain_networks_solana_pools_${POOL5}_trades__include_anomalous_true.json`),
        // PaginatedPage's normalized shape: a cursor outside the client's
        // alphabet is unusable and must surface the typed failure.
        JSON.stringify({ data: [], cursor: "###" }),
      );
      const result = await loadMarketData(
        { cg, nowUtc: () => FIXED_NOW, spanDays: SPAN_DAYS },
        poolState(POOL5),
        priceToSqrtPriceX64("100", 6, 9),
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.failure.code).toBe("CURSOR_FAILURE");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("ages the §6.15 lag row from the newest returned bar, so a stale provider fires", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "lpverdict-market-stale-"));
    try {
      const cg = new CoinGeckoClient({ apiKey: "cg-test-key-never-in-urls", fixtureDir: dir });
      const ohlcvName = (before: number): string =>
        `onchain_networks_solana_pools_${POOL6}_ohlcv_minute__aggregate_1__before_timestamp_${before}__currency_token__include_empty_intervals_true__limit_1000.json`;
      await writeFile(
        path.join(dir, `onchain_networks_solana_pools_${POOL6}_info__include_pool.json`),
        JSON.stringify(poolInfoBody({ baseSymbol: "AAA", quoteSymbol: "BBB", baseDecimals: 6 })),
      );
      // Provider four minutes behind: the newest four candles are absent
      // (flat bars keep the candle-vs-now gap at zero so only lag can fail).
      const staleRows: unknown[][] = [];
      for (let open = OLDEST_REAL_OPEN; open <= OLDEST_REAL_OPEN + 55 * 60; open += 60) {
        staleRows.unshift([open, 100, 100, 100, 100, 167.5]);
      }
      await writeFile(
        path.join(dir, ohlcvName(PAGE1_BEFORE)),
        JSON.stringify({ data: { attributes: { ohlcv_list: staleRows } } }),
      );
      await writeFile(
        path.join(dir, ohlcvName(OLDEST_REAL_OPEN - 1)),
        JSON.stringify({ data: { attributes: { ohlcv_list: [] } } }),
      );
      await writeFile(
        path.join(dir, `onchain_networks_solana_pools_${POOL6}_trades__include_anomalous_true.json`),
        JSON.stringify({ data: [], cursor: null }),
      );
      // Address-keyed price and token-info fixtures are pool-independent — reuse committed bytes.
      for (const name of readdirSync(FIXTURES_DIR)) {
        if (name.startsWith("onchain_simple_networks_solana_token_price_") || name === `onchain_networks_solana_tokens_${MINT_A}_info.json`) {
          await copyFile(path.join(FIXTURES_DIR, name), path.join(dir, name));
        }
      }
      const result = await loadMarketData(
        { cg, nowUtc: () => FIXED_NOW, spanDays: SPAN_DAYS, rewardMints: [MINT_R] },
        poolState(POOL6),
        priceToSqrtPriceX64("100", 6, 9),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // Newest returned candle closed at 1796471760 — 270s before the run
      // clock, far past both the 59s wall-clock residue and the 118s cap.
      expect(result.data.lagSeconds).toBe(270);
      expect(result.data.coverageDays.at(-1)?.lagSeconds).toBe(270);
      const failures = checkThresholds({
        returnedCoverage: "1",
        swapCoverage: "1",
        completeWindows: 0,
        lagSeconds: result.data.lagSeconds,
        caps: CAPS,
        priceGapBps: "0",
        tauBps: result.data.tauBps,
      });
      expect(failures[0]?.code).toBe("DATA_COVERAGE_INSUFFICIENT");
      expect(failures[0]?.measured).toBe("270");
      expect(failures[0]?.threshold).toBe(String(CAPS.lagCapSeconds));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("feeds §6.15: returned coverage below 0.90 fails checkThresholds with INSUFFICIENT_HISTORY", async () => {
    const result = await loadMarketData(deps(), poolState(POOL1), priceToSqrtPriceX64("100", 6, 9));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const summary = classifyIntervals(result.data.bars, EXPECTED_MINUTES, "0.0001", "1000000000");
    const failures = checkThresholds({
      returnedCoverage: summary.returnedCoverage,
      swapCoverage: summary.swapCoverage,
      completeWindows: result.data.completeWindows.length,
      lagSeconds: 0,
      caps: CAPS,
      priceGapBps: "0",
      tauBps: result.data.tauBps,
    });
    expect(failures[0]?.code).toBe("INSUFFICIENT_HISTORY");
  });
});

/* ───────────────── §7.3 data-quality controls ───────────────── */

describe("data-quality controls", () => {
  it("validateTradeStream flags duplicate ids, nonmonotonic blocks and repeated timestamps", () => {
    const t = (tradeId: string, blockTimeUtc: number): Trade => ({
      tradeId,
      inputMint: MINT_A,
      amountInRaw: BigInt(1),
      amountOutRaw: BigInt(100),
      blockTimeUtc,
      anomalous: false,
    });
    expect(validateTradeStream([t("a", 300), t("b", 200), t("c", 100)])).toEqual([]);
    const findings = validateTradeStream([t("a", 300), t("a", 250), t("b", 400), t("c", 400)]);
    expect(findings).toContain("duplicate_trade_id_1");
    expect(findings).toContain("nonmonotonic_block_time_1");
    expect(findings).toContain("repeated_timestamp_1");
  });

  it("validateCandles flags repeated timestamps, overlaps and missing expected bars", () => {
    const bar = (intervalStartUtc: number, missing = false): Bar => ({
      intervalStartUtc,
      open: "100",
      high: "100",
      low: "100",
      close: "100",
      volumeB: "0",
      empty: false,
      missing,
    });
    expect(validateCandles([bar(0), bar(60), bar(120)])).toEqual([]);
    expect(validateCandles([bar(0), bar(0)])).toEqual(["repeated_timestamp_1"]);
    expect(validateCandles([bar(0), bar(120)])).toEqual(["missing_expected_bar_1"]);
    expect(validateCandles([bar(0), bar(30)])).toEqual(["overlapping_candle_2"]);
    expect(validateCandles([bar(0), bar(60), bar(120, true)])).toEqual(["missing_expected_bar_1"]);
  });

  it("assertBase58 rejects hex-styled addresses and accepts Solana base58", () => {
    expect(() => assertBase58(["0xABCDEF123456"])).toThrow(/base58/);
    expect(() => assertBase58([MINT_A, MINT_B, POOL1])).not.toThrow();
  });
});

/* ───────────────── horizon selection ───────────────── */

describe("resolveHorizon", () => {
  const bar = (intervalStartUtc: number): Bar => ({
    intervalStartUtc,
    open: "100",
    high: "100",
    low: "100",
    close: "100",
    volumeB: "1",
    empty: false,
    missing: false,
  });
  const fullDays = (days: number): Bar[] =>
    Array.from({ length: days * 1440 }, (_, k) => bar(k * 60));

  it("keeps the mandatory seven-day horizon when a complete window exists", () => {
    expect(resolveHorizon(fullDays(8))).toEqual({ days: 7, disclosure: null });
  });

  it("falls back to the largest complete horizon and discloses the reduction", () => {
    expect(resolveHorizon(fullDays(2)).days).toBe(2);
    expect(resolveHorizon(fullDays(2)).disclosure).not.toBeNull();
    expect(resolveHorizon(fullDays(1)).days).toBe(1);
    expect(resolveHorizon(fullDays(1)).disclosure).not.toBeNull();
    // Sixty contiguous minutes: no complete day → the "less than one day" floor.
    const partial = Array.from({ length: 60 }, (_, k) => bar(k * 60));
    expect(resolveHorizon(partial)).toEqual({
      days: 1,
      disclosure: expect.stringContaining("less than one complete day"),
    });
  });
});
