# LPVerdict — UI/UX Specification (SPEC-UIUX)

Scope: information architecture, user flows, screen inventory, uncertainty and per-arm-infeasibility presentation, inspection labeling, attribution placement, accessibility, and the ≤3-minute demo storyboard. Behavioral contracts live in [`SPEC-FE.md`](SPEC-FE.md); the verdict semantics being presented live in [`SPEC-BE.md`](SPEC-BE.md).

## 1. Design principles

1. **Verdict first.** The first screen must communicate "position NFT in → audited action verdict + receipt hash out" before any chart appears. The judge's first thirty seconds decide whether LPVerdict is filed under "another LP dashboard"; the landing view kills that pattern-match explicitly: headline states the product, one line states it is not a planner and not a screener, and the input affordance is the hero.
2. **Rigor is visible.** Sources, slots, timestamps, tolerance thresholds and measured coverage render beside the numbers they justify. Failure states are presented as the product working (typed, actionable screens), not as breakage.
3. **Nothing is color-only.** Every state carries text + icon; charts carry text alternatives.
4. **Inspection never looks like execution.** The one simulation is framed, labeled and disclaimed as a read-only annotation on every surface it touches.
5. **Uncertainty is legible.** `UNCERTAIN` and per-arm infeasibility are first-class content, not small print.

## 2. Information architecture

```
Landing (/)
├── Run (/run/{snapshotId})        ← the pipeline: input → preflight → snapshot → gates → economics → verdict → inspect
│   ├── Current economics
│   ├── Scenario economics (evidence drawer per cell)
│   ├── Action comparison (verdict + confidence + per-arm states)
│   └── Inspection receipt
├── Replay (/replay/{snapshotId})  ← stored receipt, hash-stability banner
└── Evidence (/evidence/{snapshotId}) ← source manifest, endpoint ledger, attribution metadata
```

Single-column mobile layout is the default composition — judges open demo links on phones. Desktop adds a persistent evidence sidebar; nothing moves hover-only.

## 3. LP user flows

**Flow A — judge/demo path (preregistered):** landing → one tap loads the deterministic demo candidate → pipeline screens with visible gates and measured values → economics → verdict (whatever it is) → one inspection → receipt with hashes. No configuration, no wallet connect required.

**Flow B — own-position path:** landing → paste position NFT mint (or read-only wallet derive) → identical pipeline. Typed import rejections render as their own screens with "what a valid input looks like".

**Flow C — replay:** from a receipt or a shared link → `/replay/{snapshotId}` → stored receipt + unchanged hashes banner. Demonstrates reproducibility without any provider access.

**Flow D — request EXIT (non-demo builds only):** verdict → explicit, separate request-EXIT action with its own confirmation step and `requestExitReceiptHash`. It changes nothing about the existing verdict, and it is **absent from the demo build** (SPEC-FE §9).

## 4. Screen inventory

