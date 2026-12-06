// Gate G3 (Task 31, SPEC-BE §9.3): orientation and reconciliation on the
// fixed candidate pool. §7.1 orientation is proven on both sides of the
// seam — importPosition decodes the chain pool the position points at
// (mints, decimals, sqrt price), then loadMarketData verifies the CoinGecko
// base/quote + decimals mapping against those Orca mints by address and
// holds the candle-versus-now gap within per-run τ — and the capped
// anomaly sample is re-derived through analyzeAnomalySample (Task 13) from
// the exact inputs loadMarketData used: ≥99% of sampled trades price
// within their candle's ±0.1% band and the sample reconciles within 2% of
// the actual sampled sub-window OHLCV volume. The gate re-derives; it
// never echoes an intermediate.
//
// The candidate of record comes from the committed G1 evidence (the fixed
// pool + position mint; never re-ranked here), and the position NFT holder
// is discovered read-only on chain — the import re-verifies ownership
// itself (DR-1: the recorded owner is the presumed fee payer).
//
// Importing this module is side-effect free (tests import its helpers);
// the gate body runs only when the script is executed directly.
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getBase58Decoder } from "@solana/kit";
import { analyzeAnomalySample, type Trade } from "../../src/econ/anomaly";
import { cmpDec, divDec, mulDec, type Dec } from "../../src/econ/units";
import { importPosition } from "../../src/pipeline/import";
import { assertBase58, loadMarketData, type MarketData } from "../../src/pipeline/market";
import { CoinGeckoClient } from "../../src/providers/coingecko";
import { RpcClient } from "../../src/providers/rpc";
import type { GateEvidence } from "../../src/schema/gate";
import { env, runGate } from "./lib";

/**
 * §9.3 OHLCV span for the reconciliation load: the trailing anomaly window
 * is 24h, so two days of minute bars cover it with hole margin at a
 * fraction of the full-retention OHLCV budget (§7.2 ≤25-call typical run;
 * coverage and retention at the full span are G2's gate, not G3's).
 */
export const RECONCILIATION_SPAN_DAYS = 2;

/** The pool's A/B mints as importPosition normalizes them (receipt schema). */
export type PoolMints = {
  a: { address: string; decimals: number };
  b: { address: string; decimals: number };
};

const VALIDITY_MIN_PCT = "99";
const MISMATCH_MAX_PCT = "2";
const HUNDRED = "100";

/** §7.1 mint → decimals mapping, canonical A then B order, keyed by address. */
export function mintDecimalsMap(mints: PoolMints): Record<string, number> {
  return { [mints.a.address]: mints.a.decimals, [mints.b.address]: mints.b.decimals };
}

/**
 * §7.1 mapping defect between the MarketData orientation and the Orca pool
 * mints — compared by mint address and decimals, never symbol; null when
 * the mapping holds.
 */
export function orientationMismatch(
  mints: PoolMints,
  orientation: MarketData["orientation"],
): string | null {
  if (orientation.baseMint !== mints.a.address) return "base_mint";
  if (orientation.quoteMint !== mints.b.address) return "quote_mint";
  if (orientation.decimalsA !== mints.a.decimals) return "decimals_a";
  if (orientation.decimalsB !== mints.b.decimals) return "decimals_b";
  return null;
}

/** What reconcileSample re-derives the §9.3 figures from — the exact
 * inputs `anomaly` was computed from, exposed by Task 27's MarketData. */
export interface ReconciliationInputs {
  orientation: MarketData["orientation"];
  sample: Trade[];
  candleByMinute: Map<number, { low: Dec; high: Dec }>;
  priceBperA: (t: Trade) => Dec;
  ohlcvVolumeB: Dec;
  sampledWindowVolumeB: Dec;
}

export interface G3Reconciliation {
  /** §7.1 mapping holds between MarketData orientation and pool mints. */
  orientationMatchesPool: boolean;
  /** Sampled trades within their candle's ±0.1% band, % of the sample. */
  tradeValidityPct: Dec | null;
  /** |sampled notional − sub-window OHLCV volume| as % of that volume (Task 13). */
  notionalMismatchPct: Dec;
  /** The compared §9.3 sub-window — the sample's own minute bounds; the
   * sample loadMarketData exposes is already bounded to the fully covered
   * minutes it reconciles against. Null only when nothing was sampled. */
  sampledWindow: { startUtc: string; endUtc: string } | null;
  /** True exactly when the §9.3 gates hold and Task 13 raised no reason. */
  withinGates: boolean;
  reasons: string[];
}

