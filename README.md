# LPVerdict

![LPVerdict](public/brand/readme-badge.svg)

**For an LP holding an Orca CLMM position: a reproducible WAIT / REBALANCE / REDUCE / EXIT verdict with all-in costs, baselines, uncertainty, and a receipt — not a planner, not a screener.**

LPVerdict starts from a position an LP already holds — one Orca Whirlpool fixed-fee concentrated-liquidity position (CLMM position NFT) on Solana mainnet-beta — and answers the owner's actual recurring question: *do I wait, move this range, shrink it, or exit?* The answer is a deterministic, hash-linked verdict receipt computed after protocol-confirmed fees, emissions reward income modeled from onchain reward state and priced via CoinGecko, divergence loss against HODL and passive-LP baselines, out-of-range exposure, execution costs, inventory constraints, and model uncertainty are all included. It carries exactly one read-only inspection simulation and never moves funds: the default runtime has no private-key input, no signing function, and no broadcast path.

An unfavorable or uncertain result is reported as computed. WAIT is always evaluated; it is never forced as the answer, and a data-coverage failure produces a typed failure or `UNCERTAIN` — never a recommendation, never WAIT.

**Live:** <https://lpverdict.rectorspace.com> · **Demo video (179s):** <https://1ojcg23jkfuhvqnp.public.blob.vercel-storage.com/demo/lpverdict-demo.mp4> · **Typed-failure legend:** <https://lpverdict.rectorspace.com/legend>

## Screenshots

1280×800 captures of the production build running the deterministic fixture world (`LPVERDICT_FIXTURE_DIR`); every number on screen is a receipt field a replay can reproduce:

| Screen | Capture |
|---|---|
| Landing: position NFT in → audited action verdict + receipt hash out; the demo candidate chip prints the position mint | ![Landing](docs/design/shots/landing-1280x800.png) |
| Verdict: verdict slot, receipt hashes, projected net value. The fixture verdict here is `UNCERTAIN`, shown as computed: nothing is preselected, ever | ![Verdict](docs/design/shots/verdict-1280x800.png) |
| Economics: current position economics with range state, principal, fees owed and token exposure | ![Economics](docs/design/shots/economics-1280x800.png) |
| Designed typed failure: `INSUFFICIENT_HISTORY` with the measured value vs its threshold and the next step | ![Typed failure](docs/design/shots/failure-1280x800.png) |

Light theme (WCAG AA both modes): [landing-light-1280x800.png](docs/design/shots/landing-light-1280x800.png).

## Status: submitted — judging through 15 December 2026

LPVerdict was submitted to the Superteam Earn × CoinGecko **Long Tail — Trading & Financial Markets** track on 11 December 2026; judging runs through 15 December 2026, 23:59 UTC (winners 22 December). The implementation is complete and verified: the verdict pipeline (discovery, snapshot, economics, arms, verdict), canonical-hash receipts with server-side replay re-derivation, the one-inspection simulation, evidence pages, designed typed-failure screens, the brand set, and the independent Orca SDK comparison harness (§10.2, CI-checked). `pnpm test`, `pnpm lint`, `pnpm typecheck` and `pnpm build` are green, and Playwright end-to-end plus WCAG AA sweeps run against the fixture-mode production build. Commit `2e8c23b` race-hardens the demo-candidate path against the 60-second serverless ceiling: a losing discovery walk returns an honest `DISCOVERY_UNSUPPORTED` 200 before the kill, so the hosted demo stays visitor-safe. Freshness statement, carried verbatim: all LPVerdict code, documentation and demo assets are produced on or after 1 December 2026; no existing project is being entered.

