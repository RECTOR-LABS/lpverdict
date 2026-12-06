import { z } from "zod";

/**
 * The receipt contract (SPEC-BE §3/§4): zod schemas are the single source of
 * truth for every verdict / inspect / request-exit JSON shared BE↔FE. Field
 * sets are frozen under `modelVersion: "lpverdict-orca-clmm-v1"` and committed
 * whole so later tasks build against one shape.
 *
 * Hash discipline (SPEC-BE §4, carried from the T4 review): every field that
 * enters a hashed structure is pinned to exactly one JS type — quantities and
 * token amounts as canonical decimal strings (`DecSchema`), slots/ticks/
 * counts as integers (`z.number().int()`), timestamps as ISO strings or
 * integer UTC seconds as the field states. A field that flipped between
 * string and number across runs would serialize differently under
 * canonicalJson and diverge compute-time from replay-time hashes.
 */

/* ───────────────────────── Taxonomy enums ───────────────────────── */

export const ImportRejectionReason = z.enum([
  "NON_ORCA_POSITION",
  "ADAPTIVE_FEE_POOL",
  "SPLASH_FULL_RANGE_POOL",
  "VAULT_OWNED_POSITION",
  "POSITION_BUNDLE",
  "NON_TRANSFERABLE_POSITION",
  "UNSUPPORTED_TOKEN_EXTENSION",
  "OWNER_MISMATCH",
  "NON_ORCA_PROTOCOL",
]);
export type ImportRejectionReason = z.infer<typeof ImportRejectionReason>;

export const TerminalFailureCode = z.enum([
  "SNAPSHOT_UNSTABLE",
  "STALE_SOURCE",
  "DATA_COVERAGE_INSUFFICIENT",
  "INSUFFICIENT_HISTORY",
  "ANOMALY_UNSUPPORTED",
  "DISCOVERY_UNSUPPORTED",
  "POOL_PRICE_MISMATCH",
  "CURSOR_FAILURE",
  "REWARD_VALUATION_UNSUPPORTED",
]);
export type TerminalFailureCode = z.infer<typeof TerminalFailureCode>;

export const VerdictOutcome = z.enum(["WAIT", "REBALANCE", "REDUCE", "EXIT", "UNCERTAIN"]);
export type VerdictOutcome = z.infer<typeof VerdictOutcome>;

export const ConfidenceCategory = z.enum(["robust", "conditional", "not supportable"]);
export type ConfidenceCategory = z.infer<typeof ConfidenceCategory>;

export const PerArmReason = z.enum([
  "REBALANCE_INFEASIBLE_FUNDS",
  "REBALANCE_INFEASIBLE_RESIDUAL",
]);
export type PerArmReason = z.infer<typeof PerArmReason>;

export const ReceiptWarning = z.enum([
  "ACTIVE_SHARE_WARNING",
  "ACTIVE_SHARE_UNSUPPORTED",
  "SINGLE_TOKEN_RANGE_EXPOSURE",
]);
export type ReceiptWarning = z.infer<typeof ReceiptWarning>;

export const Action = z.enum(["WAIT", "REBALANCE", "REDUCE", "EXIT"]);
export type Action = z.infer<typeof Action>;

/** Canonical decimal string (SPEC-BE §4): no exponent notation, no floats. */
export const DecSchema = z.string().regex(/^-?\d+(\.\d+)?$/);

/* ─────────────────────── Nested state schemas ─────────────────────── */

export const MintStateSchema = z.object({
  address: z.string(),
  decimals: z.number().int(),
  symbol: z.string().optional(),
  freezeAuthority: z.string().nullable(),
});
export type MintState = z.infer<typeof MintStateSchema>;

