# LPVerdict — UI/UX Specification (SPEC-UIUX)

Scope: information architecture, user flows, screen inventory, uncertainty and per-arm-infeasibility presentation, inspection labeling, attribution placement, accessibility, and the ≤3-minute demo storyboard. Behavioral contracts live in [`SPEC-FE.md`](SPEC-FE.md); the verdict semantics being presented live in [`SPEC-BE.md`](SPEC-BE.md).

## 1. Design principles

1. **Verdict first.** The first screen must communicate, in plain words, "position NFT in → audited action verdict, with a receipt you can open" before any chart appears. The judge's first thirty seconds decide whether LPVerdict is filed under "another LP dashboard"; the landing view kills that pattern-match explicitly: headline states the product, one line states it is not a planner and not a screener, and the input affordance is the hero. The receipt hashes themselves live one click down (see "Reader-first hierarchy" below).
2. **Rigor is visible.** Sources, slots, timestamps, tolerance thresholds and measured coverage render beside the numbers they justify — in the evidence layer where they are machine-coded, at layer 1 where they are human-readable facts a reader can interpret. Failure states are presented as the product working (typed, actionable screens), not as breakage.
3. **Nothing is color-only.** Every state carries text + icon; charts carry text alternatives.
4. **Inspection never looks like execution.** The one simulation is framed, labeled and disclaimed as a read-only annotation on every surface it touches.
5. **Uncertainty is legible.** `UNCERTAIN` and per-arm infeasibility are first-class content, not small print.

## 1a. Design language and signature moment

**Register: dark-first data density.** The app renders in a pure-black trading-terminal register — `--background: oklch(0 0 0)` under `.dark` (the default), inherited from the dub `bg-default`-is-black token schema — layered with the Tremor dashboard vocabulary (KPI cards, CategoryBar, Tracker, delta badges, tabular numerals). Terminal austerity for the chrome; Tremor-grade dashboard grammar for the data. Light mode is the same token spine with light values and must pass WCAG AA, but every design decision is made dark-first.

**Cross-track register differentiation.** Within the four-repo slate, LPVerdict's register is the **dark-default pure-black trading terminal**: minimal radii (4–6px), electric blue/emerald chart series, mono-forward tabular numerals, terminal austerity. The sibling repos deliberately diverge: ClaimFlow is a light-default editorial research journal (serif display, warm paper neutrals); StockSense is a light-default consumer finance assistant (emerald/teal, friendly radii); TraceWhy is a dark-default evidence document (black/white inversion with mono hash accents). The token **schema** is shared across the slate; the token **values** (brand hue, radius scale, type pairing, default theme) are per-repo and deliberately divergent — no two repos ship identical theme files.

**Typography — the tabular-nums law.** Inter for UI text; a monospace face (`font-mono`) for every numeric value, **always with `tabular-nums`** — digits never shift width as values update. Numbers right-align, labels left-align, everywhere (hero, tables, tooltips, receipts). Deltas are badges with direction semantics (`success` up / `error` down / `warning` mixed / `neutral` informational) formatted through one `formatValue`/`formatDelta` util pair — raw numbers in data, formatting only at render. All figures are `text-emphasis`; descriptions `text-subtle`; helper text `text-muted` (the three-tier text scale, never raw gray classes).

**Tokens.** The token spine is shadcn semantic OKLCH pairs (`background, card, popover, primary, secondary, muted, accent, destructive, border, input, ring, chart-1…chart-5`) declared in `:root`/`.dark` and exposed by `@theme inline` (SPEC-FE §1). Status grammar is typed, not improvised: verdict and gate statuses render as badges on 900-weight dark tints (dub status-badge recipe) — `success`/`warning`/`error`/`neutral` — with cal's discipline that `pass`/`caution`/`fail` are **enum-valued states of the receipt**, never ad-hoc color choices. The four arms hold fixed `chart-1…chart-4` series slots via one shared `ChartConfig`; chart series colors are per-instance scoped `--color-*` CSS vars, theme-switchable without JS. Hover is exactly one affordance — `hover:ring-4 hover:ring-border-subtle`; focus is `:focus-visible` with the emphasis border/ring.