| Document | Contents |
|---|---|
| [`docs/PRD.md`](docs/PRD.md) | Problem, target users, competitive landscape, viability verdict, phased goals and non-goals, success metrics, risks, decision records |
| [`docs/SPEC-BE.md`](docs/SPEC-BE.md) | Deterministic discovery/ranking pipeline, economics and verdict engine (normative math), canonical hash spec, API contract, fail-closed thresholds, test strategy, security |
| [`docs/SPEC-FE.md`](docs/SPEC-FE.md) | Frontend architecture, render-only client, state machine, data-fetch contracts, failure-state screens, accessibility, test strategy |
| [`docs/SPEC-UIUX.md`](docs/SPEC-UIUX.md) | Information architecture, LP flows, screen inventory, uncertainty presentation, WCAG AA, the ≤3-minute demo storyboard |
| [`docs/DESIGN-ADR.md`](docs/DESIGN-ADR.md) | Numbered architecture decision records and open RECTOR decisions with recommended defaults |
| [`.env.example`](.env.example) | Variable names for the two server-side secrets (CoinGecko key, RPC URL) — placeholders only, no values |

Model identity: `lpverdict-orca-clmm-v1`.

## Tech stack and design language

**Stack:** Next.js 15 (App Router, TypeScript strict) · shadcn/ui `new-york-v4` over Radix UI primitives · Tailwind CSS v4 with CSS-first `@theme inline` OKLCH semantic tokens and class dark mode · Recharts via the shadcn chart module · Tremor Raw dashboard components · zod shared BE↔FE schemas. Full contract: [`docs/SPEC-FE.md`](docs/SPEC-FE.md) §1; stack decision record: [`docs/DESIGN-ADR.md`](docs/DESIGN-ADR.md) ADR-12.

**Design language:** dark-first pure-black trading-terminal register with data-dense dashboard grammar — tabular numerals everywhere, delta badges, per-arm small multiples sharing one chart config, Tracker coverage strips, and designed visual states for every typed failure (SPEC-UIUX §1a). Adopted from verified studies of **Tremor Raw** (Apache-2.0, components copied with attribution headers), **shadcn/ui** (MIT), **dub** (AGPL-3.0 — token values and patterns only, no source copied), and **cal.com** (MIT-era patterns, re-implemented).

## Not a planner, not a screener

The Trading track's official idea #2 is an **LP position planner**: "For Raydium, Orca or Meteora pools, estimate fee income against impermanent loss from real volume and price history, and compare pools for the same pair." The track also disqualifies "a template, starter or Builder Kit recipe with a new skin and little else," with the Builder Kit example given as a screener with a decision log. Judges will pattern-match LPVerdict against both. The distinction is structural, not cosmetic:

- **A planner sizes *new* positions and ranks pools for entry.** It starts with no position and no action set. LPVerdict starts with an *existing* position NFT the user already owns and evaluates an *action on it* — WAIT, REBALANCE, REDUCE, EXIT — with all-in costs and a do-nothing baseline. There is no new-pool ranking, no entry-size recommendation, and no screener anywhere in the product.
- **A screener scans many pools and attaches a decision log.** LPVerdict takes exactly one position through exactly one auditable decision: deterministic candidate discovery for the demo, protocol-confirmed state, paired scenario economics, per-arm infeasibility reasons, and a verdict receipt whose hash is stable under replay.
- **A recipe reskin shows a dashboard with a verdict label bolted on.** LPVerdict's anti-goals explicitly reject "a generic fee/APR dashboard with the verdict label attached afterward"; every number is source-attributed, unit-explicit, and reproducible, and every failure is a typed state rather than a plausible number.

Position NFT in → audited action verdict + receipt hash out. That is the whole product.

## Hackathon context

LPVerdict targets the Superteam Earn × CoinGecko **[Long Tail: Trading & Financial Markets](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data)** track. One project, one track: LPVerdict is submitted to Trading & Financial Markets only — submitted 11 December 2026; judging closes 15 December 2026, 23:59 UTC; winners 22 December.

## Submission checklist (mapped to the track's stated requirements)