/**
 * Re-derives the §9.3 figures through Task 13's analyzeAnomalySample on
 * the sample, candle map and match-scale volumes the anomaly result was
 * computed from, then applies the ≥99% / ≤2% gates explicitly so the
 * evidence carries the measured numbers, not a bare `supported` flag.
 */
export function reconcileSample(inputs: ReconciliationInputs, mints: PoolMints): G3Reconciliation {
  const reasons: string[] = [];
  const mappingDefect = orientationMismatch(mints, inputs.orientation);
  if (mappingDefect !== null) reasons.push(`orientation_${mappingDefect}`);

  const recheck = analyzeAnomalySample(
    inputs.sample,
    inputs.candleByMinute,
    inputs.priceBperA,
    inputs.ohlcvVolumeB,
    inputs.sampledWindowVolumeB,
  );
  reasons.push(...recheck.reasons);

  let tradeValidityPct: Dec | null = null;
  if (inputs.sample.length > 0) {
    tradeValidityPct = divDec(
      mulDec(String(recheck.tradesValidated), HUNDRED),
      String(inputs.sample.length),
    );
    if (cmpDec(tradeValidityPct, VALIDITY_MIN_PCT) < 0) {
      reasons.push(`trade_validity_below_${VALIDITY_MIN_PCT}pct`);
    }
  }
  if (cmpDec(recheck.notionalMismatchPct, MISMATCH_MAX_PCT) > 0) {
    reasons.push(`notional_mismatch_above_${MISMATCH_MAX_PCT}pct`);
  }

  let sampledWindow: G3Reconciliation["sampledWindow"] = null;
  if (inputs.sample.length > 0) {
    let first = inputs.sample[0]!.blockTimeUtc;
    let last = first;
    for (const t of inputs.sample) {
      if (t.blockTimeUtc < first) first = t.blockTimeUtc;
      if (t.blockTimeUtc > last) last = t.blockTimeUtc;
    }
    // The compared window loadMarketData reconciled over: the sample it
    // exposes is already bounded to the fully covered minutes, so the
    // window is simply the sample's own minute span.
    const startSec = Math.floor(first / 60) * 60;
    const endSec = Math.floor(last / 60) * 60;
    if (startSec <= endSec) {
      sampledWindow = {
        startUtc: new Date(startSec * 1000).toISOString(),
        endUtc: new Date(endSec * 1000).toISOString(),
      };
    }
  }

  return {
    orientationMatchesPool: mappingDefect === null,
    tradeValidityPct,
    notionalMismatchPct: recheck.notionalMismatchPct,
    sampledWindow,
    withinGates: reasons.length === 0,
    reasons,
  };
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export interface CandidateOfRecord {
  poolAddress: string;
  positionMint: string;
  evidenceFile: string;
}

/**
 * The fixed candidate from the newest committed G1 evidence — G3
 * reconciles the pool of record, it never re-ranks (fallback to the next
 * pool is G1's §2.4 walk, not a G3 decision).
 */
export function candidateOfRecord(
  evidenceDir = path.join(REPO_ROOT, "evidence", "day-1"),
): CandidateOfRecord {
  const names = readdirSync(evidenceDir)
    .filter((name) => /^g1-candidate-\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort();
  const newest = names.at(-1);
  if (newest === undefined) {
    throw new Error("no g1-candidate evidence: run gate G1 first — the candidate of record is unfixed");
  }
  const parsed = JSON.parse(readFileSync(path.join(evidenceDir, newest), "utf8")) as {
    measured?: string;
  };
  const match = /candidate pool (\S+), position mint (\S+),/.exec(parsed.measured ?? "");
  if (match === null) {
    throw new Error(`g1-candidate evidence ${newest} carries no candidate line`);
  }
  const [, poolAddress, positionMint] = match;
  assertBase58([poolAddress, positionMint]);
  return { poolAddress, positionMint, evidenceFile: newest };
}

/** SPL Token program — the position NFT mint's owner in the common case. */
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
/** Token-2022 — same base account layout (mint[32] owner[32] amount u64). */
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNjLzt6CfTDu9tPqXLNBRdsS9su9tM4hRSo3";

/**
 * Read-only holder of the position NFT: the mint's token program, then the
 * standard `getTokenLargestAccounts` read — an NFT's supply is one, so its
 * single amount ≥ 1 entry is the holder token account, and the account
 * bytes decode to the owning wallet (SPL token account layout:
 * mint[32] owner[32] amount u64 LE; extensions append under Token-2022).
 * Identity read, not an economics read: freshness screens belong to the
 * import's same-slot phases, which re-read everything with slot
 * assertions. Exported for the gate scripts that need the same read-only
 * identity (G6 feeds it to the §5 snapshot as the recorded owner); the
 * per-gate copies in g4/g5 consolidate at final review.
 */
export async function resolveNftHolder(rpc: RpcClient, positionMint: string): Promise<string> {
  const read = await rpc.getMultipleAccountsSameSlot([positionMint]);
  const mintAccount = read.accounts[0];
  if (mintAccount === null) {
    throw new Error(`position mint ${positionMint} has no account on chain`);
  }
  const tokenProgram = mintAccount.owner;
  if (tokenProgram !== TOKEN_PROGRAM_ID && tokenProgram !== TOKEN_2022_PROGRAM_ID) {
    throw new Error(`position mint owned by unsupported token program ${tokenProgram}`);
  }
  const held = (await rpc.getTokenLargestAccounts(positionMint)).filter(
    (entry) => entry.amount > BigInt(0),
  );
  if (held.length === 0) {
    throw new Error(`no token account holds the position NFT ${positionMint}`);
  }
  if (held.length > 1) {
    throw new Error(
      `${held.length} token accounts hold the position NFT ${positionMint} — ambiguous holder`,
    );
  }
  const holder = held[0]!;
  const accountRead = await rpc.getMultipleAccountsSameSlot([holder.address]);
  const holderAccount = accountRead.accounts[0];
  if (holderAccount === null) {
    throw new Error(`holder token account ${holder.address} has no account on chain`);
  }
  if (holderAccount.data.length < 64) {
    throw new Error(`holder token account ${holder.address} data too short for a token account`);
  }
  return getBase58Decoder().decode(holderAccount.data.slice(32, 64));
}

const meta: Omit<GateEvidence, "verdict" | "measured" | "runAtUtc"> = {
  gate: "g3-orientation",
  passCriterion:
    "On the fixed candidate pool (SPEC-BE §9.3): §7.1 orientation holds — CoinGecko base/quote and " +
    "decimals map onto the Orca A/B mints by address and the candle-versus-now gap is within per-run τ — " +
    "and the capped anomaly sample re-derived through Task 13 shows ≥99% of trades within their " +
    "candle's ±0.1% band and ≤2% notional mismatch on the actual sampled sub-window",
  failAction:
    "Re-target before Day 7 — the lane holds and the decision is surfaced to RECTOR; never worked around",
  inputs: [
    "evidence/day-1/g1-candidate-<date>.json (candidate of record; never re-ranked here)",
    "pro-api.coingecko.com GET /onchain/networks/solana/pools/<pool>/info (§7.1 orientation proof)",
    "pro-api.coingecko.com GET /onchain/networks/solana/pools/<pool>/ohlcv/minute (2-day span; candle bands + per-run τ)",
    "pro-api.coingecko.com GET /onchain/networks/solana/pools/<pool>/trades (≤10 pages / 3,000 trades, UTC-day sample)",
    "pro-api.coingecko.com GET /onchain/networks/solana/pools/<pool>/token_price + GET /onchain/networks/solana/tokens/<mintA>/info",
    "COINGECKO_API_KEY (header only, never URL)",
    "SOLANA_RPC_URL + SOLANA_RPC_ALLOWLIST (names only, values never printed)",
    "getTokenLargestAccounts + holder token account owner decode (position NFT holder, read-only)",
    "importPosition same-slot finalized reads (position, whirlpool, mints, rewards) + §3.5 fee-payer preflight",
    "config/policy.json + config/day1-caps.json (τ lag cap)",
  ],
};

async function orientAndReconcile(): Promise<GateEvidence> {
  const runAtUtc = new Date().toISOString();
  const cg = new CoinGeckoClient({ apiKey: env("COINGECKO_API_KEY") ?? "" });
  const rpc = RpcClient.fromEnv();
  const candidate = candidateOfRecord();
  const ownerWallet = await resolveNftHolder(rpc, candidate.positionMint);

  const imported = await importPosition(candidate.positionMint, { rpc, ownerWallet });
  if (!imported.ok) {
    return {
      ...meta,
      runAtUtc,
      verdict: "fail",
      measured:
        `import rejected: ${imported.reason} for position ${candidate.positionMint} of pool ${candidate.poolAddress}; ` +
        `detail: ${JSON.stringify({ orientation: "fail", poolAddress: candidate.poolAddress, positionMint: candidate.positionMint, rejection: imported.reason })}`,
    };
  }

  const pool = imported.position.pool;
  const marketResult = await loadMarketData(
    { cg, spanDays: RECONCILIATION_SPAN_DAYS },
    pool,
    BigInt(pool.sqrtPriceX64),
  );
  if (!marketResult.ok) {
    return {
      ...meta,
      runAtUtc,
      verdict: "fail",
      measured:
        `loadMarketData typed failure on pool ${candidate.poolAddress}: ${JSON.stringify(marketResult.failure)}; ` +
        `detail: ${JSON.stringify({ orientation: "fail", poolAddress: candidate.poolAddress, positionMint: candidate.positionMint })}`,
    };
  }

  const data = marketResult.data;
  const reconciliation = reconcileSample(
    {
      orientation: data.orientation,
      sample: data.anomalyInputs.sample,
      candleByMinute: data.anomalyInputs.candleByMinute,
      priceBperA: data.priceBperA,
      ohlcvVolumeB: data.anomalyInputs.ohlcvVolumeB,
      sampledWindowVolumeB: data.anomalyInputs.sampledWindowVolumeB,
    },
    pool.mints,
  );

  const pass = reconciliation.withinGates && reconciliation.orientationMatchesPool;
  const detail = {
    orientation: pass ? "pass" : "fail",
    poolAddress: pool.address,
    positionMint: candidate.positionMint,
    ownerWallet,
    mintDecimalsMap: mintDecimalsMap(pool.mints),
    tradeValidityPct: reconciliation.tradeValidityPct,
    notionalMismatchPct: reconciliation.notionalMismatchPct,
    sampledWindow: reconciliation.sampledWindow,
    sampledTrades: data.anomalyInputs.sample.length,
    anomalousFraction: data.anomaly.fraction,
    tauBps: data.tauBps,
    lagSeconds: data.lagSeconds,
    spanDays: RECONCILIATION_SPAN_DAYS,
    horizonDays: data.horizonDays,
    dataQuality: data.dataQuality,
    reasons: reconciliation.reasons,
  };
  const measured = pass
    ? `orientation pass on pool ${candidate.poolAddress}: CG base/quote and decimals map onto the Orca mints ` +
      `by address; ${data.anomalyInputs.sample.length} sampled trade(s), validity ${reconciliation.tradeValidityPct}% ` +
      `(floor ${VALIDITY_MIN_PCT}%), notional mismatch ${reconciliation.notionalMismatchPct}% (cap ${MISMATCH_MAX_PCT}%) ` +
      `over the sampled sub-window ${reconciliation.sampledWindow?.startUtc}..${reconciliation.sampledWindow?.endUtc}; ` +
      `candle-vs-now gap within per-run τ ${data.tauBps}bps; detail: ${JSON.stringify(detail)}`
    : `orientation/reconciliation failed on pool ${candidate.poolAddress}: ${reconciliation.reasons.join(", ")}; ` +
      `detail: ${JSON.stringify(detail)}`;

  return { ...meta, runAtUtc, verdict: pass ? "pass" : "fail", measured };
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
  const verdict = await runGate(meta, orientAndReconcile);
  console.log(`g3-orientation: ${verdict}`);
  if (verdict === "fail") {
    process.exitCode = 1;
  }
}
