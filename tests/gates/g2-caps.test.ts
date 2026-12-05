import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  LAG_CAP_MAX_SECONDS,
  lagCapSeconds,
  loadCaps,
  oneMinuteP95Bps,
  p95NearestRank,
  toleranceTau,
} from "../../src/econ/thresholds";
import {
  EXPECTED_BARS_7D,
  candlesFromRows,
  dedupeCandles,
  lagFromPage,
  resolveMeasurementPool,
  summarizeBars,
  type Candle,
  type PoolListPage,
} from "../../scripts/gates/g2-ohlcv-coverage";

const FIXTURES_DIR = path.resolve(import.meta.dirname, "../../fixtures/coingecko");

function readFixture(name: string): unknown {
  return JSON.parse(readFileSync(path.join(FIXTURES_DIR, name), "utf8")) as unknown;
}

/** Builds bars whose close-to-close absolute log returns are exactly the given bps series. */
function barsFromReturnsBps(returnsBps: number[], base = 100): { close: string }[] {
  const closes = [base];
  for (const r of returnsBps) {
    closes.push(closes[closes.length - 1]! * Math.exp(r / 10_000));
  }
  return closes.map((c) => ({ close: String(c) }));
}

describe("toleranceTau", () => {
  it("composes max(2 × r1m p95, lag/60 × 1bp) per §6.15", () => {
    // max(60, 101/60 = 1.68..) = 60 bps; max(10, 300/60 = 5) = 10 bps
    expect(toleranceTau(30, 101)).toBe("60");
    expect(toleranceTau(5, 300)).toBe("10");
  });

  it("takes the lag term when it dominates", () => {
    expect(toleranceTau(2, 360)).toBe("6");
  });

  it("renders a fractional lag term at fixed precision", () => {
    expect(toleranceTau(0, 101)).toBe("1.683333");
  });

  it("renders a fractional volatility term without float artifacts", () => {
    expect(toleranceTau(2.25, 101)).toBe("4.5");
  });
});

describe("lagCapSeconds", () => {
  it("is measured p95 + 60s, capped at 300s", () => {
    expect(LAG_CAP_MAX_SECONDS).toBe(300);
    expect(lagCapSeconds(41)).toBe(101);
    expect(lagCapSeconds(239)).toBe(299);
    expect(lagCapSeconds(250)).toBe(300);
    expect(lagCapSeconds(0)).toBe(60);
  });
});

describe("oneMinuteP95Bps", () => {
  it("returns the p95 of the injected return series (30 bars → 29 returns)", () => {
    const bars = barsFromReturnsBps(Array.from({ length: 29 }, (_, i) => i + 1));
    // nearest-rank p95 of [1..29]: ceil(0.95 × 29) = 28th smallest = 28 bps
    expect(oneMinuteP95Bps(bars)).toBeCloseTo(28, 6);
  });

  it("is order-independent (p95 sorts the return series)", () => {
    const returns = Array.from({ length: 29 }, (_, i) => i + 1);
    const bars = barsFromReturnsBps([...returns].reverse());
    expect(oneMinuteP95Bps(bars)).toBeCloseTo(28, 6);
  });

  it("collapses a constant price series to 0", () => {
    const bars = Array.from({ length: 30 }, () => ({ close: "100" }));
    expect(oneMinuteP95Bps(bars)).toBe(0);
  });

  it("requires ≥30 bars", () => {
    const bars = barsFromReturnsBps(Array.from({ length: 28 }, (_, i) => i + 1));
    expect(() => oneMinuteP95Bps(bars)).toThrow(/30/);
  });
});

describe("p95NearestRank", () => {
  it("uses the ceil(0.95n) nearest rank", () => {
    expect(p95NearestRank([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])).toBe(9);
    expect(p95NearestRank([5])).toBe(5);
  });
});

describe("loadCaps on the committed gate output", () => {
  it("reads and validates config/day1-caps.json written by the live gate", () => {
    const caps = loadCaps();
    expect(caps.lagCapMaxSeconds).toBe(300);
    expect(caps.lagCapSeconds).toBeLessThanOrEqual(300);
    expect(caps.sampleCount).toBeGreaterThanOrEqual(30);
    expect(caps.retentionDays >= 28 || caps.largestCompleteHorizonDays !== null).toBe(true);
    const tau = toleranceTau(caps.r1mP95Bps, caps.lagCapSeconds);
    expect(tau).toMatch(/^\d+(\.\d{1,6})?$/);
  });
});

