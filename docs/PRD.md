# LPVerdict — Product Requirements Document

Model identity: `lpverdict-orca-clmm-v1` · SPEC evidence date: 2026-12-02 · Review date: 2026-12-04

**Product in one line:** For an LP holding an Orca CLMM position: a reproducible WAIT / REBALANCE / REDUCE / EXIT verdict with all-in costs, baselines, uncertainty, and a receipt — **not a planner, not a screener**.

LPVerdict serves a Solana LP who already holds one Orca Whirlpool fixed-fee concentrated-liquidity position (CLMM position NFT) on mainnet-beta. It recomputes that position's economics from protocol state and CoinGecko market history, evaluates every action (WAIT is always evaluated, never forced), and returns a deterministic, hash-linked verdict with one read-only inspection simulation. It never moves funds: no private key, no signing, no broadcast in the default runtime. An unfavorable or uncertain answer is reported as computed — a data-coverage failure produces a typed failure or `UNCERTAIN` — never a recommendation, never WAIT.

## 1. Problem

A CLMM position is not passive once opened. Prices drift out of fixed tick ranges; fee accrual stops the moment the position leaves range; divergence loss accumulates invisibly against simply holding; and the rebalancing decision carries real execution costs — network fees, priority fees, nonrefundable rent, an execution allowance, and rebalancing downtime. The LP holding the position has no reliable answer to the question that matters: *given everything — fees earned and owed, divergence loss, out-of-range exposure, costs to act, and what I actually have in inventory — should I wait, move this range, shrink it, or exit?*

What exists today does not answer it:

- Position dashboards rank and display; they do not judge an action after all-in costs, and they do not evaluate doing nothing as a candidate.
- Strategy optimizers and vault automations manage *models*, not the user's actual held position, and they automate rather than explain.
- Inspectors show fees and impermanent loss but stop at display: no action set, no inventory-constrained rebalance, no cost model, no uncertainty semantics, no reproducible receipt.

The gap is specific and unfilled: an auditable, all-in action verdict for an existing concentrated-liquidity position, with the do-nothing baseline always on the table and uncertainty that fails closed.

## 2. Target users

**Primary:** an actively managing Solana LP who holds one or a few Orca Whirlpool CLMM positions and checks them weekly. They want a defensible answer, not a dashboard. Two readers are served by the same surfaces, layered:

- **The reading surface (layer 1, default).** A non-expert — an LP who is comfortable with wallets and position NFTs but not with fund tooling — gets the answer in plain words: what this position's economics are, what the recommendation is (or why none is issued), and what was checked. Every verdict, arm, and failure leads with a human sentence derived from the same typed state the code renders; codes, hashes, and raw fields are one click down, never the primary content.
- **The evidence surface (layer 2, one interaction away).** The researcher — including the primary user auditing a recommendation — opens a disclosure or the evidence page for the exact units, protocol-confirmed fee sources, model parameters, typed reasons, `evaluationHash`/`verdictHash`, and the hash-linked receipt. Nothing a reader needs to verify is unreachable; it is simply not the first thing shown.

**Secondary (explicitly not the judge path):** LPs evaluating positions on other venues or vault-owned positions (production expansion), and integrators — wallets and ecosystem surfaces that would embed a "position health" verdict (growth phase, see §7).

**Not users by design:** traders shopping for a pool to enter (no screener, no planner), funds seeking automation (no execution, no custody), and anyone wanting profit promises (the product emits none — no promised APY, no probability of profit, no composite safety score).

The completed job for the primary user, per evaluation: exact position/pool/token/price/inventory units; protocol-confirmed current fees and token amounts; emissions reward income modeled from onchain reward state and priced via CoinGecko (§6.7-style fees/rewards split per arm, fail-closed when reward state is unknown); HODL and passive-LP baselines; price-in-range intervals and out-of-range exposure; a seven-day economics scenario by default with any disclosed fallback horizon; an inventory-constrained rebalance search that never force-fits; WAIT/rebalance/reduce/exit comparisons with explicit uncertainty; one read-only inspection simulation; a persistent verdict receipt; and a clear distinction between inspection and requesting an exit.

## 3. Competitive landscape

### 3.1 Field calibration

