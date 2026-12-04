# LPVerdict — Architecture Decision Records

Statuses: **Accepted** = binding for the hackathon slice; **Accepted (phased)** = binding now with a recorded production path. Every ADR names its review-source item. Superseded ADRs would be marked here; none are.

---

## ADR-1 — Single-protocol scope for the slice; phased venue expansion — Accepted (phased)

**Context.** LP capital on Solana is split across Orca, Raydium and Meteora, so a verdict tool that cannot read two of the three venues is dead on arrival as a real product. But the hackathon slice has fourteen days, and only Orca currently provides the complete, verifiable open SDK surface needed: position decode, quote, instruction construction, close/reopen examples, with fully checkable fixed-fee math (`fee_rate` in hundredths of a basis point, `protocol_fee_rate` in basis points, adaptive detection via `fee_tier_index() != tick_spacing`). Raydium CLMM is near-isomorphic mathematically but its SDK/verification story is weaker; Meteora DLMM is a different model (bins, dynamic fees); Splash/full-range removes the active-range decision the product exists to evaluate.

**Decision.** The slice accepts exactly one position type — an existing Orca Whirlpool fixed-fee CLMM position NFT on mainnet-beta — and rejects everything else with typed reasons. Production expansion is recorded, not improvised: **Raydium CLMM first**, behind a protocol-agnostic CLMM adapter (the core math in SPEC-BE §6 is already protocol-neutral; only position decode and fee quoting differ per venue); then **Meteora DLMM** with its own bin model and honest new math — never CLMM math forced onto bins; then **vault-owned positions** (Kamino/Orca vaults) as first-class, since vault positions are how passive LPs actually hold, even though the slice rejects them at import.

**Consequences.** The judge path stays narrow, verifiable and honest. The kernel must be written protocol-agnostic from day one (adapter seam at decode/quote) so the Raydium expansion is a loop over a new adapter, not a rewrite. Multi-venue verdicts remain a non-claim for the slice: no doc may imply Raydium/Meteora support. Adding any provider or position type before production is a RECTOR scope change.

## ADR-2 — Inspection-only default; client-side signing is the production path — Accepted (phased)

**Context.** The SPEC's caution "mainnet signing requires a separate security review" conflates two very different risks. Server-side key custody — the operator holding keys that move user funds — is the risk the phrase correctly fears. Client-side wallet-adapter signing is not custody at all: the user holds their keys, LPVerdict builds instructions, the user's wallet signs, and the no-live-funds guarantee simply becomes "we never see a key." The track FAQ explicitly blesses both mainnet and devnet for eligibility ("Mainnet or devnet? Either. Paper trading is fine as well.").

**Decision.** Hackathon slice: **inspection-only** default. The verdict's credibility comes from math, simulation and receipts; zero compliance risk; the 3-minute storyboard is already full. Optional devnet signing is a RECTOR-gated Day 11–14 stretch only — pursued if and only if ahead of schedule, never allowed to delay the mandatory path (DR-2). Production v1: **execute-the-recommended-action in-page via client-side wallet signing**, carrying over the slice's guards verbatim — inventory/rent preflight, minimum-output thresholds displayed, simulation before send. Server-side key custody remains prohibited; the separate-security-review requirement applies to server-side automation of user funds only and must not be used to defer the client-side execute path indefinitely.