describe("g2 measurement helpers on the synthesized CoinGecko shapes", () => {
  const ohlcv = readFixture("g2-ohlcv-minute.json") as {
    data: { attributes: { ohlcv_list: unknown[][] } };
  };
  const rows = ohlcv.data.attributes.ohlcv_list;
  const newestOpen = Number(rows[0]![0]);
  const anchor = newestOpen + 60 + 45; // newest candle closed 45s ago

  it("parses rows into closed minute candles, dropping the in-progress candle", () => {
    expect(candlesFromRows(rows, anchor).candles).toHaveLength(rows.length);
    const midCandle = candlesFromRows(rows, newestOpen + 30);
    expect(midCandle.candles).toHaveLength(rows.length - 1);
    expect(midCandle.candles[0]!.openTimeSec).toBe(Number(rows[1]![0]));
    expect(midCandle.invalidRows).toBe(0);
  });

  it("drops rows with unusable numbers instead of failing", () => {
    const { candles, invalidRows } = candlesFromRows([["x", 1, 1, 1, 1, 1], ...rows], anchor);
    expect(invalidRows).toBe(1);
    expect(candles).toHaveLength(rows.length);
  });

  it("dedupes repeated page-boundary candles", () => {
    const { candles } = candlesFromRows(rows, anchor);
    const overlapped: Candle[] = [...candles, ...candles.slice(0, 10)];
    expect(dedupeCandles(overlapped)).toEqual({ candles, duplicates: 10 });
  });

  it("computes lag as now − close of the newest completed candle", () => {
    expect(lagFromPage(ohlcv, anchor)).toBe(45);
    expect(lagFromPage(ohlcv, newestOpen + 30)).toBe(30);
  });

  it("bounds the lag sample by the page window when no candle is closed", () => {
    expect(lagFromPage({ data: { attributes: { ohlcv_list: [] } } }, anchor)).toBe(60_000);
  });

  it("resolves the pool via the verified primary endpoint and records the fallback", async () => {
    const primary = readFixture("g2-pools-orca-page1.json") as PoolListPage;
    const primaryData = primary.data as Array<{ attributes: { address: string } }>;
    const resolved = await resolveMeasurementPool({ get: async () => primary });
    expect(resolved).toEqual({
      poolAddress: primaryData[0]!.attributes.address,
      endpoint: "GET /onchain/networks/solana/dexes/orca/pools?page=1",
    });

    const fallback = readFixture("g2-pools-network-fallback.json") as PoolListPage;
    const fallbackData = fallback.data as Array<{ attributes: { address: string } }>;
    const viaFallback = await resolveMeasurementPool({
      get: async (p) => {
        if (p.includes("dexes")) throw new Error("404 not found");
        return fallback;
      },
    });
    expect(viaFallback).toEqual({
      poolAddress: fallbackData[0]!.attributes.address,
      endpoint: "GET /onchain/networks/solana/pools?dex=orca",
    });
  });

  it("refuses a fallback page whose top pool is not the requested dex", async () => {
    const wrongDex = {
      data: [
        { attributes: { address: "Xy" }, relationships: { dex: { data: { id: "raydium" } } } },
      ],
    };
    await expect(
      resolveMeasurementPool({
        get: async (p) => {
          if (p.includes("dexes")) throw new Error("404 not found");
          return wrongDex;
        },
      }),
    ).rejects.toThrow(/both measurement-pool endpoints failed/);
  });

  it("summarizes the fixture window against the independent recomputation", () => {
    const { candles } = candlesFromRows(rows, anchor);
    const deduped = dedupeCandles(candles).candles;
    const summary = summarizeBars(deduped, anchor);

    const closes = deduped.map((c) => Number(c.close));
    const returns: number[] = [];
    for (let i = 1; i < closes.length; i++) {
      returns.push(Math.abs(Math.log(closes[i]! / closes[i - 1]!)) * 10_000);
    }
    const sorted = [...returns].sort((a, b) => a - b);
    const expectedP95 = sorted[Math.ceil(0.95 * sorted.length) - 1]!;
    const swapBars = deduped.filter((c) => c.volumeUsd > 0).length;

    expect(summary.returnedCoverage7d).toBe(deduped.length / EXPECTED_BARS_7D);
    expect(summary.swapCoverage).toBe(swapBars / EXPECTED_BARS_7D);
    expect(summary.retentionDays).toBe(0);
    expect(summary.largestCompleteHorizonDays).toBe(0);
    // reciprocal division order differs by <2e-12 from the module's sorted order
    expect(summary.r1mP95Bps).toBeCloseTo(expectedP95, 10);
  });

  it("fails the volatility summary when the window holds fewer than 30 bars", () => {
    const { candles } = candlesFromRows(rows.slice(0, 20), anchor);
    expect(() => summarizeBars(dedupeCandles(candles).candles, anchor)).toThrow(/30/);
  });
});