The Trading & Financial Markets track had **~49 recorded submissions as of 4 December 2026** (the track page itself warns submissions are not public until the deadline). Expect a cluster of LP-planner clones around the track's published idea #2 ("LP position planner … estimate fee income against impermanent loss from real volume and price history, and compare pools for the same pair"). The competitive risk is therefore not being copied first — it is being visually filed under "another LP dashboard" by a judge at thirty seconds. Every surface therefore leads with the one thing the clone cluster will not have: **position NFT in → audited action verdict + receipt hash out**. The narrow, honest, hash-linked shape is also the least cloneable: all-in costs, per-arm infeasibility, fail-closed `UNCERTAIN`, and replay-stable receipts are weeks of discipline, not a weekend of charts.

### 3.2 Third-party products

| Existing product | Verified scope | LPVerdict's distinct job |
|---|---|---|
| **LP Agent** | Pool discovery, fee/TVL rankings, LP analytics, one-click/copy execution and API | Starts from an existing position and judges an action after all-in costs. Does not rank new pools or copy top LPs. |
| **HawkFi** | DLMM models, backtesting and automated LP workflows, including IL/inventory warnings | One Orca CLMM position, tick-exact token math, inventory-constrained verdict. Does not optimize a strategy or automate a model. |
| **LP Lens** | Read-only Uniswap/ProjectX/UP33 position inspector with fees, IL, HODL comparisons and historical-reference-price proofs | Solana-specific protocol state, CoinGecko pool economics, inventory/rent preflight, simulation annotation. An EVM inspector is not a Solana action-decision product. |
| **TailProof** | Broad Solana execution forensics, survivorship-aware backtests, RWA basis, CLMM LP planner and pre-trade guard | Narrows to one Orca action decision with interval-censored range state, inventory-constrained rebalance and explicit do-nothing evaluation. No wallet-wide forensics, RWA desk or generic pre-trade guard. |
| **solana-lvr** | Research meter/backtester for LVR using Binance price paths, current pool state, arbitrage-only fee assumptions | Adds actual Orca position import, CoinGecko pool history, protocol-confirmed fees, inventory constraints, action costs, inspection simulation. LVR remains a stretch diagnostic, never a claimed realized loss. |
| **Orca Position Simulator** | Planned-position price scenarios, estimated fees/rewards, token mix, IL and LP-vs-HODL; docs note slippage/priority fees are excluded | Evaluates an *existing* position with protocol-confirmed state, network/priority/rent costs, inventory preflight and `simulateTransaction`. It is not another scenario chart. |

### 3.3 Against the track's own pattern-match targets

- **Official idea #2 (LP position planner):** a planner sizes *new* positions and ranks pools for entry; it has no existing position and no action set. LPVerdict judges an *existing* position's action — WAIT/REBALANCE/REDUCE/EXIT — with all-in costs, baselines, uncertainty, per-arm infeasibility and a receipt hash. No new-pool ranking or entry sizing exists anywhere in the product.
- **Builder Kit screener recipe ("screener with a decision log"):** a screener scans many pools and attaches decisions. LPVerdict takes exactly one position through exactly one auditable decision with preregistered demo discipline (no outcome-based candidate substitution), known-answer mathematics, and one independent SDK comparison. "A generic fee/APR dashboard with the verdict label attached afterward" is an explicit anti-goal: failure even if technically working.

## 4. Viability verdict: MODERATE — and why that is honest

Judged as a skeptical product person against the track's own bar — "a real problem for a specific user. Would someone use it next week?" — LPVerdict is **MODERATE as a standalone product**, and the hackathon slice is the strongest shape of it.

**Why the verdict is not lower.** The user exists and the job is real. Orca has thousands of live CLMM positions; a meaningful share are out-of-range or drifting toward their bounds. The LP's recurring question is precisely what LPVerdict answers, nobody answers it well today, and the landscape confirms the opening. The trust machinery — known-answer tests, independent SDK comparison, hash-linked receipts — is the product's actual moat.

**Why the verdict is not higher.** Five barriers, in order of severity:

1. **Rewards exclusion biased the verdict on real pools — now modeled in-slice.** The model originally excluded emissions rewards everywhere; on many liquid Orca pools rewards are a large fraction of LP income (plausibly 30–50% on mid-tail pairs), so a fee-only verdict leaned toward EXIT on reward-bearing pools. That bias is now mitigated **in-slice by modeling**: emissions are read from onchain reward state, valued via CoinGecko, attributed pro-rata by LP share, and folded into every arm's scenario income with fail-closed handling when reward state or its price is unavailable (DR-3/ADR-6). The swap leg (barrier 5) is the remaining income-adjacent production gap.
2. **The action gap.** The verdict says EXIT; the user must then walk to Orca's UI and do it by hand, hoping the numbers still hold. Deliberate for the hackathon (correct), but it caps next-week usefulness. Production v1 closes it with client-side wallet signing (DR-2).
3. **Low use frequency.** Active LPs check positions weekly at best; most are set-and-forget. The product must come to the user — range-exit and verdict-flip alerts — which is a production feature, correctly deferred for fourteen days, fatal for retention if never built.
4. **Trust needs distribution.** A tool that recommends moving real money must be right once, publicly, before anyone believes it twice. Realistic adoption is embedding (wallet "position health", Orca ecosystem surfaces), not standalone search traffic; the receipt API/embed path in growth serves exactly that.
5. **The flagship search disables itself on the core use case.** Mix-and-match rebalancing without swaps cannot re-center an all-one-token (out-of-range) position: re-centering at the current price strands roughly half the value and trips the 50% residual cap. The honest per-arm `REBALANCE_INFEASIBLE_RESIDUAL` is correct behavior, but production needs the swap leg (C4, §7 Phase 1).

**Net:** as a fourteen-day, numbers-right, risk-visible submission this is the strongest honest artifact in the clone cluster; as a next-week product it needs the production phase. The phasing below is built around exactly that.

## 5. Mandatory judge path (hard scope lock, preserved verbatim)

This is the only required demonstration path; it is preserved unchanged through every phase below. Additional cases are post-submission validation or stretch work, not extra judge requirements.

1. **ONE position type:** an existing Orca Whirlpool **fixed-fee CLMM position NFT** on Solana **mainnet-beta**.
2. **ONE preregistered example:** before any verdict, list eligible fixed-fee Orca pools with CoinGecko tracking and transferable-NFT support, ranked by **seven-day volume descending** (pool address breaks ties). Within the selected pool, discover non-vault, transferable-NFT, in-range positions above the declared minimum active-liquidity share — **vault-owned NFT positions are excluded** — and choose **largest liquidity**, tie-breaking by lexicographic position mint. Position discovery is an operator-side preregistration dependency using a verified Orca discovery API or `getProgramAccounts` with a documented memcmp filter/provider capability. The demo is the **first candidate passing all objective gates**: fixed-fee protocol eligibility, CoinGecko tracking, transferable non-vault NFT, orientation/coverage checks and snapshot stability. If the deterministic position is rejected, fall back to the **next pool in the same ranked order** and record why; **never select a different position within the failed pool**. Show whatever verdict appears, including WAIT, REBALANCE, REDUCE, EXIT or UNCERTAIN. If no candidate passes, report UNCERTAIN/no eligible candidate rather than selecting by outcome. A RECTOR-owned funded position wallet must pass the same gates/ranking and disclose operator ownership.
3. **ONE complete verdict:** current economics, baselines, fee/divergence-loss scenarios, action costs, uncertainty, risk exclusions, and evaluation of WAIT/rebalance/reduce/exit. WAIT must be evaluated; it is not required to be the final answer.
4. **ONE inspection:** one `inspect` simulation annotation on that same position. Inspection does not change `selectedAction` or `verdictHash`. Requesting EXIT is a separate explicit user action with its own receipt and is not performed in the demo.
5. **Submission essentials:** known-answer mathematics, one independent Orca SDK comparison, security/reproducibility artifacts, README, ≤3-minute video and CoinGecko attribution.

If a real funded position wallet is unavailable, the rebalance arm reports `REBALANCE_INFEASIBLE_FUNDS` with the preflight reason and is removed from consideration; the recommendation derives from the remaining arms. It is never simulated as if funded. A RECTOR-owned funded position wallet may be used only after explicit approval (DR-1).

## 6. Decision records

**DR-1 — Funded wallet for the demo.** *Default: read-only third-party demo position, with the position owner as the presumed fee payer for SOL preflight.* The rebalance search itself needs no wallet (inventory is position-derived), but the arm's feasibility preflight reads the position owner's SOL balance via public `getBalance`. If the owner lacks the required SOL (network + priority + rent + 10% buffer), the arm reports `REBALANCE_INFEASIBLE_FUNDS` with the preflight reason and is removed from consideration — never simulated as if funded; substituting an operator fee payer would be exactly that simulation, so it is ruled out. The demo therefore runs honestly in one of two modes: owner sufficiently funded (public chain data; their token A/B balances stay unread) → the rebalance arm runs in full; otherwise → per-arm infeasibility and the recommendation derives from WAIT/REDUCE/EXIT, which the demo storyboard stages as a first-class outcome. The **RECTOR-owned funded wallet is the recorded alternative, never a fallback**: per the judge path it must win the same deterministic gates and ranking (candidate existence is not assumed), and under the largest-liquidity rule a RECTOR-created position almost never wins a top-volume pool — a low-odds capital decision requiring real funds and separate approval, not a workaround. A rejected deterministic candidate falls back to the next pool in ranked order with the reason recorded.