**Consequences.** The default runtime ships with no private-key input, no signing function, no broadcast path — test-enforced (SPEC-BE §11). The demo performs exactly one inspection and request-EXIT is absent. The action gap (verdict says EXIT, user walks to Orca's UI) is a known, accepted slice limitation and the headline production-v1 feature.

## ADR-3 — REST batch verdict; WebSocket reserved for production monitoring — Accepted

**Context.** Facts first: **WebSocket IS included in CoinGecko Analyst hackathon access; webhooks are NOT.** Any document stating "webhooks are excluded, therefore this design is REST-only" is factually wrong (webhooks ≠ WebSocket) and must never regress. The real question is whether live verdict freshness needs streaming.

**Decision.** Verdict computation is **REST batch polling**. The verdict is not a stream: it is a batch artifact computed over a seven-day horizon with measured freshness caps (OHLCV lag ≤300s, source age ≤90s, two-slot RPC bound) and frozen into a hash. Sub-minute verdict freshness is meaningless at that horizon, and a live feed would tempt the UI to repaint numbers the verdict hash has already frozen — REST polling is *more honest* here, not a limitation. Production v1 keeps REST for verdict computation and adds **WebSocket for the monitoring loop**: live price vs range bounds, range-exit alerts, verdict-flip notifications — the place where streaming genuinely changes the product by bringing the tool to the user.

**Consequences.** All CoinGecko reads are server-side REST with the token bucket (400 RPM) and TTL table; no WebSocket client code exists in the slice. Docs phrase transport as a deliberate design decision with this rationale, never as an access constraint. Production monitoring design starts from this ADR rather than re-litigating polling-vs-streaming.

## ADR-4 — Interval-censored time-in-range with fail-closed UNCERTAIN — Accepted

**Context.** One-minute OHLCV gives low/high per interval, not the intra-minute path. A candle whose range straddles a position bound could have been inside or outside — high/low alone cannot decide. Two dishonest shortcuts exist: treat a straddling or missing minute as a point estimate, or drop missing minutes (which silently inflates coverage). The track lens is explicitly "are the numbers right?" — a plausible point estimate here poisons every downstream fee scenario.

**Decision.** Time-in-range is **interval-censored**: minutes entirely inside count 1, entirely outside count 0, straddling count as the interval `[0,1]`, missing minutes (not returned even with `include_empty_intervals=true`) widen uncertainty rather than being skipped or zeroed. `TIR_min`/`TIR_max` bound the truth; the primary scenario uses the midpoint, sensitivity uses the endpoints. Every data-quality failure — lag beyond the measured cap, returned coverage <90%, swap coverage <50% for robust verdicts, <80% for LVR, fewer than four complete seven-day windows, price-orientation mismatch beyond τ, unsupportable anomaly samples — produces **UNCERTAIN or a typed failure, never WAIT**. Gate failures converting to WAIT is listed as an anti-goal: failure even if technically working.

**Consequences.** Fee scenarios carry their censoring visibly (evidence drawer shows TIR level, coverage, endpoint eligibility per cell). No exact "percent of time in range" claim is ever made — these are forward scenario inputs, not position-history attribution. The missing-vs-empty candle distinction is implemented as specified: empty intervals are valid zero-volume pool state; missing intervals invalidate affected volume windows and widen TIR.

## ADR-5 — Principal-only rebalance inventory; `F_owed` carried exactly once — Accepted

**Context.** The tempting error is to count accrued fees as rebalance search inventory — they look like spendable tokens. That double-counts: the fees would then appear once inside the search's deployed value and once as the carried fee balance, manufacturing value by relabeling. Every verdict's credibility rests on a conservation test that no relabeling can break.

**Decision.** Rebalance search inventory is **principal-only**: `I_A = closeQuoteA`, `I_B = closeQuoteB` from the SDK close quote. `F_owed` is never search inventory; it appears **exactly once** in each arm's net value as `F_owed(P_h)`, revalued at each scenario price (`F_current = F_owed(P0)` is display-only). Residual, withdrawn amounts and the deployed-value objective are principal-only throughout. The CI-known conservation test: at P0 with zero future fees/costs, `NV_rebalance − NV_wait = 0`; extra wallet tokens cannot change `L'`, residual, objective or verdict; the optional declared top-up enters every arm identically as `U` and cancels from every Δ, so it cannot flip the outcome.

**Consequences.** No value can be created by changing action labels (explicit known-answer test). The receipt keeps fees separate from divergence loss. The residual cap (≤50% of principal position value) and the `0 < L' ≤ 1.05L` ε=5% assumption are disclosed design assumptions, not hidden constants.

## ADR-6 — Rewards excluded in the slice; bias disclosed; modeled in production — Accepted (phased)

**Context.** The scenario fee model excludes emissions rewards everywhere (`excludedComponents: rewards`). On many liquid Orca pools rewards are a large fraction of LP income — plausibly 30–50% on mid-tail pairs — so excluding staying-income biases the verdict **toward EXIT** on reward-bearing pools. Honest disclosure does not make a biased recommendation useful; this is the largest product-truth issue in the design, and the deterministic candidate ranking as originally written does not check reward presence, so the demo could land on a rewards pool and inherit the bias silently.

**Decision.** Slice (gate + disclosure only — the deterministic ranking is not touched): a **reward-presence probe** joins the Day-1 candidate checklist; a reward-free candidate pool is preferred; if the chosen pool carries rewards, "Rewards excluded — verdict biased toward exiting" renders **beside every action row** and the limitation is stated in the README. Production v1: **model emissions** from onchain reward state (reward rate, reward token value, LP share) folded into scenario fee income alongside swap fees, with the same fail-closed discipline — unknown reward state yields disclosed exclusion or UNCERTAIN, never a fabricated APY.

**Consequences.** The bias is either avoided (reward-free candidate) or named at the point of decision; it is never silent. `excludedComponents` lists rewards on every receipt regardless. Production modeling must not flip the other way into over-promising: reward value enters as computable onchain state, not as advertised APR.

## ADR-7 — Demo wallet resolution: third-party position, owner as presumed fee payer — Accepted

**Context.** The rebalance arm's feasibility preflight needs a SOL balance (network + priority + rent + 10% buffer), but the search itself does not: inventory is position-derived from the close quote. The question is whose balance to read. Substituting an operator fee payer for a third-party position would simulate the rebalance *as if funded* — exactly what the design forbids.

**Decision.** Default: **read-only third-party demo position, with the position owner as the presumed fee payer**, read via public `getBalance` (their token A/B balances are never read or displayed). If the owner lacks the required SOL, the arm reports `REBALANCE_INFEASIBLE_FUNDS` with the preflight reason, is removed from consideration, and the recommendation derives from WAIT/REDUCE/EXIT — a first-class storyboard outcome, never faked. The **RECTOR-owned funded wallet is the recorded alternative, never a fallback**: per the judge path it must win the same deterministic gates and ranking (candidate existence not assumed), and under the largest-liquidity rule a RECTOR-created position almost never wins a top-volume pool — a low-odds capital decision requiring real funds and separate RECTOR approval, not a workaround for a rejected candidate. A rejected deterministic candidate falls back to the *next pool in ranked order* with the reason recorded; never to a different position within the failed pool.

**Consequences.** The demo runs honestly in one of two modes and the UI shows which: owner-funded (rebalance arm runs in full) or per-arm infeasibility (recommendation from remaining arms). No code path exists that substitutes an operator balance into a third-party position's preflight.

## ADR-8 — Deterministic preregistration as anti-cherry-picking demo machinery — Accepted

**Context.** A demo judged on integrity cannot pick its example after seeing the verdict. But hard-coding one position is fragile (it can drift out of range, get closed, or fail a gate), and production users will analyze their own positions, not a preregistered one.

**Decision.** The demo candidate is selected **before any verdict** by the fully deterministic ranked-list rule: eligible fixed-fee Orca pools with CoinGecko tracking and transferable-NFT support ranked by seven-day volume descending (pool address breaks ties); within the ranked pool, the largest-liquidity non-vault, transferable, in-range position above `minDiscoveryActiveShare = 0.10%`, tie-broken by lexicographic position mint; first candidate passing all objective gates wins; a rejected candidate falls to the next pool in ranked order with the reason recorded; no outcome-based substitution exists in code. This rule is **demo machinery**: production replaces it with on-demand analysis of the user's own positions (wallet scan → per-position verdicts), and the ranking rule survives only as the "example position" loader.

**Consequences.** Whatever verdict appears — WAIT, REBALANCE, REDUCE, EXIT or UNCERTAIN — is shown. Show-the-verdict is enforced structurally: there is no code path from a computed verdict back to candidate selection. Re-running discovery on drifted chain state yields a new snapshot honestly rather than pinning a stale example.

## ADR-9 — Offline replay and fixture publication terms — Accepted

**Context.** Reproducibility is a submission gate: replay from a stored normalized snapshot must reproduce `evaluationHash`/`verdictHash` bit-identically. A keyless offline replay additionally requires publishing the normalized fixture — position/pool account data and CoinGecko-derived normalized data — which raises redistribution-terms questions (CoinGecko data terms; third-party position visibility) that are not yet verified.

**Decision.** Stored-snapshot replay (operator-hosted, `/replay/{snapshotId}`) is always claimed and demonstrated. **Keyless offline replay is claimed only if the normalized fixture is published AND its redistribution terms are verified with CoinGecko support.** Until then: only minimal normalized fixture data/hashes and a regeneration script are retained, raw CoinGecko responses are never published, the fixture stays unpublished, and the limitation is disclosed in the README ("final proof requires operator-held keys/provider access to regenerate the snapshot"). A fresh live run is always reported as a new snapshot — same verdict label for materially unchanged inputs is the only claim, never bit-identical hashes across fresh runs.

**Consequences.** No doc or video may use the phrase "keyless replay" unless ADR-9's condition is met at submission time. Fixture-terms verification is RECTOR decision item; its status is a Day-1 checklist row (SPEC-BE §9 item 9) and a stated limitation if unresolved. Unverified terms default to unpublished.

## ADR-10 — Single-key, single-provider policy for the slice — Accepted (phased)

**Context.** The slice has one operator CoinGecko Analyst key (shared account-level quota; per-key controls are Enterprise-only) and one operator-configured RPC endpoint. Production cannot live on single instances: an RPC outage or quota exhaustion takes the whole product down, and hosted multi-tenant use needs per-user key attribution.

**Decision.** Slice: **one CoinGecko key, one RPC allowlist entry, both server-side only**, with self-imposed ceilings doing the protection the platform doesn't (400 RPM token bucket below the 500 RPM cap, ≤25 calls typical run / ≤100 history mode, bounded pagination, in-flight dedup, TTL cache table). Production v1: redundant RPC providers with failover; per-user CoinGecko keys (bring-your-own) for hosted deployment or a paid plan after Analyst access ends 31 December (RECTOR decision); per-tenant token buckets. Key rotation and incident handling are the documented leak response — never mere deletion of a commit.

**Consequences.** The slice accepts single-provider downtime risk as a disclosed limitation rather than building failover in fourteen days. Quota telemetry (`GET /key`) runs at every verdict start/end so exhaustion surfaces as a typed state, not a silent degradation. No key material ever appears in URLs, browser bundles, analytics or logs.

## ADR-11 — Open RECTOR decisions and recommended defaults — Recorded

The following remain RECTOR's calls; each carries the recommended default this doc set is written against. None blocks docs baseline; all must be settled before implementation.

| # | Decision | Recommended default | Rationale anchor |
|---|---|---|---|
| 1 | Approve the LPVerdict design and its Orca-only scope before any implementation | Approve as specified | ADR-1; review found no compliance blocker |
| 2 | Inspection-only vs optional devnet signing | Inspection-only; devnet stretch only if Days 11–14 run ahead | ADR-2, DR-2 |
| 3 | Funded demo wallet: RECTOR-owned funded position wallet vs read-only third-party example | Read-only third-party position; owner as presumed fee payer; accept possible honest `REBALANCE_INFEASIBLE_FUNDS`; RECTOR wallet only if it wins the same ranking | ADR-7, DR-1 |
| 4 | Ratify economic/materiality thresholds: `maxActiveLiquidityShare=10%` (warn) / 25% (block), `SINGLE_TOKEN_RANGE_EXPOSURE` at ≥99.5% (warning-only), residual cap 50%, ε=5% liquidity growth, two-slot lag, 90s source age, OHLCV lag cap p95+60s (max 300s) | Ratify as specified | SPEC-BE §6.15 |
| 5 | Provision CoinGecko Analyst access (form closes 12 Dec 23:59 UTC) and approve post-31-Dec plan/budget | Provision now; decide paid plan only if production is approved | ADR-10; index §3.B |
| 6 | Receipt retention/privacy: session-only default vs persistent receipts | Session-only for the slice; opt-in persistence is production v1 | PRD Phase 1; ADR-10 |
| 7 | LVR diagnostic: enabled-with-coverage vs disabled | Enabled with coverage (≥80% swap coverage, ≥3 UTC days), suppressed otherwise; never in verdict math | SPEC-BE §6.9; findings C10 |
| 8 | Fixture publication and redistribution-terms verification | Keep fixture unpublished until terms verified; disclose the keyless-replay limitation | ADR-9 |
| 9 | Public demo domain, public wallet/position addresses, video publication, license, final submission content | Public domain + public addresses (operator ownership disclosed where applicable); standard open license; approve content at Day 12 freeze | Index §3.B; SPEC §17 |