| # | Screen | Purpose | Required content |
|---|---|---|---|
| 1 | Landing | Input + positioning | One-line product statement; "not a planner, not a screener"; mint input; "load the deterministic demo candidate"; typed-rejection legend link; footer disclaimer; CoinGecko attribution where any market data is previewed |
| 2 | Import rejection | Class (i) states | One screen per typed reason (non-Orca, adaptive-fee, Splash/full-range, vault-owned, PositionBundle, non-transferable, unsupported extension, owner mismatch, non-Orca protocol); what a valid input looks like; back to input |
| 3 | Pipeline progress | Preflight → snapshot → gates | Stage list with measured values as they arrive (slots, fetch ages, OHLCV lag, coverage); bounded-deadline progress; internal retry loops shown as loop progress, never as errors |
| 4 | Terminal failure | Class (ii) states | One screen per typed failure (`SNAPSHOT_UNSTABLE`, `STALE_SOURCE`, `DATA_COVERAGE_INSUFFICIENT`, `INSUFFICIENT_HISTORY`, `ANOMALY_UNSUPPORTED`, `DISCOVERY_UNSUPPORTED`, `REWARD_VALUATION_UNSUPPORTED`, `POOL_PRICE_MISMATCH`, `CURSOR_FAILURE`): gate, measured value vs threshold, next step |
| 5 | Current economics | Observed state | Token A/B amounts and %, pool price and range bounds, in-range/out-of-range state, protocol-confirmed fees owed, principal and total value in quote units, active-liquidity share, pool reserve, position-derived inventory, optional declared top-up, policy flags; every value unit-labeled and source-labeled; no projected fee mixed into observed fields |
| 6 | Scenario economics | Forward scenarios | Seven-day (or disclosed fallback) horizon; volume scenarios; per-cell income split into fees and rewards; price-in-range interval chart with inside/outside/straddling/missing rendering; anomaly sample provenance; "LVR not included" when suppressed; evidence drawer per cell (price, volume q, TIR level, coverage c, cost k, endpoint eligibility) |
| 7 | Action comparison | The verdict | Outcome label + confidence as text + icon; arms × paired core cells Δ table; per-arm **income split (fees line, rewards line)** with disclosed exclusion and typed reason when a reward is unmodeled; WAIT always present; HODL and passive-LP baselines; stress heat strip + text table; failing cells listed for conditional REBALANCE; per-arm reasons and warnings **inside** the arm's row/card; `evaluationHash`/`verdictHash` |
| 8 | Inspection receipt | The one simulation | Annotated action row; logs, units, fees, token deltas, slot; adjacent verbatim disclaimer; `inspectReceiptHash`; `INSPECT_EXIT` labeled "inspection only — not a recommendation" |
| 9 | Replay | Reproducibility | Stored receipt, "replay" banner, unchanged hashes, model version |
| 10 | Evidence | Provenance | Source manifest: endpoints called with timestamps/cursors, RPC context slots, attribution metadata, `excludedComponents`; no secrets |

## 5. Presenting uncertainty and per-arm infeasibility

**Plain-language legend** (rendered at first use, one click from every verdict):

| Term | Plain language |
|---|---|
| `UNCERTAIN` | "We can't prove the numbers — no recommendation." |
| `robust` | "Better than waiting in every core scenario, and fails under no stress cell." |
| `conditional` | "Right in normal cases, fails under stress — failing cells shown." |
| `not supportable` | "The evidence does not back any action." |
| `REBALANCE_INFEASIBLE_FUNDS` | "The fee payer lacks SOL for the move — the rebalance arm is removed, not faked." |
| `REBALANCE_INFEASIBLE_RESIDUAL` | "No same-width range fits this inventory without stranding too much value — best attempt shown." |
| `ACTIVE_SHARE_WARNING` / `ACTIVE_SHARE_UNSUPPORTED` | "This position is a large share of the pool's active liquidity, so fee-share projections are less reliable." |
| `SINGLE_TOKEN_RANGE_EXPOSURE` | "Nearly all value is in one token. Reducing liquidity does not change that; only exiting the range position does — and it leaves the tokens themselves." |
| Rewards line (per arm) | "Projected income splits into fees and rewards. Rewards excluded — <typed reason> — means income shown is fees only, because an active reward's onchain state is unknown or unsupported." |
| `REWARD_VALUATION_UNSUPPORTED` | "A pool reward token has no usable price right now — no income is invented for it, so no verdict is issued." |

Rules: uncertainty never narrows silently — a widened TIR interval or coverage-limited anomaly range renders as a range with its cause. `UNCERTAIN` occupies the verdict slot with equal prominence to any recommendation; it is never rendered as a warning below a recommendation. Per-arm states stay inside the verdict view; the top-level recommendation is always derived from the remaining arms and displayed.

## 6. Inspection presentation

- The inspect control appears once, on the verdict screen, labeled "Inspect (simulation only)". After firing it renders its result inline and is spent (SPEC-FE §9).
- The inspection receipt screen repeats, physically adjacent to the simulation output: **"Simulated only. Nothing was sent on-chain. Inspection does not prove execution, landing, or profitability."**
- When the deterministic rule targets EXIT (`INSPECT_EXIT`), the label reads **"inspection only — not a recommendation"** and the receipt restates that EXIT-as-verdict was not issued.
- Request-EXIT does not exist in the demo build; in non-demo builds it is a separate, visually distinct, confirmation-gated flow (Flow D) whose receipt states it changed no verdict hash.