**DR-2 — Signing.** *Hackathon:* inspection-only default; optional devnet signing is a RECTOR-gated Day 11–14 stretch only, permitted because it must never delay the mandatory path and is explicitly blessed by the track FAQ ("Mainnet or devnet? Either"). *Production v1:* client-side wallet-adapter signing **is** the product — the user holds their keys, LPVerdict builds instructions, the preflight/simulation guards carry over verbatim. Server-side key custody remains prohibited; "mainnet signing needs a separate security review" applies to server-side automation only and must not be used to defer the production execute path. Details: ADR-2.

**DR-3 — Rewards.** *Slice: emissions are modeled in-slice (ADR-6).* Reward configuration comes from the Whirlpool account's fixed 3-slot `reward_infos` array (per-slot mint, vault address, Q64.64 `emissions_per_second_x64`; uninitialized/zero-emission slots contribute 0 — expected state, never "unknown"); reward mint accounts (decimals, extensions) and reward vault token accounts (balances, capping pool-level emission at the funded runway) are fetched in the same consistent snapshot. Reward tokens are valued via CoinGecko simple price at `usdAsOf` (`v_R = priceUSD(rewardMint)/priceUSD(mintB)`); income is attributed pro-rata by LP share and folded into scenario income `F_h + R_h` for **all four arms** (a rebalance arm earns the target pool's current reward rates — disclosed assumption). Fail-closed, scoped to initialized active rewards: unknown/unsupported reward state → disclosed exclusion or `UNCERTAIN`, never a fabricated APY; an active reward with no usable price → `REWARD_VALUATION_UNSUPPORTED` or `UNCERTAIN` — never a recommendation, never a fee-only verdict presented as complete, never WAIT. The deterministic ranking is not touched — reward presence is no longer a preference input. *Production v1:* the modeling carries over verbatim; the production rebalance work is the swap leg (DR-2/C4 territory), not a rewards retrofit.

**DR-4 — Transport.** *Verdict computation stays REST batch polling* — the verdict is a hash-frozen batch artifact over a seven-day horizon with measured freshness caps; sub-minute freshness is meaningless at that horizon and a live feed would tempt the UI to repaint numbers the hash has already frozen. WebSocket **is** included in CoinGecko Analyst access (only webhooks are not); the REST choice is a design decision, not an access constraint — wording that must never regress to the factually wrong "webhooks are excluded, therefore REST-only". *Production v1 adds WebSocket for the monitoring loop:* live price vs range bounds, range-exit alerts, verdict-flip notifications. Details: ADR-3.

## 7. Phased goals and non-goals

The judge path (§5) is untouched by everything below it. Phases add capability; the slice's non-goals stay non-goals for the build window.

### Phase 0 — Hackathon slice (mandatory gate)

- The §5 judge path end to end: one Orca fixed-fee CLMM position on mainnet-beta → deterministic candidate discovery → one complete WAIT/REBALANCE/REDUCE/EXIT verdict with paired scenarios, HODL/passive baselines and per-arm infeasibility → exactly one inspect simulation → hash-linked receipts with replay-stable `verdictHash`.
- Slice additions that do not move the judge path: **emissions modeled in-slice** — reward state from the same decode, CoinGecko-priced reward tokens, pro-rata by LP share, fees/rewards income split per arm, fail-closed on unknown reward state (DR-3/ADR-6) — corrected transport wording (DR-4/ADR-3), "not a planner, not a screener" positioning on every first screen (§3.3), and the optional devnet stretch only if Days 11–14 run ahead (DR-2).
- **World-class UI bar (binding):** the adopted design system — **shadcn/ui (new-york-v4) + Tailwind CSS v4 (`@theme inline` OKLCH tokens) + Radix UI primitives**, with Tremor Raw dashboard vocabulary — is implemented to a production-quality bar, not a minimal "just works" shell: dark-first pure-black terminal register, verdict hero with delta badge and fee/reward CategoryBar, stress matrix with per-cell delta badges, chromatically consistent per-arm small multiples, coverage Tracker strip, designed states for every typed failure (SPEC-UIUX §1a), keyboard shortcuts, and the verdict-reveal signature moment. The floor is the anti-slop rules in SPEC-FE §1 (token-only colors/fonts, transform/opacity-only motion, `:focus-visible` everywhere, reduced-motion fallbacks, WCAG AA in both modes); the ceiling is a surface a judge screenshots.
- Submission artifacts: public repo, hosted demo at **https://lpverdict.rectorspace.com** (production deploy on Vercel Pro, LABS-1; DNS via Cloudflare on rectorspace.com), ≤3:00 video, README with the track-required sections, `.env.example` (names only), 2–4 screenshots/GIFs, brand-asset set (logo, favicon set, og-image — SPEC-UIUX §1b; demo-blocking, built before demo recording), CoinGecko attribution, documented limitations.

