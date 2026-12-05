import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  buildPairedCells,
  corePriceSet,
  stressPriceSet,
  type PairedCellsInput,
} from "@/econ/scenarios";
import { decideVerdict } from "@/econ/verdict";
import { netValue, type CellContext } from "@/econ/netvalues";
import { positionAmounts } from "@/econ/position";
import type { RangeQuoter } from "@/econ/rebalance";
import { canonicalJson, type JsonValue } from "@/lib/canonical";
import { addDec, cmpDec, mulDec, subDec, type Dec } from "@/econ/units";
import type { ArmEconomics, ScenarioCell } from "@/schema/receipt";
import type { RewardValuation } from "@/econ/rewards";

/**
 * §10.1 property invariants (SPEC-BE §6.13/§6.14/§6.7/§4/§6.2): conservation
 * under random inventories, verdict dominance under randomized cell grids,
 * scenario pairing discipline, hash stability under key reordering, and
 * single-token boundary behavior — all fast-check, all offline.
 */

/* ─────────────── Property 1: conservation under random inventories ─────────────── */

const P0: Dec = "100";
const LOWER: Dec = "25";
const UPPER: Dec = "400";

const SERIES_COUNTS = { inside: 700, outside: 100, straddling: 40, missing: 20 };

function zeroCosts(): ArmEconomics["costsByLevel"] {
  const level = { total: "0", allowanceRange: null, downtime: "0" };
  return { low: { ...level }, base: { ...level }, high: { ...level } };
}

function makeArm(action: ArmEconomics["action"], overrides: Partial<ArmEconomics> = {}): ArmEconomics {
  return {
    action,
    bounds: { lower: LOWER, upper: UPPER },
    liquidity: "1000",
    activeShareAfter: "0.02",
    tir: { min: "0.5", mid: "0.75", max: "1" },
    costsByLevel: zeroCosts(),
    reasons: [],
    warnings: [],
    ...overrides,
  };
}

const CTX_AT_P0: CellContext = {
  price: P0,
  volumeQ: "0.50",
  tirLevel: "mid",
  coverage: "1",
  costLevel: "base",
  anomalyLevel: "observed",
};

/**
 * Residual-free proportional quoter: deploys an exact fraction `f` of the
 * close-quote inventory into the arm's own bounds and carries the rest as
 * principal-only residual. Fixture bounds (25/400) and P0 = 100 are
 * perfect squares, so every intermediate is exact in the 18-digit Dec path
 * and conservation holds bit-for-bit — any bookkeeping leak shows up as a
 * nonzero Δ_rebalance.
 */
function residualFreeQuoter(f: Dec, L: bigint): RangeQuoter {
  const whole = (d: Dec): bigint => BigInt(d.split(".")[0]);
  return (_lowerTick, _upperTick, inventoryARaw, inventoryBRaw) => {
    const inventoryA = inventoryARaw.toString();
    const inventoryB = inventoryBRaw.toString();
    const keep = subDec("1", f);
    return {
      liquidity: whole(mulDec(L.toString(), f)),
      deployedARaw: whole(mulDec(inventoryA, f)),
      deployedBRaw: whole(mulDec(inventoryB, f)),
      residualARaw: whole(mulDec(inventoryA, keep)),
      residualBRaw: whole(mulDec(inventoryB, keep)),
      rentLamports: BigInt(0),
    };
  };
}

