# LPVerdict — Frontend Specification (SPEC-FE)

Scope: the Next.js 15 (App Router) web client for the mandatory judge path — paste/derive a position NFT mint, watch the deterministic pipeline run, read the verdict, inspect once. This spec is normative for client behavior; the API contract and response taxonomy it consumes are defined in [`SPEC-BE.md`](SPEC-BE.md) §8.

## 1. Architecture

- **Next.js 15 App Router, TypeScript strict.** Route handlers on the Node runtime proxy the API surface (`/api/verdict`, `/api/inspect`, `/api/verdict/{snapshotId}`, `/api/evidence/{snapshotId}`); secrets never reach the client bundle.
- **The client is render-only.** It fetches receipts and renders them. It never computes verdicts, scenario math, or hashes; every number on screen is a receipt field. Any computation discovered in client code is a defect.
- **`zod` schemas are the single source of truth** for receipt JSON shared BE↔FE. Responses are parsed at the boundary; an unparseable receipt is a typed render state (`RECEIPT_INVALID`), never a partially rendered page.
- **Hashes are opaque strings.** The client displays, truncates and links them; it never assembles or verifies them arithmetically.
- **UI stack:** Tailwind + shadcn/ui; TradingView Lightweight Charts for the price/TIR chart; all charts have text alternatives (§7).
- **State:** server state via typed fetches with `snapshotId` as the correlation key; no global store. The pipeline state machine (§3) is a reducer, not a cache — a new run resets it.

## 2. Data-fetch contracts

| Call | When | Client obligations |
|---|---|---|
| `POST /api/verdict { positionMint }` | Run start | Renders per §3 state machine. `200 + VerdictReceipt` (including `UNCERTAIN`) advances to the verdict screen; `200 + TypedFailure` renders the matching failure screen (§5); 4xx/5xx transport errors render the transport-error panel with retry. |
| `POST /api/inspect { snapshotId, action }` | Verdict screen, once | Fires exactly once per run (§9). Returns `InspectReceipt`, rendered beside the action row it annotated (§6.3). A server-side second-inspect rejection renders as a typed inline state, never a toast-only error. |
| `GET /api/verdict/{snapshotId}` | Replay view | Renders the stored receipt with a "replay" banner and the stored hashes displayed verbatim. |
| `GET /api/evidence/{snapshotId}` | Evidence drawer | Renders the source manifest: slots, timestamps, cursors, endpoint ledger, attribution metadata. |

Retry policy is transport-only: the client retries 429/5xx/network per the server's `Retry-After`, never re-posts a verdict run to "fix" a typed failure. A typed failure is a result, not an error to recover from.

## 3. State machine

```
input → preflight → snapshot → gates → economics → verdict → inspect
```

- **`input`**: position NFT mint entry (paste or wallet-derived read-only) with the deterministic demo candidate one click away. Typed rejection reasons from class (i) render here as first-class screens (§5.1).
- **`preflight` / `snapshot`**: pipeline progress with source-manifest breadcrumbs (slots, fetch times) visible as they arrive — transparency is the product, not chrome.
- **`gates`**: Day-1 gate and freshness gates visible as checks with measured values. A gate failure routes to its terminal-failure screen (§5.2) — never into a fake verdict.
- **`economics`**: current economics, then scenario economics, rendered progressively from the receipt.
- **`verdict`**: outcome label + confidence, comparison table, baselines, per-arm reasons and warnings (§6).
- **`inspect`**: the single inspection receipt, physically adjacent to the action row it annotated, with the simulation disclaimer repeated (§6.3).

Every transition is driven by receipt/taxonomy state, never by timers. Loading states exist per stage (§4); there is no spinner-only dead end.

## 4. Loading and empty states

- **Loading:** per-stage skeletons with the stage name and the last completed step ("gates: OHLCV lag measured — 41s p95"). Long-running stages show elapsed time against the documented bounded deadlines (90s snapshot loop) so waiting reads as bounded, not hung.
- **Empty:** the pre-run screen shows the demo candidate path and the typed-rejection legend; no fabricated data, no zeroed chart placeholders. If CoinGecko attribution or a data source is absent from a dataset, the dataset does not render.
- **No hover-only information:** every disclosure is click/tap-reachable and keyboard-reachable (§7).