**Slice non-goals (justified):** no other protocol, pool type or position type in the mandatory path; no new-pool discovery, token screener, copy trading, autonomous bot or strategy optimizer; no external swap or bridge dependency including Jupiter in the verdict path; no promised APY, profit target, probability of profit, tax advice or composite safety score; no lifetime PnL claim without complete deposit history; no claim that LVR is observed adverse selection or that historical scenarios predict future outcomes; no mainnet transaction, signing or broadcast in the default product; no five-position sweep, prospective 1h/24h shadow, or 30-day sensitivity test as a submission requirement.

### Phase 1 — Production v1 (next quarter)

The explicit backlog is the MVP list itself — what still makes the slice an MVP — with each item's fix:

| # | MVP limitation | Production v1 goal | Source |
|---|---|---|---|
| 1 | Orca-only, one position type | Raydium CLMM behind a protocol-agnostic CLMM adapter (the core math is protocol-neutral; position decode + fee quoting differ per venue) | C1 |
| 2 | One position per run | Wallet scan → N position cards → per-position verdicts over a shared data layer (OHLCV/anomaly cache amortizes; kernel built position-agnostic from day one so the sweep is a loop, not a rewrite) | C2 |
| 3 | Cannot execute its own recommendation | Client-side execute-the-recommended-action: wallet-adapter signing, preflight + min-output + simulation guards carried over verbatim; server-side custody stays prohibited | C3/DR-2 |
| 4 | No swap leg — rebalance weak for out-of-range positions | Swap-leg rebalancing (Jupiter or direct-pool swap) with min-output thresholds as displayed thresholds and execution allowance from real quotes, replacing the stale-return/50bps proxy | C4/C12 |
| 5 | One-shot manual runs, no monitoring | Scheduled re-verdicts + WebSocket price watch with range-exit and verdict-flip alerts; weekly "your positions, what changed" digest as the retention wedge | C6/C14/DR-4 |
| 6 | Demo preregistration instead of user positions | On-demand analysis of the user's own positions; the ranking rule survives only as the "example position" loader | C8 |
| 7 | Single horizon | User-selected horizons (1d/7d/30d) with the same complete-window discipline and per-horizon scenario caches | C7 |
| 8 | Session-only receipts | Opt-in persistent receipts (user-linked, address-derived, no PII) plus a published hit-rate page for anonymized verdict outcomes — the public accuracy ledger that converts trust into a track record | C9 |
| 9 | Since-entry PnL unavailable | Deposit/withdrawal history parsing standard, with the same missing-history fail-closed rule | C11 |
| 10 | Single provider instances | Redundant RPC providers with failover; per-user CoinGecko keys (BYO) for hosted deployment or a paid plan after 31 December; per-tenant token bucket | C13 |

(Emissions modeling is no longer on this backlog: it was promoted into the hackathon slice — Phase 0, DR-3/ADR-6 — and carries to production verbatim.)

### Phase 2 — Growth

- **Meteora DLMM** with its own bin model and honest new math — never CLMM math forced onto bins; then **vault-owned positions** (Kamino/Orca vaults) as first-class, since vault positions are how passive LPs actually hold (the slice rejects them as a rejection case; production must read them).
- **Same-pair pool-comparison follow-up verdict** — "would moving to a better pool for the same pair help?" — the honest bridge to idea #2 that keeps the verdict core free of entry-ranking rather than absorbing a planner.
- **Treasury/console tier** and **receipt API/embeds** for wallets and Orca ecosystem surfaces — the distribution answer to the trust barrier (§4 barrier 4).

### Standing non-goals (kept out, justified)