export const PoolStateSchema = z.object({
  address: z.string(),
  dexId: z.literal("orca"),
  feeRateHundredthsBp: z.number().int(),
  protocolFeeRateBp: z.number().int(),
  tickSpacing: z.number().int(),
  sqrtPriceX64: z.string(),
  currentTick: z.number().int(),
  liquidityPool: z.string(),
  feeTierIndex: z.number().int(),
  isFixedFee: z.literal(true),
  mints: z.object({ a: MintStateSchema, b: MintStateSchema }),
  lowerTick: z.number().int(),
  upperTick: z.number().int(),
});
export type PoolState = z.infer<typeof PoolStateSchema>;

export const PositionStateSchema = z.object({
  mint: z.string(),
  positionAccount: z.string(),
  owner: z.string(),
  lowerTick: z.number().int(),
  upperTick: z.number().int(),
  liquidityL: z.string(),
  feeOwedA: z.string(),
  feeOwedB: z.string(),
  openingTimeUtc: z.number().int().nullable(),
});
export type PositionState = z.infer<typeof PositionStateSchema>;

export const RewardModelingStateSchema = z.object({
  mint: z.string(),
  emissionsPerSecond: z.string(),
  vaultBalanceRaw: z.string(),
  priceUsd: z.string().nullable(),
  state: z.enum(["modeled", "excluded"]),
  // §4 canonicalization renders an absent field as null in stored JSON, so
  // the replay path must accept both the absent and the null form (T37/44).
  reason: z.string().nullish(),
});
export type RewardModelingState = z.infer<typeof RewardModelingStateSchema>;

export const DiscoveryRecordSchema = z.object({
  ranked: z.array(
    z.object({
      poolAddress: z.string(),
      volume7dB: DecSchema,
      rejectedReason: ImportRejectionReason.optional(),
    }),
  ),
  rejections: z.array(
    z.object({ poolAddress: z.string(), reason: z.string() }),
  ),
  selected: z.object({
    poolAddress: z.string(),
    positionMint: z.string(),
    activeShare: z.string(),
  }),
  walletMode: z.enum(["third_party_owner_as_fee_payer", "rector_funded_wallet"]),
});
export type DiscoveryRecord = z.infer<typeof DiscoveryRecordSchema>;

export const CurrentEconomicsSchema = z.object({
  amountA: z.string(),
  amountB: z.string(),
  priceP0: z.string(),
  lowerBound: z.string(),
  upperBound: z.string(),
  inRange: z.boolean(),
  feesOwedCurrent: z.string(),
  principalValueB: z.string(),
  totalValueB: z.string(),
  // §6.10 unit basis: PERCENT-form share ("0.2" = 0.2%), converted from the
  // fraction s0 at the engine's export boundary.
  activeShare: z.string(),
  // §6.10 unit basis: PERCENT-form strings ("62.4251" = 62.4251%); the
  // engine ×100s the fraction share at the export boundary. UNKNOWN stays
  // the receipt's own absence marker.
  exposureAPct: z.union([z.string(), z.literal("UNKNOWN")]),
  exposureBPct: z.union([z.string(), z.literal("UNKNOWN")]),
  inventory: z.object({ closeQuoteA: z.string(), closeQuoteB: z.string() }),
  declaredTopUp: z.object({ a: z.string(), b: z.string() }).nullable(),
  warnings: z.array(ReceiptWarning),
  rewardStates: z.array(RewardModelingStateSchema),
});
export type CurrentEconomics = z.infer<typeof CurrentEconomicsSchema>;

export const BaselinesSchema = z.object({
  hodlValue: z.string(),
  passiveValue: z.string(),
  ilPct: z.string(),
  depositHodlAllowed: z.boolean(),
});
export type Baselines = z.infer<typeof BaselinesSchema>;

export const LvrStateSchema = z.object({
  state: z.enum(["enabled", "suppressed"]),
  reason: z.string().optional(),
  rateBPerSecond: z.string().optional(),
});
export type LvrState = z.infer<typeof LvrStateSchema>;