## 5. Failure states are first-class screens

The failure states are a feature: they render as distinct, actionable panels — never as error toasts, never as blank screens, never folded into a plausible verdict.

### 5.1 Import rejections (taxonomy class i)

Each typed rejection reason renders its own screen with: what was rejected, why (protocol rule violated), what a valid input looks like, and a link back to input. Named reasons: non-Orca position, adaptive-fee pool, Splash/full-range pool, vault-owned NFT position, PositionBundle, non-transferable position, unsupported token extension, owner mismatch, non-Orca protocol (DLMM/Raydium/Meteora/other).

### 5.2 Terminal gate failures (taxonomy class ii)

Each renders a distinct screen stating the gate, the measured value, the threshold, and what happens next (re-run, re-target, wait for fresher data). `UNCERTAIN` is **not** in this class — it is a verdict outcome and renders on the verdict screen (§6.1) with its plain-language meaning: *"We can't prove the numbers — no recommendation."*

Named screens: `SNAPSHOT_UNSTABLE` (attempts used, drift observed), `STALE_SOURCE` (which source, age vs 90s bound), `DATA_COVERAGE_INSUFFICIENT` (measured OHLCV lag vs cap), `INSUFFICIENT_HISTORY` (returned coverage vs 90%), `ANOMALY_UNSUPPORTED` (sample shortfall), `DISCOVERY_UNSUPPORTED` (discovery mechanism unverifiable; no eligible candidate — the honest empty state of the demo path), `REWARD_VALUATION_UNSUPPORTED` (which reward token, no price available at `usdAsOf`; no verdict is produced — never a fee-only recommendation), `POOL_PRICE_MISMATCH` (gap vs tolerance τ), `CURSOR_FAILURE` (pagination integrity). `STALE_RPC_RETRY` and `SNAPSHOT_CHANGED` never render: they are internal loop states; the UI shows live loop progress instead.

### 5.3 Per-arm states never escalate

`REBALANCE_INFEASIBLE_FUNDS`, `REBALANCE_INFEASIBLE_RESIDUAL`, `ACTIVE_SHARE_WARNING`, `ACTIVE_SHARE_UNSUPPORTED`, `SINGLE_TOKEN_RANGE_EXPOSURE` render **inside the verdict view** as receipt fields on the arm's row/card (§6.2). They are never app-level error screens, and their presence never hides the verdict: the recommendation is derived from the remaining arms and displayed.

## 6. Verdict and evidence rendering

### 6.1 Outcome and confidence

- Outcome labels: `WAIT`, `REBALANCE robust`, `REBALANCE conditional`, `REDUCE`, `EXIT`, `UNCERTAIN`. `INSPECT_EXIT` is an inspect-target label, **not** a verdict outcome, and never renders in the outcome slot.
- Outcome + confidence word (`robust` / `conditional` / `not supportable`) render as **text + icon**, never color-only (F-17). `UNCERTAIN` carries its legend text inline: "We can't prove the numbers — no recommendation." `conditional` carries: "Right in normal cases, fails under stress — failing cells shown."
- The verdict block shows `verdictHash` and `evaluationHash` prominently; a replayed receipt shows a "replay" banner with unchanged hashes.

### 6.2 Comparison table

- Arms (WAIT, REBALANCE, REDUCE, EXIT) × paired core cells showing `Δ` values (each arm vs WAIT at the same paired cell). WAIT is always present as a row — it is evaluated every run.
- Per-arm infeasibility reasons and warnings render inside the arm's row/card as receipt fields, with the preflight reason attached for `REBALANCE_INFEASIBLE_FUNDS` and the best attempted residual/cost reason for `REBALANCE_INFEASIBLE_RESIDUAL`.
- Stress cells render as a compact signed heat strip (divergence-coded, with non-color text/shape redundancy) with a full text table behind it; failing cells for a conditional REBALANCE are listed by name.
- HODL and passive-LP baselines render beside the arms; the passive baseline is labeled "before fees, rewards and costs".
- **Income breakdown per arm:** each arm's projected horizon income renders as separate **fees** and **rewards** lines (receipt fields) with their sum shown; the net values and Δ cells are unchanged in semantics. When a reward is excluded because its state is unknown/unsupported, the rewards line renders "rewards excluded — <typed reason>" (DR-3/ADR-6); this is a disclosed exclusion, never a zero presented as a measured absence.
- A `REWARD_VALUATION_UNSUPPORTED` typed failure renders its §5.2 screen; it is never folded into a fee-only verdict presented as complete.