- **LVR stays diagnostic-only** (C10): it informs, it never decides. No LVR subtraction from LP value in any phase; visible only while coverage gates hold.
- **No new-pool discovery / entry ranking in the verdict core** (C15): planner territory and a different model (no existing position, no action set).
- **No custody, ever:** client-side signing means the user's wallet signs; LPVerdict never holds a key. Server-side automation of user funds stays out unless a future security review explicitly admits it.
- **No minimal-UI framing (explicit non-goal):** "it works, it's a hackathon" is rejected as a design posture. The UI is a deliberate, specified design system (SPEC-UIUX §1a, SPEC-FE §1) because judges pattern-match the product at thirty seconds and the trust product's surface *is* the trust argument — a default-styled shell would undercut the rigor the receipts carry.

## 8. Success metrics

**Correctness gates (binary, before anything else counts):**

1. Every named known-answer test passes, including live-data orientation, volume reconciliation and anomaly handling tests.
2. One independent Orca SDK comparison matches token amounts within one raw base-unit rounding tolerance and current fee quotes exactly at the protocol boundary.
3. Replay of a stored snapshot reproduces `evaluationHash` and `verdictHash` bit-identically; inspection and request-EXIT receipts hold separate hashes and never alter `verdictHash`.
4. Secret scanning finds no live credential; the no-signing/no-broadcast guarantee is test-enforced.
5. Every failure path returns its typed state — no failure ever renders as a plausible number.

**Demo/submission gates:** judge path demonstrable end to end ≤3:00 on video; a judge can run the app from the README; attribution present beside every CoinGecko-derived dataset; WCAG AA conformance on the verdict path (full keyboard path input→receipt, text alternatives for both charts, no color-only verdict state).

**Operational budgets:** typical run ≤25 CoinGecko calls (≤100 with history mode) under the 400 RPM token bucket; verdict computation completes within the bounded snapshot/freshness deadlines rather than retrying unboundedly.

**Product metrics (production phase):** weekly verdicts per active LP; verdict→action conversion once signing ships; accuracy-ledger hit rate (recommendation vs realized outcome) as the public trust record; alert-driven return rate (monitoring retention); share of verdicts delivered via embeds vs standalone.

## 9. Risks

| Risk | Class | Posture |
|---|---|---|
| Fee-only income on reward-bearing pools biases verdicts toward EXIT | Product truth | Mitigated in-slice: emissions modeled from onchain reward state, pro-rata by LP share, folded into every arm (DR-3/ADR-6). Disclosure only when reward state is unknown/unsupported; `REWARD_VALUATION_UNSUPPORTED` never becomes a recommendation. Never silently inherit. |
| Demo lands on an out-of-range single-token position → rebalance arm honestly infeasible | Demo shape | Accepted and staged: `REBALANCE_INFEASIBLE_RESIDUAL` is a first-class storyboard outcome; recommendation derives from remaining arms. |
| Field of ~49 submissions includes LP-planner clones; judge pattern-matches LPVerdict to a dashboard | Competitive | First-screen positioning in plain words ("not a planner, not a screener"), the plain sentence that the verdict comes with a tamper-evident receipt, and the hash-linked trace one click away — a dashboard shows numbers; LPVerdict shows a receipt you can open and verify. Typed-failure legend unchanged. |
| Day-1 gates fail (OHLCV lag/coverage/retention, discovery filter support, orientation reconciliation) | Data availability | Fail closed: re-target before Day 7 or run the honestly infeasible rebalance arm; `UNCERTAIN` never becomes WAIT. |
| Analyst access ends 31 December; quota exhaustion mid-run | Operational | Start/end quota telemetry, per-run call ceilings, caching, bounded pagination; no hidden assumptions about access duration. |
| Judge cannot run locally without keys/RPC | Judge path | Hosted demo is primary; README run second; keyless replay claimed only under verified fixture terms (ADR-9). |
| Chain/provider drift (program upgrade, SDK pairing changes, CoinGecko schema moves) | Protocol | Pin and assert program ID and SDK versions at boot; legacy/Kit SDK pairing re-verified as a Day-1 gate; all provider changes require scope approval. |
| Unstable pool state around snapshot/simulation | Correctness | Bounded 3-attempt/90s loops; exhaustion yields `SNAPSHOT_UNSTABLE`, never a patched verdict. |
| Stale competitive facts (submission counts, product scopes) rot the docs | Documentation | All competitive figures dated in-doc (49 as of 2026-12-04); re-verify before submission materials freeze. |