## 7. Attribution and disclaimer placement

- CoinGecko attribution ("On-chain data provided by CoinGecko API", official brand assets) renders **beside every CoinGecko-derived dataset**: pool identity block, OHLCV/TIR chart, scenario cells and volume quantiles, anomaly diagnostics, token risk context — and inside the receipt's evidence view. Orca/RPC-derived position math is visually and verbally distinct and never attributed to CoinGecko.
- The financial disclaimer is persistent in the footer of every screen: analytical tool, not investment advice; no funds moved; inspection is not execution.
- Units and timestamps are UTC; USD conversions are labeled as display conversions, never silently treated as USDC.

## 8. Accessibility (WCAG 2.1 AA)

- Full keyboard path input → receipt: every control operable without a pointer; focus order follows the pipeline; no traps; visible focus indicators.
- Text alternatives for both charts: the price/TIR chart carries range bounds, inside/outside/straddling/missing minute counts and values; the stress heat strip carries a complete text table.
- No hover-only information anywhere; every disclosure is click/tap and keyboard reachable.
- No color-only verdict or warning state: text + icon everywhere; contrast ≥ 4.5:1; reduced-motion honored.
- Verdict vocabulary matches the §5 legend everywhere it appears; jargon links to its definition.

## 9. Demo storyboard (≤3:00, preregistered, inspect-only)

The SPEC's §15 storyboard is the literal UI script: these screens, this order, these beats. The demo evaluates WAIT but does not require WAIT as the final answer. Any optional devnet segment requires RECTOR approval and must be labeled as a test transaction, not evidence of mainnet execution.

| Time | On screen |
|---|---|
| 0:00–0:20 | First passing candidate in the deterministic ranked list: pool, ownership, source manifest, any recorded rejection reason. No replacement-for-a-better-outcome exists in the build. |
| 0:20–0:45 | Position/pool state; position-derived principal-only close-quote inventory with accrued fees carried separately once; fee-payer SOL preflight; optional declared top-up; mint/decimals mapping; fixed-fee check; measured OHLCV lag/coverage; CoinGecko attribution. No stranger's token balances. |
| 0:45–1:20 | Exact token amounts, fees owed, range bounds, out-of-range exposure, anomaly handling, volume scenarios, price-in-range interval, data limitations. No advanced LVR model required. |
| 1:20–1:55 | WAIT/rebalance/reduce/exit vs HODL and passive LP, each arm showing its income split — **the rewards line renders beside the fees line** (numbers-right lens: staying income that was never visible in a dashboard is on the table); best feasible rebalance candidate or the per-arm `REBALANCE_INFEASIBLE_FUNDS`/`REBALANCE_INFEASIBLE_RESIDUAL` reason; the recommendation derived from remaining arms; **whatever verdict appears — including WAIT or UNCERTAIN — nothing preselected.** |
| 1:55–2:25 | On the **same position**, exactly **ONE inspect simulation** (`sigVerify=false`): best eligible non-WAIT arm, otherwise `INSPECT_EXIT` labeled inspection only. Logs, units, fees, no transaction sent. No request-EXIT, no second action/position. |
| 2:25–2:50 | Replay of the stored snapshot: unchanged `verdictHash`; change one volume or cost assumption: new hash. Point at one known-answer test and one independent SDK check; inspection receipt hash shown separate. |
| 2:50–3:00 | Restate: reproducible economics, visible risk, inspect-only simulation, no profit claim, no funds moved. |

**Judge's first thirty seconds (screen requirement, not just video):** the landing and early pipeline screens must establish "position NFT in → audited action verdict + receipt hash out" before any chart appears — the product statement, the not-a-planner/not-a-screener line, and the hash-visible receipt framing lead the composition.