**Motion.** One easing (`cubic-bezier(0.16, 1, 0.3, 1)`), transform/opacity only, 2px-offset slide-fades for popovers and tooltips, blur-in for the verdict reveal, static fallbacks under `prefers-reduced-motion` (full conventions: SPEC-FE §1).

**State matrix.** Every surface resolves to exactly one of six designed states; none is a spinner dead end or a color-only signal:

| State | Visual grammar | Surfaces |
|---|---|---|
| Loading | Stage skeleton reserving the exact final box (`bg-muted/50`), stage name + last completed step + elapsed vs bounded deadline | pipeline, charts, tables |
| Populated | The data-dense layout: hero, matrix, small multiples, Tracker | all data surfaces |
| Empty (honest) | Reserved frame kept, `muted-foreground` copy, axes kept and tooltip dropped for insufficient series; `DISCOVERY_UNSUPPORTED` is this state for the demo path | charts, economics |
| Typed failure (class ii) | Distinct actionable screen/`Alert`: gate, measured value vs threshold, next step; `warning`/`destructive` accent reserved for this class | §4 screen 4 |
| UNCERTAIN / per-arm infeasible | **Neutral** grammar: `UNCERTAIN` occupies the verdict slot at full prominence (outlined badge, legend text inline); per-arm reasons render as explicit named `Badge`s inside the arm's row with their plain-language legend — a designed state, never an absence, never error-red | verdict, comparison |
| Verdict expired | The stale-snapshot honesty pattern (cal's reserved-slot confirm-disable): a stale verdict disables follow-on actions and renders "verdict expired — re-verify" with a re-run control, instead of letting an old number be acted on | verdict, inspect |

**Designed typed-failure states.** `UNCERTAIN`, the `REBALANCE_INFEASIBLE_*` pair, and `REWARD_VALUATION_UNSUPPORTED` each own a visual grammar (§5 legend + the state matrix above): neutral ink, named badge, plain-language sentence, and the structural consequence shown (arm removed, rewards line marked excluded, verdict withheld). None is ever rendered as an error wall, a toast, or a plausible number. `INSPECT_EXIT` is labeled **"inspection only — not a recommendation"** on every surface it touches and is visually fenced from the verdict (separate card, distinct header).

**Signature moment — the verdict reveal.** The comparison view resolves into four arm cards side-by-side (small-multiple `AreaChart`s sharing one `ChartConfig`, chromatically locked per arm), and above them the verdict hero: a large `tabular-nums` net number with its delta badge, beneath which the **arithmetic provenance line traces in** — protocol-confirmed fees, modeled rewards, execution costs, then HODL and passive-LP baselines — each line citing its source, so the headline number is visibly *derived*, not asserted. The single inspect simulation then renders as a separate, labeled "inspection only" artifact beside the annotated action row: the reveal proves the arithmetic before it asks for trust.

**References and license.** Design language adopted from verified reference studies (2026-12-04): Tremor Raw + shadcn charts data-dense dashboard language (`.long-tail-review/design-reference-data.md`), dub dark-first terminal register and interaction patterns (`design-reference-dub.md`), cal.com typed status and honesty patterns (`design-reference-cal.md`). License discipline: **dub is AGPL-3.0-or-later — its patterns and token *values* are adopted; no source is copied.** Tremor Raw (Apache-2.0) and shadcn/ui (MIT) files are copied in with attribution headers retained; Cal.com MIT-era patterns are re-implemented, never vendored; no Cal.com branding, fonts, or copy.

## 1b. Brand assets (normative)

**Production domain.** https://lpverdict.rectorspace.com — Vercel Pro custom domain on LABS-1, DNS via Cloudflare on rectorspace.com, configured at deployment time. This URL is canonical everywhere: README submission checklist, submission form, demo video overlay, receipt share links (`/replay/{snapshotId}`, `/evidence/{snapshotId}`).

**Logo direction.** The mark must read as belonging to the terminal register (§1a), not as a generic DeFi badge:

- **Wordmark:** "LPVerdict" in a blocky/condensed geometric face consistent with the app's mono-forward type system — tight tracking, squared terminals, no script, no gradients.
- **Mark:** a verdict/position glyph abstracted into terminal geometry — either the CLMM range-bracket (two vertical bounds framing a filled in-range core) or a gavel-scale reduced to straight-line strokes. One glyph, geometrically constructed on a grid, legible at 16px.
- **Lockup:** horizontal mark + wordmark; the mark also stands alone as the monogram/favicon.

**Deliverables** (all under `public/brand/` in the implementation repo, committed before demo recording):

1. Primary SVG logo — mark, wordmark, and horizontal lockup as separate SVG files, currentColor-friendly where chrome-neutral.
2. Monogram favicon (the mark alone).
3. Favicon set: SVG favicon, `favicon.ico` (16/32px), `apple-touch-icon` 180×180 PNG, maskable PWA icons 192×192 and 512×512.
4. og-image 1200×630 — verdict-hero motif (§1a signature moment: headline `tabular-nums` number + provenance trace over pure black), dark composition, working as an unfurled link card on the production domain.
5. README badge variant — compact lockup sized for the README header.

**Usage rules (binding):**

- Dark-first, pure-black compositions; light variant must pass WCAG AA (≥4.5:1 text contrast) where text-bearing.
- Colors come only from the OKLCH token spine; the electric blue/emerald series hues (chart-1/chart-2 slots) may appear only as data accents — **the mark itself stays chrome-neutral** (monochrome ink on black/white), so it never competes with arm-color semantics.
- Legibility floor: the monogram must be recognizable at 16px; no fine detail below the favicon grid.
- No third-party brand assets in the logo set (CoinGecko/Orca attribution uses their official assets separately, §7).

**Build timing.** Assets are produced at the implementation phase and must exist before demo recording — the og-image and favicon set ship with the production deploy on https://lpverdict.rectorspace.com, and the README badge goes in with the final README. No assets are generated at the docs phase.

## 1c. Reader-first hierarchy

LPVerdict is read in two layers. **Layer 1 — the reading surface** is the default view: a non-expert answers, in ten seconds, what this product is, whether any verdict exists right now, and if not, why not. **Layer 2 — the evidence surface** is one interaction down (a disclosure, a link, or a lower section): the researcher's material.

Rules shared across the Long Tail lanes (binding here; normative source: `.long-tail-review/2026-12-09-two-layer-reader-design.md`):

1. **Summary first.** Every front door opens with a one-line summary derived from the typed states. For LPVerdict's landing this is the product statement plus the honest chip state (§4 screen 1) — no new data read feeds layer 1.
2. **A human sentence per item.** Each verdict hero, arm card, and failure screen leads with what happened in plain words, derived from the same enum state the code already renders — no new state, no new claim.
3. **The dividing line.** Machine-coded material moves to layer 2: enum code strings, hashes (`evaluationHash`, `verdictHash`, `inspectReceiptHash`), raw RPC fields, call budgets/counts. Human-readable evidence stays at layer 1: labeled charts and numbers a reader can interpret, the income split, per-arm plain reasons, the stress heat table, attribution, honesty banners.
4. **Codes live only in layer 2.** An enum code string (`REWARD_VALUATION_UNSUPPORTED`, `REBALANCE_INFEASIBLE_FUNDS`, …) renders only inside its disclosure or evidence view, verbatim with its §5 plain-language legend. Layer 1 carries the plain label with icon + color. Carve-out: the §5 verdict vocabulary itself — WAIT / REBALANCE / REDUCE / EXIT / `UNCERTAIN` — is the reader-facing label, not a code; the verdict slot keeps it verbatim at full prominence (rule 8, screen 7).
5. **Reader vocabulary.** Layer 1 speaks reader language; layer 2 keeps the exact internal names. E.g. layer 1 says "this verdict comes with a tamper-evident receipt"; layer 2 shows `verdictHash`. The §5 legend table is the vocabulary bridge and stays at layer 2's first click.
6. **Status is never color-only** (principle 3 stands): icon + plain label + color.
7. **Telemetry leaves the reading surfaces.** Call budgets and counts stay on the evidence surface (`/evidence/{snapshotId}`), off the landing and the verdict view.
8. **Honesty is not softened.** A blocked arm says blocked in plain words; `UNCERTAIN` keeps the verdict slot at full prominence; synthetic/inspection labels stay visible at layer 1; attribution stays wherever data shows.
9. **Precedence.** Where an earlier line of this spec puts machine-coded material (hashes, codes, RPC fields) in the first view, this section supersedes it and moves that material to layer 2. Where an earlier line requires human-readable evidence — charts, income splits, plain reasons, honesty banners — it stands. [`SPEC-BE.md`](SPEC-BE.md) is never superseded by this section: its machine-readable statuses are the source layer 1 reads from.

The inspect card, evidence page, and replay page are layer 2 by nature — unchanged in content, gaining nothing and losing nothing.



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
| 1 | Landing | Input + positioning | First screen answers, in text only and without any new data read: the one-line product statement; "not a planner, not a screener"; and the plain line "Nothing is evaluated until you load a position — the verdict is computed for the position you choose, with its evidence." The demo chip carries its two honest states as plain labels: available — "A demo position is ready — one click gives its verdict"; unavailable — "No demo position is ready right now — paste a position mint to evaluate your own." When the demo is unavailable, its typed reason (e.g. the typed 503 state) renders in the chip's disclosure, one layer down. Mint input; typed-rejection legend link; footer disclaimer; CoinGecko attribution where any market data is previewed. Receipt hashes render one layer down, not on the first screen |
| 2 | Import rejection | Class (i) states | One screen per typed reason (non-Orca, adaptive-fee, Splash/full-range, vault-owned, PositionBundle, non-transferable, unsupported extension, owner mismatch, non-Orca protocol); what a valid input looks like; back to input |
| 3 | Pipeline progress | Preflight → snapshot → gates | Stage list with measured values as they arrive (slots, fetch ages, OHLCV lag, coverage); bounded-deadline progress; internal retry loops shown as loop progress, never as errors |
| 4 | Terminal failure | Class (ii) states | One screen per typed failure (`SNAPSHOT_UNSTABLE`, `STALE_SOURCE`, `DATA_COVERAGE_INSUFFICIENT`, `INSUFFICIENT_HISTORY`, `ANOMALY_UNSUPPORTED`, `DISCOVERY_UNSUPPORTED`, `REWARD_VALUATION_UNSUPPORTED`, `POOL_PRICE_MISMATCH`, `CURSOR_FAILURE`): gate, measured value vs threshold, next step |
| 5 | Current economics | Observed state | Token A/B amounts and %, pool price and range bounds, in-range/out-of-range state, protocol-confirmed fees owed, principal and total value in quote units, active-liquidity share, pool reserve, position-derived inventory, optional declared top-up, policy flags; every value unit-labeled and source-labeled; no projected fee mixed into observed fields |
| 6 | Scenario economics | Forward scenarios | Seven-day (or disclosed fallback) horizon; volume scenarios; per-cell income split into fees and rewards; price-in-range interval chart with inside/outside/straddling/missing rendering; anomaly sample provenance; "LVR not included" when suppressed; evidence drawer per cell (price, volume q, TIR level, coverage c, cost k, endpoint eligibility) |
| 7 | Action comparison | The verdict | The verdict hero: the outcome label in the slot stays verbatim (WAIT / UNCERTAIN doctrine unchanged) with a plain sentence above it saying what the verdict means and that it comes with a tamper-evident receipt; the hero's hashes render in a one-click disclosure. Arms resolve side-by-side as today, each card leading with a plain sentence before its chart; per-arm hashes and RPC fields move into the card's one-click detail; per-arm **income split (fees line, rewards line)** with disclosed exclusion stays visible at layer 1 with its typed reason legend when a reward is unmodeled; WAIT always present; HODL and passive-LP baselines; stress heat strip with a plain caption + text table; failing cells listed for conditional REBALANCE; per-arm reasons and warnings inside the arm's row/card; `evaluationHash`/`verdictHash` one click down (evidence/receipt view) |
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

**Judge's first thirty seconds (screen requirement, not just video):** the landing and early pipeline screens must establish, in plain words, "position NFT in → audited action verdict, with a receipt you can open" before any chart appears — the product statement, the not-a-planner/not-a-screener line, the plain nothing-evaluated-until-you-load line, and the receipt framing in plain words lead the composition; the hashes themselves are one click down (§1c).
