import { describe, expect, it } from "vitest";
import {
  decodeMismatches,
  pickDecodeSample,
  vaultExclusion,
  verificationOutcome,
  DECODE_SAMPLE_SIZE,
  type DecodedPosition,
  type G4Legs,
} from "../../scripts/gates/g4-discovery";
import type { WhirlpoolPositionSummary } from "../../src/providers/rpc";

// Synthetic SOL/USDC-shaped discovery universe: the candidate of record
// first in provider order, then filler positions.
const POOL = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const CANDIDATE = "4qM6KLrip8VDgg3qMuM87Gk7gkKsG3AGiD2nXPJvnMr6";
const FILLER = [
  "3nMFtVBhYMTddVoVQ3rLCooo4Nju3U7Y6nsrpUgwgoTX",
  "7tM2Tv1LeSPQ3ixUnmStw4HL3jHvnqHmNiLBBYzkFhiE",
  "9cV2nfkZTDfBBdqxBfAvbR24NeExwpp3DyGxfAhMgbY2",
  "AVUC10vFQeuT28jeNkmZ2q4CdJBzHuMEAa4LBvK6YZSa",
  "B3pqEE6dAfpqHmLvcfP8SDMbc7FwNSumSZVXnbtdE8jZ",
  "C9xrsshiWpS1zLRBjm1ZKDTct9Fpwi9dpYmMkwPbynv5",
];

function summaryOf(mint: string, tickLower: number, tickUpper: number): WhirlpoolPositionSummary {
  return {
    positionAccount: `acct-${mint.slice(0, 8)}`,
    whirlpool: POOL,
    positionMint: mint,
    liquidity: BigInt("1234567890"),
    tickLowerIndex: tickLower,
    tickUpperIndex: tickUpper,
  };
}

const UNIVERSE: WhirlpoolPositionSummary[] = [
  summaryOf(CANDIDATE, -120, 480),
  ...FILLER.map((mint, i) => summaryOf(mint, -60 * (i + 1), 60 * (i + 1))),
];

const cleanLegs: G4Legs = {
  mechanismSupported: true,
  candidateDiscoverable: true,
  decodeSample: [
    { positionAccount: UNIVERSE[0].positionAccount, mint: CANDIDATE, mismatches: [] },
    { positionAccount: UNIVERSE[1].positionAccount, mint: FILLER[0], mismatches: [] },
  ],
  exclusion: { excluded: [], candidateExcluded: false },
  candidateHolderIsVault: false,
};

/** The official decode agreeing with a summary, as decodePosition returns it. */
function decodedOf(summary: WhirlpoolPositionSummary, pool = POOL): DecodedPosition {
  return {
    whirlpool: pool,
    positionMint: summary.positionMint,
    liquidity: summary.liquidity,
    tickLowerIndex: summary.tickLowerIndex,
    tickUpperIndex: summary.tickUpperIndex,
  };
}

describe("pickDecodeSample", () => {
  it("puts the candidate of record first, then fills in provider order", () => {
    const sample = pickDecodeSample(UNIVERSE, CANDIDATE, 3);
    expect(sample.map((entry) => entry.positionMint)).toEqual([
      CANDIDATE,
      FILLER[0],
      FILLER[1],
    ]);
    expect(sample[0].positionAccount).toBe(UNIVERSE[0].positionAccount);
  });

  it("defaults to the gate's sample size", () => {
    const sample = pickDecodeSample(UNIVERSE, CANDIDATE);
    expect(sample).toHaveLength(DECODE_SAMPLE_SIZE);
    expect(sample[0].positionMint).toBe(CANDIDATE);
  });

  it("does not repeat a mint when provider order revisits it", () => {
    const sample = pickDecodeSample(
      [UNIVERSE[0], UNIVERSE[0], UNIVERSE[1]],
      CANDIDATE,
      2,
    );
    expect(sample.map((entry) => entry.positionMint)).toEqual([CANDIDATE, FILLER[0]]);
  });

  it("returns every summary when the universe is smaller than the sample", () => {
    const sample = pickDecodeSample([UNIVERSE[0], UNIVERSE[1]], CANDIDATE, DECODE_SAMPLE_SIZE);
    expect(sample.map((entry) => entry.positionMint)).toEqual([CANDIDATE, FILLER[0]]);
  });

  it("refuses a candidate the mechanism did not discover", () => {
    expect(() => pickDecodeSample(UNIVERSE.slice(1), CANDIDATE, 3)).toThrow(
      `candidate mint ${CANDIDATE} is not among the discovered positions`,
    );
  });
});