### 6.3 Evidence drawer and inspection

- Every scenario cell opens an evidence drawer showing price, volume `q`, TIR level, coverage `c`, cost level `k`, and endpoint eligibility — the pairing discipline (SPEC-BE §6.7) made visible per cell.
- Price chart overlays the position range band and the per-minute TIR interval-censored band, with **distinct rendering for inside / outside / straddling / missing minutes** — missing minutes are visible gaps, never interpolated. The chart has a full text alternative (§7).
- The inspection receipt renders physically adjacent to the annotated action row with logs, units consumed, fees, token deltas and the slot; adjacent text repeats verbatim: "Simulated only. Nothing was sent on-chain. Inspection does not prove execution, landing, or profitability." When the inspect target is `INSPECT_EXIT`, the label reads "inspection only — not a recommendation".

## 7. Accessibility (WCAG 2.1 AA)

- Full keyboard path input → receipt: mint entry, run start, every disclosure, the evidence drawers, and the inspect action are reachable and operable without a pointer; focus order follows the pipeline order; focus is never trapped or stolen by pipeline updates.
- Every chart (price/TIR chart, heat strip) has a complete text alternative: range band, per-minute TIR classification counts (inside/outside/straddling/missing), and scenario-cell values.
- No color-only state anywhere: outcomes carry icons + text; heat strip carries sign glyphs; warnings carry text badges.
- Units, timestamps (UTC, with slot where relevant), and formulas are one click from every number via the evidence drawer; formulas link to SPEC-BE §6 anchors.
- Contrast ≥ 4.5:1 for text; verdict states distinguishable without color; reduced-motion honored for progress indicators.

## 8. Test strategy

- **Contract tests:** every rendered state is driven by a recorded `VerdictReceipt` / `TypedFailure` / `InspectReceipt` fixture parsed by the shared zod schemas; a schema change that breaks a fixture fails CI. Fixture set covers: each import rejection reason, each terminal gate failure, UNCERTAIN receipt, robust/conditional REBALANCE, per-arm infeasibility, ACTIVE_SHARE_* and SINGLE_TOKEN_RANGE_EXPOSURE warnings, a fee/reward income-split receipt, an excluded-reward receipt (typed reason rendered on the rewards line), a `REWARD_VALUATION_UNSUPPORTED` typed failure, replay receipt, INSPECT_EXIT inspect receipt.
- **State machine tests:** the reducer transitions only on taxonomy state; second-inspect rejection renders typed inline state; a new run resets cleanly; no path renders a verdict from class (i)/(ii) states.
- **Render-only invariant:** a repo-level test greps the client bundle for hash assembly or scenario math symbols — the client imports no economics kernel code. Build fails on violation.
- **Accessibility tests:** automated axe checks on every screen in the fixture set plus a scripted full-keyboard walkthrough of input → receipt on the happy path and the `UNCERTAIN` path.
- **Demo hard-code tests (§9):** request-EXIT control absent from the demo build; inspect button disabled after one fire; attribution component present beside every CG-derived dataset region.

## 9. Demo build invariants

The demo build hard-codes four behaviors; they are tests, not conventions:

1. Request-EXIT is **absent** — not disabled, not hidden behind a menu: the control does not exist in the demo build.
2. The inspect button fires **exactly once per run**, targeting the server-selected action (best eligible non-WAIT arm by precedence; `INSPECT_EXIT` labeled "inspection only — not a recommendation" when none exists).
3. The CoinGecko attribution component renders beside **every** CoinGecko-derived dataset (pool identity, OHLCV chart, scenario cells, anomaly diagnostics, token risk context).
4. The financial disclaimer is persistent in the footer on every screen: analytical tool, not investment advice; no funds moved; inspection is not execution.