describe("property: rebalance conservation under random inventories (§6.13, §10.1)", () => {
  it("Δ_rebalance == 0 at P0 for residual-free deployment at exact fractions", () => {
    // On the fixture ray, inventory (a, b) = (k, 100k) is exactly the
    // position L = 20k on [25, 400] at P0 = 100 (x = L/20, y = 5L).
    // k = 4m keeps every tested fraction f ∈ {1/4, 1/2, 3/4, 1} integral.
    const inventories = fc.bigInt({ min: BigInt(1), max: BigInt(1_000_000_000) }).map((m) => BigInt(4) * m);
    const fractions = fc.constantFrom<Dec>("0.25", "0.5", "0.75", "1");
    const feeShifts = fc.bigInt({ min: BigInt(0), max: BigInt(1_000_000) });

    fc.assert(
      fc.property(inventories, fractions, feeShifts, (k, f, feeB) => {
        const L = BigInt(20) * k;
        const inventoryARaw = k;
        const inventoryBRaw = BigInt(100) * k;

        const quote = residualFreeQuoter(f, L)(0, 0, inventoryARaw, inventoryBRaw);

        const wait = makeArm("WAIT", { liquidity: L.toString() });
        const rebalance = makeArm("REBALANCE", {
          liquidity: mulDec(L.toString(), f),
          residual: {
            a: quote.residualARaw.toString(),
            b: quote.residualBRaw.toString(),
          },
        });

        const carry = {
          // A random fee amount enters both arms once and identically (§6.13),
          // so it can never move the delta.
          feesOwedAtPrice: feeB.toString(),
          topUpValue: "0",
        };

        const nvWait = netValue("WAIT", CTX_AT_P0, wait, carry);
        const nvRebalance = netValue("REBALANCE", CTX_AT_P0, rebalance, carry);
        expect(subDec(nvRebalance, nvWait)).toBe("0");
        // The wait arm at P0 carries the whole position plus F_owed exactly once (§6.13): V_LP(P0; L) + feeB = 10L + feeB.
        expect(nvWait).toBe(addDec(mulDec(L.toString(), "10"), feeB.toString()));
      }),
    );
  });
});
/* ─────────────── Property 2: verdict dominance under randomized grids ─────────────── */

const DELTA_CHOICES: readonly Dec[] = ["-5", "-1", "0", "1", "5"];
const deltaGen = fc.constantFrom<Dec>(...DELTA_CHOICES);

function makeCell(core: boolean, reb: Dec, red: Dec, exit: Dec, seq: number): ScenarioCell {
  const wait = "1000";
  return {
    price: String(80 + seq * 7),
    horizonDays: 7,
    volumeQ: "0.50",
    tirLevel: "mid",
    coverage: "1",
    costLevel: "base",
    anomalyLevel: "observed",
    endpointEligible: { WAIT: true, REBALANCE: true, REDUCE: true, EXIT: true },
    feeIncome: { WAIT: "0", REBALANCE: "0", REDUCE: "0", EXIT: "0" },
    rewardIncome: { WAIT: "0", REBALANCE: "0", REDUCE: "0", EXIT: "0" },
    netValue: {
      WAIT: wait,
      REBALANCE: addDec(wait, reb),
      REDUCE: addDec(wait, red),
      EXIT: addDec(wait, exit),
    },
    delta: { REBALANCE: reb, REDUCE: red, EXIT: exit },
    core,
    seriesCounts: { ...SERIES_COUNTS },
  };
}

function buildGrid(core: { reb: Dec; red: Dec; exit: Dec }[], stress: { reb: Dec; red: Dec; exit: Dec }[]) {
  return [
    ...core.map((d, i) => makeCell(true, d.reb, d.red, d.exit, i)),
    ...stress.map((d, i) => makeCell(false, d.reb, d.red, d.exit, 100 + i)),
  ];
}

const cellSigns = fc.record({ reb: deltaGen, red: deltaGen, exit: deltaGen });
const gridGen = fc.tuple(
  fc.array(cellSigns, { minLength: 1, maxLength: 5 }),
  fc.array(cellSigns, { minLength: 0, maxLength: 5 }),
);

function decide(grid: ScenarioCell[]) {
  return decideVerdict({
    cells: grid,
    perArmReasons: {},
    policy: { warnings: [], rebalanceBlocked: false },
    policyExitAllowed: false,
  });
}