describe("decodeMismatches", () => {
  it("accepts an official decode that reproduces the client-side facts", () => {
    expect(decodeMismatches(decodedOf(UNIVERSE[0]), UNIVERSE[0], POOL)).toEqual([]);
  });

  it("names the field when the decode points at another whirlpool", () => {
    expect(decodeMismatches(decodedOf(UNIVERSE[0], FILLER[0]), UNIVERSE[0], POOL)).toEqual([
      "whirlpool",
    ]);
  });

  it("names the field when the decoded mint differs from the summary mint", () => {
    const decoded = { ...decodedOf(UNIVERSE[0]), positionMint: UNIVERSE[1].positionMint };
    expect(decodeMismatches(decoded, UNIVERSE[0], POOL)).toEqual(["position_mint"]);
  });

  it("names the selection facts when liquidity or the tick bounds disagree", () => {
    const decoded = decodedOf(UNIVERSE[0]);
    expect(decodeMismatches({ ...decoded, liquidity: BigInt(1) }, UNIVERSE[0], POOL)).toEqual([
      "liquidity",
    ]);
    expect(
      decodeMismatches({ ...decoded, tickLowerIndex: -1 }, UNIVERSE[0], POOL),
    ).toEqual(["tick_lower"]);
    expect(
      decodeMismatches({ ...decoded, tickUpperIndex: 1 }, UNIVERSE[0], POOL),
    ).toEqual(["tick_upper"]);
  });

  it("names every disagreeing field together", () => {
    const mismatches = decodeMismatches(
      { whirlpool: FILLER[0], positionMint: FILLER[1], liquidity: BigInt(0), tickLowerIndex: 0, tickUpperIndex: 1 },
      UNIVERSE[0],
      POOL,
    );
    expect(mismatches).toEqual(["whirlpool", "position_mint", "liquidity", "tick_lower", "tick_upper"]);
  });
});

describe("vaultExclusion", () => {
  const mints = UNIVERSE.map((entry) => entry.positionMint);

  it("excludes discovered positions whose mint a vault holds, in provider order", () => {
    const held = [mints[3], mints[1], mints[4]];
    const outcome = vaultExclusion(held, mints, CANDIDATE);
    expect(outcome.excluded).toEqual([mints[1], mints[3], mints[4]]);
    expect(outcome.candidateExcluded).toBe(false);
  });

  it("flags the candidate when the candidate's mint is vault-held", () => {
    const outcome = vaultExclusion([CANDIDATE], mints, CANDIDATE);
    expect(outcome.excluded).toEqual([CANDIDATE]);
    expect(outcome.candidateExcluded).toBe(true);
  });

  it("excludes nothing when no vault holds a discovered mint", () => {
    const outcome = vaultExclusion(["So11111111111111111111111111111111111111112"], mints, CANDIDATE);
    expect(outcome.excluded).toEqual([]);
    expect(outcome.candidateExcluded).toBe(false);
  });
});

describe("verificationOutcome", () => {
  it("passes when every verification leg holds", () => {
    expect(verificationOutcome(cleanLegs)).toEqual({ pass: true, reasons: [] });
  });

  it("records mechanism_unsupported when the provider rejected the filter", () => {
    expect(verificationOutcome({ ...cleanLegs, mechanismSupported: false }).reasons).toEqual([
      "mechanism_unsupported",
    ]);
  });

  it("records candidate_missing when the of-record mint is not discovered", () => {
    expect(verificationOutcome({ ...cleanLegs, candidateDiscoverable: false }).reasons).toEqual([
      "candidate_missing",
    ]);
  });

  it("records decode_mismatch when any sampled decode disagrees", () => {
    const decodeSample = [
      { positionAccount: UNIVERSE[0].positionAccount, mint: CANDIDATE, mismatches: [] },
      { positionAccount: UNIVERSE[1].positionAccount, mint: FILLER[0], mismatches: ["whirlpool"] },
    ];
    expect(verificationOutcome({ ...cleanLegs, decodeSample }).reasons).toEqual(["decode_mismatch"]);
  });

  it("records both candidate legs when the candidate is vault-owned", () => {
    const outcome = verificationOutcome({
      ...cleanLegs,
      exclusion: { excluded: [CANDIDATE], candidateExcluded: true },
      candidateHolderIsVault: true,
    });
    expect(outcome.reasons).toEqual(["candidate_vault_owned", "candidate_holder_vault_class"]);
    expect(outcome.pass).toBe(false);
  });

  it("lists every failing reason together", () => {
    const outcome = verificationOutcome({
      mechanismSupported: false,
      candidateDiscoverable: false,
      decodeSample: [{ positionAccount: "acct", mint: CANDIDATE, mismatches: ["decode_failed"] }],
      exclusion: { excluded: [CANDIDATE], candidateExcluded: true },
      candidateHolderIsVault: true,
    });
    expect(outcome.reasons).toEqual([
      "mechanism_unsupported",
      "candidate_missing",
      "decode_mismatch",
      "candidate_vault_owned",
      "candidate_holder_vault_class",
    ]);
    expect(outcome.pass).toBe(false);
  });
});