export const ArmEconomicsSchema = z.object({
  action: Action,
  bounds: z.object({ lower: z.string(), upper: z.string() }),
  liquidity: z.string(),
  // §6.10 unit basis: PERCENT-form share, converted from the fraction s_a
  // at the engine's export boundary (the internal arms stay fraction).
  activeShareAfter: z.string(),
  tir: z.object({ min: z.string(), mid: z.string(), max: z.string() }),
  costsByLevel: z.record(
    z.enum(["low", "base", "high"]),
    z.object({
      total: z.string(),
      allowanceRange: z.tuple([z.string(), z.string()]).nullable(),
      downtime: z.string(),
    }),
  ),
  withdrawn: z.object({ a: z.string(), b: z.string() }).optional(),
  residual: z.object({ a: z.string(), b: z.string() }).optional(),
  candidate: z.object({ j: z.number().int(), lowerTick: z.number().int(), upperTick: z.number().int() }).optional(),
  reasons: z.array(PerArmReason),
  warnings: z.array(ReceiptWarning),
});
export type ArmEconomics = z.infer<typeof ArmEconomicsSchema>;

const SeriesCountsSchema = z.object({
  inside: z.number().int(),
  outside: z.number().int(),
  straddling: z.number().int(),
  missing: z.number().int(),
});

export const ScenarioCellSchema = z.object({
  price: z.string(),
  horizonDays: z.number().int().min(1),
  volumeQ: z.enum(["0.25", "0.50", "0.75"]),
  tirLevel: z.enum(["min", "mid", "max"]),
  coverage: z.string(),
  costLevel: z.enum(["low", "base", "high"]),
  anomalyLevel: z.enum(["observed", "adjusted"]),
  endpointEligible: z.record(Action, z.boolean()),
  feeIncome: z.record(Action, z.string()),
  rewardIncome: z.record(Action, z.string()),
  rewardExcluded: z.string().optional(),
  netValue: z.record(Action, z.string()),
  delta: z.record(Action.exclude(["WAIT"]), z.string()),
  core: z.boolean(),
  seriesCounts: SeriesCountsSchema,
});
export type ScenarioCell = z.infer<typeof ScenarioCellSchema>;

export const TypedFailureSchema = z.object({
  code: TerminalFailureCode,
  measured: z.string().optional(),
  threshold: z.string().optional(),
  next: z.string(),
});
export type TypedFailure = z.infer<typeof TypedFailureSchema>;

export const InspectRejectedSchema = z.object({
  // Spent (one inspection per run) or the advisory action disagreeing with
  // the server-selected inspectTarget (Task 38).
  code: z.enum(["INSPECT_ALREADY_RUN", "INSPECT_TARGET_MISMATCH"]),
  snapshotId: z.string(),
  expected: Action.optional(),
});

export type InspectRejected = z.infer<typeof InspectRejectedSchema>;

/* ────────────────────────── Receipt envelope ────────────────────────── */

export const SourceManifestSchema = z.object({
  endpoints: z.array(
    z.object({
      endpoint: z.string(),
      params: z.record(z.string(), z.string()),
      fetchedAtUtc: z.string(),
      cursor: z.string().optional(),
    }),
  ),
  rpcReads: z.array(
    z.object({
      method: z.string(),
      // Nullable: slot-less reads record null — a recorded 0 would fabricate a slot.
      contextSlot: z.number().int().nullable(),
      fetchedAtUtc: z.string(),
    }),
  ),
  quota: z.object({
    startRemaining: z.string().nullable(),
    endRemaining: z.string().nullable(),
  }),
  attribution: z.object({ coingecko: z.literal(true) }),
});
export type SourceManifest = z.infer<typeof SourceManifestSchema>;