describe("property: verdict dominance under randomized cell grids (§6.14)", () => {
  it("labels agree with the §10.1 dominance row for every random grid", () => {
    fc.assert(
      fc.property(gridGen, ([core, stress]) => {
        const grid = buildGrid(core, stress);
        const verdict = decide(grid);
        const rebCore = core.map((d) => d.reb);
        const allCorePositive = rebCore.every((d) => cmpDec(d, "0") > 0);
        const allCoreNonpositive = rebCore.every((d) => cmpDec(d, "0") <= 0);
        const negativeStress = stress.some((d) => cmpDec(d.reb, "0") < 0);
        if (allCorePositive) {
          expect(verdict.outcome).toBe("REBALANCE");
          expect(verdict.confidence).toBe(negativeStress ? "conditional" : "robust");
        } else if (allCoreNonpositive) {
          expect(verdict.outcome).toBe("WAIT");
        } else {
          expect(verdict.outcome).toBe("UNCERTAIN");
          expect(verdict.confidence).toBe("not supportable");
        }
      }),
    );
  });

  it("a uniform improvement never demotes a recommendation (label monotonicity, up)", () => {
    fc.assert(
      fc.property(gridGen, fc.constantFrom<Dec>("1", "5", "10"), ([core, stress], eps) => {
        const base = decide(buildGrid(core, stress));
        const lifted = buildGrid(
          core.map((d) => ({ ...d, reb: addDec(d.reb, eps) })),
          stress.map((d) => ({ ...d, reb: addDec(d.reb, eps) })),
        );
        const liftedVerdict = decide(lifted);
        if (base.outcome === "REBALANCE") {
          // Raising every Δ_rebalance preserves core dominance and can only
          // remove negative stress cells: never a demotion, never
          // robust → conditional.
          expect(liftedVerdict.outcome).toBe("REBALANCE");
          if (base.confidence === "robust") {
            expect(liftedVerdict.confidence).toBe("robust");
          }
        }
      }),
    );
  });

  it("a uniform deterioration never creates a recommendation (label monotonicity, down)", () => {
    fc.assert(
      fc.property(gridGen, fc.constantFrom<Dec>("1", "5", "10"), ([core, stress], eps) => {
        const base = decide(buildGrid(core, stress));
        const lowered = buildGrid(
          core.map((d) => ({ ...d, reb: subDec(d.reb, eps) })),
          stress.map((d) => ({ ...d, reb: subDec(d.reb, eps) })),
        );
        const loweredVerdict = decide(lowered);
        if (base.outcome !== "REBALANCE") {
          // Lowering every Δ_rebalance keeps all-core-nonpositive all
          // nonpositive and mixed core mixed-or-worse: no recommendation
          // can appear.
          expect(loweredVerdict.outcome === "WAIT" || loweredVerdict.outcome === "UNCERTAIN").toBe(
            true,
          );
        }
      }),
    );
  });

  it("rejects a grid with no core cells", () => {
    const grid = buildGrid([], [{ reb: "1", red: "0", exit: "0" }]);
    expect(() => decide(grid)).toThrow(RangeError);
  });
});

/* ─────────────── Property 3: pairing discipline (§6.7) ─────────────── */

const REWARD: RewardValuation = {
  mint: "MINT111111111111111111111111111111111111111",
  emissionsPerSecond: "1",
  vaultBalance: "604800",
  vReward: "0.5",
  state: "modeled",
};