| Track requirement | LPVerdict answer |
|---|---|
| New work built from 1 December; existing projects need a documented new feature | Fresh project. Statement: all LPVerdict code, documentation and demo assets are produced on or after 1 December 2026; no existing project is being entered. Carried in the final README verbatim. |
| CoinGecko API as a core product input, not a mention or logo | Load-bearing: pool identity gate, OHLCV scenario engine, time-in-range classification, anomaly sampling, orientation/volume reconciliation, token risk context. Full map below. |
| Meaningful Solana usage | Mainnet-beta program-state verification, official-SDK decode and instruction construction, slot-bound `simulateTransaction` inspection. Full map below. |
| Link to a live app or demo | **https://lpverdict.rectorspace.com** — production deploy on Vercel Pro (LABS-1), custom domain via Cloudflare DNS on rectorspace.com at deployment time; the demo position mint is printed on the landing screen. |
| Brand assets (demo-blocking deliverable) | Logo (SVG wordmark + mark), favicon set, og-image — built at implementation phase before demo recording; normative spec: [`docs/SPEC-UIUX.md`](docs/SPEC-UIUX.md) §1b Brand assets; decision: [`docs/DESIGN-ADR.md`](docs/DESIGN-ADR.md) ADR-13. |
| Public GitHub repository | This repository, with specs and implementation. |
| Demo video up to 3 minutes | ✅ **[Watch the demo (179s)](https://1ojcg23jkfuhvqnp.public.blob.vercel-storage.com/demo/lpverdict-demo.mp4)** — preregistered storyboard in [`docs/SPEC-UIUX.md`](docs/SPEC-UIUX.md) §Demo storyboard; WAIT is evaluated, whatever verdict actually appears is shown. This take's verdict: **UNCERTAIN** — shown and narrated honestly. |
| README with setup, `.env.example`, "How CoinGecko API is used", "How Solana is used", 2–4 screenshots/GIFs | This document; screenshots above are produced with the production build. |
| CoinGecko attribution wherever its data is shown | Mandatory attribution component rendered beside every CoinGecko-derived dataset and in the receipt; see Attribution below. |
| No leaked API keys or fabricated results | `.env.example` carries names only; both secrets are server-side only; known-answer math and independent SDK comparison replace any fabricated claim. |
| Not a Builder Kit reskin, mock-up only, cross-track duplicate, or ticker-as-integration | See "Not a planner, not a screener" above; onchain data is verified protocol state, not a price ticker. |

## How CoinGecko API is used

All CoinGecko calls are server-side REST against the onchain (GeckoTerminal) API with network ID `solana` and DEX ID `orca`. CoinGecko data is load-bearing: removing it leaves no pool identity, no scenario engine, and no publishable verdict. Analyst access is 500,000 calls at up to 500 RPM until 31 December; the application self-limits to a 400 RPM token bucket.

| Endpoint | Role in LPVerdict | Limits and controls honored |
|---|---|---|
| `GET /onchain/networks/solana/dexes` | Resolve and verify `dex=orca` | Registry response cached 24h |
| `GET /onchain/networks/solana/pools/{address}?include=base_token,quote_token,dex&include_composition=true` | Pool identity gate; mint/decimals cross-check against Orca A/B; current pool reference and composition | Unverified market cap may be null; `pool_fee_percentage` may be null and is never the economic fee source |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | USD display conversion for tokens A/B and SOL; **valuation of reward tokens** for emissions modeling; cross-check of pool reference | Up to 100 addresses; specific-pool endpoint remains authoritative for pool state; an unpriceable reward token is `REWARD_VALUATION_UNSUPPORTED`, never an invented value |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=1&currency=token&token=<token A address>` | Seven-day volume scenarios, price-in-range intervals, seven-day high/low, volatility | Max 1000 points per call; `include_empty_intervals=true` for interval-censored TIR; page backward via `before_timestamp` − 1s; at least 28 days of minute retention verified on Day 1 or the largest complete horizon is disclosed |
| `GET /onchain/networks/solana/pools/{pool}/trades?include_anomalous=true` | Bounded anomaly sampling and volume reconciliation | Most recent complete 24h only, max 10 pages / 3,000 trades, cached per UTC day; reconciled against OHLCV volume for the **actual sampled sub-window** |
| `GET /onchain/networks/solana/pools/{pool}/trades/range` | Optional absolute-window trade reconciliation | Analyst+; 30-day max window; cursor-based, up to 300/page |
| `GET /onchain/networks/solana/tokens/{address}/info` | Mint/freeze authority, holder distribution and metadata risk context — never a fabricated safety grade | Holder data is beta; unknown honeypot status stays unknown |
| `GET /key` | Quota telemetry at run start/end | Account-level monthly values; per-run call ceilings enforced locally |

**Explicitly not used:** `/pools/{pool}/liquidity_events` — it does not support Orca pools, so no historical active-liquidity share is ever inferred from it. Current Orca liquidity share is measured from protocol state; historical share is out of scope rather than approximated.

On API access terms: webhooks are not part of hackathon access, and they are not needed. WebSocket *is* included in the Analyst key; the design still uses REST polling deliberately — the verdict is a batch-computed, hash-linked artifact over a seven-day horizon with measured freshness caps, and a live feed would only tempt the UI to repaint numbers the hash has already frozen. Rationale in [`docs/DESIGN-ADR.md`](docs/DESIGN-ADR.md) ADR-3.

## How Solana is used

LPVerdict's Solana integration is protocol-state verification and inspection simulation on mainnet-beta — not a wallet-connect badge. There is no signing and no broadcast anywhere in the default path.

| Surface | Use | Guarantees |
|---|---|---|
| `getMultipleAccounts` | One consistent snapshot of the Whirlpool, position, both mints and required tick arrays — plus, for initialized active rewards, the reward mint accounts (decimals, extensions) and reward vault token accounts (balances) behind the Whirlpool's `reward_infos` slots | Context slot recorded per read; snapshot stability enforced (position bytes identical; bounded pool/tick drift) or no verdict |
| Official Whirlpools SDK (`@solana/kit` + `@orca-so/whirlpools`) | Position/pool decode, account derivation, token amounts, fee quotes, liquidity quotes, instruction construction | Program ID `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc` asserted at boot; math independently verified against `@orca-so/whirlpools-core` |
| `getProgramAccounts` (operator-side) | Demo candidate discovery with a documented `memcmp` filter (offset 8 for `whirlpool` in the official position layout) | Vault-owned NFT positions explicitly excluded; provider filter support is a Day-1 gate |
| `getTokenAccountsByOwner` | Verify position NFT ownership, mint and amount only | A stranger's token A/B wallet balances are never read or displayed |
| `getBalance` | Fee-payer SOL preflight only: network + priority + rent + 10% buffer before REBALANCE | Shortfall yields per-arm `REBALANCE_INFEASIBLE_FUNDS`, never a faked rebalance |
| `getFeeForMessage` | Exact network fee for the serialized inspection message | Null/invalid blockhash is a failed estimate, not zero |
| `getRecentPrioritizationFees` | Priority-fee p50/p95 cost scenarios | Micro-lamports per compute unit; scenarios, not quotes |
| `getSlot` / `getLatestBlockhash` | Freshness (`finalized` for all economics) and transaction lifetime | `finalized − accountContextSlot ≤ 2` enforced; a `confirmed` preview is never promoted to a verdict |
| `simulateTransaction` | The single inspection: logs, units consumed, fee and token deltas, errors | `sigVerify=false`, `replaceRecentBlockhash=true`, base64, `finalized`; position bytes re-read for exact equality before simulating; nothing is ever sent |
| `getSignaturesForAddress` / `getTransaction` | Optional original-deposit history | Missing history suppresses lifetime PnL claims rather than substituting estimates |

The demo performs exactly **one** inspection on exactly **one** action on exactly **one** position, selected deterministically (best eligible non-WAIT arm; if none exists, EXIT is inspected and labeled *inspection only — not a recommendation*). The demo position is a third-party owner's position: it is read strictly read-only, with the owner presumed as fee payer for any inspection-cost accounting; the app itself never holds keys and never signs. Inspection does not change the selected action or the verdict hash. Requesting EXIT is a separate explicit user action with its own receipt — and is absent from the demo build entirely.

## Typed-failure legend

Every state below has a designed screen in the app; the full taxonomy renders at the hosted [typed-failure legend](https://lpverdict.rectorspace.com/legend). A judge who sees any of these is looking at rigor, not breakage. Every failure is a typed, actionable state; none is ever converted into a fabricated verdict:

| State | Meaning |
|---|---|
| `UNCERTAIN` | We can't prove the numbers — mixed signs or incomplete evidence inside an otherwise valid run; no recommendation is issued. |
| `CURSOR_FAILURE` | A terminal typed failure (§8.1 class (ii)) — no verdict is produced. |
| `SNAPSHOT_UNSTABLE` | Chain state would not hold still within bounded tolerances (3 attempts / 90 s). No verdict is issued. |
| `STALE_SOURCE` | A required source is older than the 90-second freshness bound. No verdict. |
| `DATA_COVERAGE_INSUFFICIENT` | Minute-OHLCV lag/coverage fails measured Day-1 caps. Uncertainty widens; no robust verdict. |
| `INSUFFICIENT_HISTORY` | Returned interval coverage below 90%. Missing minutes widen TIR uncertainty rather than being skipped. |
| `ANOMALY_UNSUPPORTED` | The bounded 24h trade sample cannot support the anomaly adjustment. Sensitivity range suppressed, never guessed. |
| `DISCOVERY_UNSUPPORTED` | Position discovery (discovery API or documented `memcmp` filter) is not verifiable. No eligible candidate. |
| `POOL_PRICE_MISMATCH` | Latest completed candle disagrees with Orca `sqrt_price` beyond the measured tolerance τ. Affected scenarios blocked. |
| `REWARD_VALUATION_UNSUPPORTED` | A pool reward token has no usable CoinGecko price. No income is invented for it: typed failure or UNCERTAIN — never a fee-only verdict presented as complete. |
| `REBALANCE_INFEASIBLE_FUNDS` / `REBALANCE_INFEASIBLE_RESIDUAL` | Per-arm reasons inside a receipt, not app failures: the rebalance arm is removed and the recommendation derives from the remaining arms. |
| `ACTIVE_SHARE_WARNING` / `ACTIVE_SHARE_UNSUPPORTED` | Position is >10% of active pool liquidity (warning) or >25% (share-driven fee projection unreliable; rebalance blocked). |
| `SINGLE_TOKEN_RANGE_EXPOSURE` | ≥99.5% of value in one token. Displayed as a receipt warning; no action cap. |

## Attribution

"On-chain data provided by [CoinGecko API](https://www.coingecko.com/en/api/)" appears beside every CoinGecko-derived dataset — pool identity, OHLCV chart and scenario cells, anomaly diagnostics, token risk context — and inside the verdict receipt, using official brand assets per the [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide). Orca- and RPC-derived position math is kept distinct from CoinGecko market data in the source manifest and is never attributed to CoinGecko. Logos are not altered, attribution is not obscured, and no endorsement is implied.

## Limitations

Stated up front, because they are design decisions rather than gaps:

- **One protocol, one position, one verdict, one inspection.** Orca fixed-fee Whirlpool CLMM positions on mainnet-beta only. Adaptive-fee pools, Splash/full-range, vault-owned NFTs, PositionBundles, non-transferable positions, Raydium, Meteora DLMM and every other protocol are rejected with typed reasons. Multi-protocol support is a production-phase goal, not a hackathon claim.
- **Rewards are modeled, with fail-closed disclosure at the edges.** Emissions rewards are a large fraction of LP income on many Orca pools (plausibly 30–50% on mid-tail pairs), so fee-only income would bias the verdict toward exiting. LPVerdict reads the Whirlpool's `reward_infos` slots (reward mint, vault address, Q64.64 per-second emission rate; uninitialized/zero-emission slots contribute zero — normal pool state), fetches the reward mint and vault token accounts for decimals, extension support and runway-capping balances, values each active reward token via CoinGecko simple price, attributes income pro-rata by LP share, and folds it into every arm's scenario income alongside swap fees. Disclosure appears only when it is true: if an active reward's state is unknown or unsupported, the rewards line renders "rewards excluded — <typed reason>"; if an active reward has no usable price, the run returns `REWARD_VALUATION_UNSUPPORTED` or `UNCERTAIN` — never a fabricated APY, never a fee-only verdict presented as complete.
- **Rebalance is mix-and-match only — no swap leg.** The inventory-constrained search redeploys position-derived tokens without swapping. An out-of-range, single-token position often cannot be re-centered this way and will report `REBALANCE_INFEASIBLE_RESIDUAL` honestly instead of a fake rebalance. A swap leg is a production goal.
- **No execution.** The tool cannot act on its own advice: inspection-only by default, request-EXIT absent from the demo. Closing the action gap with client-side wallet signing is a production goal.
- **No historical active-share reconstruction, no lifetime PnL without complete deposit history.** HODL is current-composition; LVR is a suppressed-below-coverage diagnostic, never subtracted from LP value, never claimed as observed adverse selection.
- **Scenario inputs are historical, not predictive.** Seven-day volume quantiles are labeled observations, not probabilities; price-in-range is interval-censored, not an exact time claim; no promised APY, profit target, or probability of profit exists anywhere in the product.
- **Fresh-run hashes differ by design.** Replay of a stored snapshot reproduces `evaluationHash`/`verdictHash` bit-identically; a fresh live run is a new snapshot with new hashes and promises only the same verdict label for materially unchanged inputs. Keyless offline replay is claimed only if the normalized fixture is published and its redistribution terms are verified; otherwise that limitation is disclosed rather than papered over.

## Setup

**Hosted demo first:** open <https://lpverdict.rectorspace.com>. The landing screen prints the deterministic demo position mint in the demo-candidate chip; one click loads it and the full path runs: pipeline → economics → verdict → one inspection → replay → evidence. No wallet, no signing: the app is read-only end to end.

**Local run:**

1. Clone the repository and install dependencies with the pinned package manager: `pnpm install --frozen-lockfile`.

2. Copy `.env.example` to `.env` and fill `COINGECKO_API_KEY` (a CoinGecko key) and `SOLANA_RPC_URL` (a mainnet-beta HTTPS RPC endpoint whose origin is listed in `SOLANA_RPC_ALLOWLIST`). Both stay server-side; neither is ever committed. `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN` point storage at Turso; unset them (or set `LOCAL_LIBSQL_FILE`) to run on a local file database.

3. Apply the storage migrations to whatever store the env resolves (local file or Turso): `npx tsx scripts/storage/migrate.ts`.

   The server never migrates on boot; an unmigrated store fails the first verdict run.

4. Run the development server (`pnpm dev`) and open the app. Paste a position NFT mint or click the deterministic demo candidate.

5. Run the verification suites:

   ```bash
   pnpm test                 # unit, property and integration suites, incl. the §10.2 SDK comparison
   pnpm test:e2e             # Playwright walkthrough + WCAG AA sweep on the fixture-mode build
   pnpm lint && pnpm typecheck && pnpm build
   ```

**Deterministic runs, no provider access needed:** after `pnpm build`, migrate the local store (`LOCAL_LIBSQL_FILE=./local/dev.db npx tsx scripts/storage/migrate.ts`), then `LPVERDICT_FIXTURE_DIR=$PWD/fixtures pnpm start` serves the app fully offline; `/run?scenario=robust-rebalance` runs the fixture world (scenarios: `robust-rebalance`, `uncertain`, `per-arm-infeasible`, `insufficient-history`, plus the bound `rejection-*`/`failure-*` screens). Scenario worlds pin their clock (2026-12-06T01:00Z), so receipts age past the 90-second freshness window against the wall clock by design: the UI then renders the honest expired state, and the e2e suite installs the scenario clock to exercise the in-window path.

**Replay claim (ADR-9):** replaying a stored snapshot re-derives `evaluationHash`/`verdictHash` server-side from the stored normalized snapshot; it needs the operator's storage, not a provider key. Fully keyless offline replay is claimed only if the normalized fixture were published with verified redistribution terms; the fixture is unpublished (`config/fixture-terms.json`), so that limitation is disclosed rather than papered over.

## Documentation index

- Implementation plan: [`docs/plans/2026-12-04-lpverdict-implementation-plan.md`](docs/plans/2026-12-04-lpverdict-implementation-plan.md)
- Reader-first plan: [`docs/plans/2026-12-09-lpverdict-reader-first-plan.md`](docs/plans/2026-12-09-lpverdict-reader-first-plan.md)
- Demo video shot list (≤3:00 storyboard script): [`docs/demo/shot-list.md`](docs/demo/shot-list.md)