export const VerdictReceiptSchema = z.object({
  snapshotId: z.string(),
  computedAt: z.string(),
  chainSlot: z.number().int(),
  dataAsOf: z.string(),
  usdAsOf: z.string(),
  freshUntilUtc: z.string(),
  modelVersion: z.literal("lpverdict-orca-clmm-v1"),
  inputs: z.object({
    position: PositionStateSchema,
    pool: PoolStateSchema,
    discovery: DiscoveryRecordSchema,
    overrides: z
      .object({
        volumeQ: z.enum(["0.25", "0.50", "0.75"]).optional(),
        costLevel: z.enum(["low", "base", "high"]).optional(),
      })
      .nullable(),
  }),
  manifest: SourceManifestSchema,
  current: CurrentEconomicsSchema,
  baselines: BaselinesSchema,
  lvr: LvrStateSchema,
  cells: z.array(ScenarioCellSchema),
  arms: z.record(Action, ArmEconomicsSchema),
  perArmReasons: z.partialRecord(Action, z.array(PerArmReason)),
  warnings: z.array(ReceiptWarning),
  excludedComponents: z.array(z.string()),
  selectedAction: Action,
  inspectTarget: Action,
  outcome: VerdictOutcome,
  confidence: ConfidenceCategory,
  failingCells: z.array(z.string()),
  priceSeries: z.array(
    z.object({
      tsUtc: z.number().int(),
      close: z.string().nullable(),
      status: z.enum(["inside", "outside", "straddling", "missing"]),
    }),
  ),
  seriesCounts: SeriesCountsSchema,
  coverageDays: z.array(
    z.object({
      dayUtc: z.string(),
      returnedCoverage: z.string(),
      swapCoverage: z.string(),
      lagSeconds: z.number().int(),
    }),
  ),
  anomaly: z.object({
    fraction: z.string().nullable(),
    tradesValidated: z.number().int(),
    notionalMismatchPct: z.string(),
    supported: z.boolean(),
    reasons: z.array(z.string()),
  }),
  tokenRisk: z.object({ address: z.string(), holderContext: z.string() }).nullable(),
  horizonDays: z.number().int().min(1),
  horizonDisclosure: z.string().nullable(),
  evaluationHash: z.string(),
  verdictHash: z.string(),
});
export type VerdictReceipt = z.infer<typeof VerdictReceiptSchema>;

export const InspectReceiptSchema = z.object({
  snapshotId: z.string(),
  action: Action,
  slot: z.number().int(),
  logs: z.array(z.string()),
  unitsConsumed: z.number().int(),
  feeLamports: z.string(),
  tokenDeltas: z.array(z.object({ mint: z.string(), deltaRaw: z.string() })),
  inspectReceiptHash: z.string(),
});
export type InspectReceipt = z.infer<typeof InspectReceiptSchema>;

export const RequestExitReceiptSchema = z.object({
  snapshotId: z.string(),
  requestExitReceiptHash: z.string(),
  createdAtUtc: z.string(),
});
export type RequestExitReceipt = z.infer<typeof RequestExitReceiptSchema>;

/** Every verdict response is exactly one of the three classes (SPEC-BE §8). */
export const VerdictResponseSchema = z.discriminatedUnion("class", [
  z.object({ class: z.literal("receipt"), receipt: VerdictReceiptSchema }),
  z.object({ class: z.literal("rejection"), reason: ImportRejectionReason }),
  z.object({ class: z.literal("typed_failure"), failure: TypedFailureSchema }),
]);
export type VerdictResponse = z.infer<typeof VerdictResponseSchema>;

/* ────────────────────────────── Parsers ────────────────────────────── */

export function parseVerdictReceipt(data: unknown): VerdictReceipt {
  return VerdictReceiptSchema.parse(data);
}

export function parseTypedFailure(data: unknown): TypedFailure {
  return TypedFailureSchema.parse(data);
}

export function parseInspectReceipt(data: unknown): InspectReceipt {
  return InspectReceiptSchema.parse(data);
}

export function parseInspectRejected(data: unknown): InspectRejected {
  return InspectRejectedSchema.parse(data);
}

export function parseVerdictResponse(data: unknown): VerdictResponse {
  return VerdictResponseSchema.parse(data);
}