function buildPairedInput(
  p0: Dec,
  horizonDays: number,
  withVolumes: boolean,
  withAnomaly: boolean,
): PairedCellsInput {
  const pLower = mulDec(p0, "0.5");
  const pUpper = mulDec(p0, "2");
  const core = corePriceSet(p0, pLower, pUpper, mulDec(p0, "0.7"), mulDec(p0, "1.3"));
  const stress = stressPriceSet(core, [mulDec(pLower, "0.9"), mulDec(pUpper, "1.1")], [pLower, pUpper]);
  return {
    arms: {
      WAIT: makeArm("WAIT", { bounds: { lower: pLower, upper: pUpper } }),
      REBALANCE: makeArm("REBALANCE", {
        bounds: { lower: mulDec(pLower, "1.2"), upper: mulDec(pUpper, "0.8") },
        residual: { a: "0.5", b: "5" },
      }),
      REDUCE: makeArm("REDUCE", { withdrawn: { a: "1", b: "10" } }),
      EXIT: makeArm("EXIT", { liquidity: "0", activeShareAfter: "0", withdrawn: { a: "2", b: "20" } }),
    },
    corePrices: core,
    stressPrices: stress,
    feesOwed: { a: "1", b: "10" },
    topUp: null,
    horizonDays,
    seriesCounts: { ...SERIES_COUNTS },
    income: {
      volumeQuantiles: withVolumes ? { q25: "1000", q50: "2000", q75: "3000" } : null,
      lpFeeFraction: "0.000261",
      rewards: [REWARD],
      anomalyFraction: withAnomaly ? "0.03" : null,
    },
  };
}

describe("property: paired-cell tuple discipline (§6.7, §10.1 scenario pairing)", () => {
  // The stress cross-product is ~3k cells per input; fewer runs keep the
  // property inside CI budget while still covering prices, horizons and
  // both anomaly-level shapes.
  const PAIRING_RUNS = 15;

  it("every cell compares all four actions at one shared tuple, never duplicated", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 40 }).map((n) => String(n * n)),
        fc.constantFrom(3, 7),
        fc.boolean(),
        fc.boolean(),
        (p0, horizonDays, withVolumes, withAnomaly) => {
          const cells = buildPairedCells(
            buildPairedInput(p0, horizonDays, withVolumes, withAnomaly),
          );
          const seen = new Set<string>();
          for (const cell of cells) {
            // One cell = one pairing tuple for every action: the record
            // fields are keyed by action and always complete.
            for (const action of ["WAIT", "REBALANCE", "REDUCE", "EXIT"] as const) {
              expect(cell.endpointEligible).toHaveProperty(action);
              expect(cell.feeIncome).toHaveProperty(action);
              expect(cell.rewardIncome).toHaveProperty(action);
              expect(cell.netValue).toHaveProperty(action);
            }
            expect(cell.delta).toHaveProperty("REBALANCE");
            expect(cell.delta).toHaveProperty("REDUCE");
            expect(cell.delta).toHaveProperty("EXIT");
            // TIR levels are a single shared level per cell — never mixed.
            expect(["min", "mid", "max"]).toContain(cell.tirLevel);
            const key = [
              cell.price,
              cell.volumeQ,
              cell.tirLevel,
              cell.coverage,
              cell.costLevel,
              cell.anomalyLevel,
            ].join("|");
            expect(seen.has(key)).toBe(false);
            seen.add(key);
          }
          // Core cells carry exactly the pinned core tuple.
          const coreCells = cells.filter((c) => c.core);
          expect(coreCells.length).toBeGreaterThan(0);
          for (const cell of coreCells) {
            expect(cell.volumeQ).toBe("0.50");
            expect(cell.tirLevel).toBe("mid");
            expect(cell.coverage).toBe("1");
            expect(cell.costLevel).toBe("base");
            expect(cell.anomalyLevel).toBe("observed");
          }
        },
      ),
      { numRuns: PAIRING_RUNS },
    );
  }, 30000);
});

/* ─────────────── Property 4: hash stability under key reordering (§4) ─────────────── */

/** Integer-only JSON values: hashed structures never carry floats (§4). */
const jsonLeaf = fc.oneof(
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.string({ minLength: 0, maxLength: 12 }),
  fc.boolean(),
  fc.constant(null),
);

const jsonValueGen: fc.Arbitrary<JsonValue> = fc.letrec((tie) => ({
  value: fc.oneof(
    jsonLeaf,
    fc.array(tie("value") as fc.Arbitrary<JsonValue>, { maxLength: 4 }),
    fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), tie("value") as fc.Arbitrary<JsonValue>, {
      maxKeys: 5,
    }),
  ),
})).value;

/** Deep rebuild with every object's keys inserted in reversed order. */
function reverseKeyOrder(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(reverseKeyOrder);
  }
  if (value !== null && typeof value === "object") {
    const reversed: { [key: string]: JsonValue | undefined } = {};
    for (const key of Object.keys(value).reverse()) {
      const entry = value[key];
      reversed[key] = entry === undefined ? null : reverseKeyOrder(entry);
    }
    return reversed;
  }
  return value;
}

describe("property: canonical hash stability under key reordering (§4)", () => {
  it("canonicalJson is invariant under insertion order at every object level", () => {
    fc.assert(
      fc.property(jsonValueGen, (value) => {
        expect(canonicalJson(reverseKeyOrder(value))).toBe(canonicalJson(value));
      }),
    );
  });
});

/* ─────────────── Property 5: single-token boundary behavior (§6.2) ─────────────── */

describe("property: single-token boundaries (§10.1)", () => {
  // Realistic Q64.64 proportions: bounds a quarter of the price apart in
  // sqrt space and liquidity large enough that both raw granules round to
  // nonzero inside the range — the boundary claims themselves are exact
  // (the clamped numerator is exactly zero), not magnitude artifacts.
  const amountsGen = fc.tuple(
    fc.bigInt({ min: BigInt(1) << BigInt(40), max: BigInt(1) << BigInt(47) }), // L
    fc.bigInt({ min: BigInt(1) << BigInt(25), max: BigInt(1) << BigInt(35) }), // m
  );

  it("at/below the lower bound y == 0 and at/above the upper bound x == 0", () => {
    fc.assert(
      fc.property(
        amountsGen,
        fc.integer({ min: 0, max: 9 }),
        fc.integer({ min: 0, max: 9 }),
        fc.constantFrom("below", "at-lower", "at-upper", "above"),
        ([liquidity, m], decimalsA, decimalsB, side) => {
          const sLower = BigInt(8) * m;
          const sUpper = BigInt(10) * m;
          let s: bigint;
          if (side === "below") {
            s = sLower - BigInt(1); // sLower ≥ 2^28, so s ≥ 1 and strictly below
          } else if (side === "at-lower") {
            s = sLower;
          } else if (side === "at-upper") {
            s = sUpper;
          } else {
            s = sUpper + BigInt(1);
          }
          const amounts = positionAmounts(liquidity, s, sLower, sUpper, decimalsA, decimalsB);
          if (side === "below" || side === "at-lower") {
            expect(amounts.amountBRaw).toBe(BigInt(0));
            expect(amounts.amountARaw).toBeGreaterThan(BigInt(0));
          } else {
            expect(amounts.amountARaw).toBe(BigInt(0));
            expect(amounts.amountBRaw).toBeGreaterThan(BigInt(0));
          }
        },
      ),
    );
  });

  it("inside the range both token amounts are positive", () => {
    fc.assert(
      fc.property(
        amountsGen,
        fc.integer({ min: 0, max: 9 }),
        fc.integer({ min: 0, max: 9 }),
        ([liquidity, m], decimalsA, decimalsB) => {
          const sLower = BigInt(8) * m;
          const sUpper = BigInt(10) * m;
          const s = BigInt(9) * m; // the exact midpoint
          const amounts = positionAmounts(liquidity, s, sLower, sUpper, decimalsA, decimalsB);
          expect(amounts.amountARaw).toBeGreaterThan(BigInt(0));
          expect(amounts.amountBRaw).toBeGreaterThan(BigInt(0));
        },
      ),
    );
  });
});
