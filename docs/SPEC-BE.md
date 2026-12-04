# LPVerdict — Backend Specification (SPEC-BE)

Model identity: `lpverdict-orca-clmm-v1` · Scope: one Orca Whirlpool fixed-fee CLMM position NFT on Solana mainnet-beta.

Normative sources: the design SPEC (`long-tail-spec-lpverdict.md`, evidence date 2026-12-02) and the live-track review (2026-12-04). Sections marked **[NORMATIVE]** are acceptance criteria: implementation is correct if and only if these hold. Sections marked **[GATE]** are Day-1 preconditions that must be verified before full implementation; a gate failure before Day 7 is a re-target decision, not a workaround.

---

## 1. Stack and provider contracts

**Application stack (normative):** Next.js 15 (App Router, TypeScript strict) with route handlers on the Node runtime; `zod` schemas as the single source of truth for receipt JSON shared BE↔FE; `vitest` + `fast-check` for known-answer and property tests; `node:crypto` SHA-256 over canonical JSON for all hashes; **Turso/libSQL** for snapshot/receipt storage (serverless-safe HTTP access; file-backed SQLite is local development/tests only — the Vercel runtime has no writable filesystem); **Vercel Pro (LABS-1)** for the hosted demo (push-to-deploy from the private GitHub repo).

**Orca/Solana SDK pairing (normative):** `@solana/kit` + `@orca-so/whirlpools` (+ `@orca-so/whirlpools-core`) — the current TypeScript Kit SDKs — pinned to exact versions, with the Whirlpools program ID `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc` asserted at boot. The legacy `@orca-so/whirlpools-sdk` is the surface that pairs with `@solana/web3.js` 1.x; **[GATE]** re-verify the exact pairing against current Orca documentation on Day 1 before any other work.

**Provider dependencies:**

| Provider | Required surface | Explicitly not required |
|---|---|---|
| CoinGecko Analyst REST | `networks/solana/dexes`, specific pool data, onchain simple token price, pool OHLCV, pool trades with `include_anomalous=true`, token info, `/key` quota telemetry; trade-range endpoint optional | Webhooks, another market-data vendor, CoinGecko as decoration. (WebSocket *is* included in Analyst access; REST is the deliberate design choice — ADR-3.) |
| Solana mainnet-beta JSON-RPC at `SOLANA_RPC_URL` | `getMultipleAccounts`, `getTokenAccountsByOwner`, `getBalance`, `getSlot`/`getLatestBlockhash`, `getFeeForMessage`, `getRecentPrioritizationFees`, `simulateTransaction`; operator-side `getProgramAccounts` with documented memcmp filter for discovery; `getSignaturesForAddress`/`getTransaction` optional for deposit history only | Devnet as evidence for mainnet economics, a second chain, history-capable RPC as a mandatory dependency, any broadcast method |
| Official Orca Whirlpools SDK/core SDK | Position/pool decoding, ownership/account derivation, token/price/liquidity math, fee quotes, inventory-constrained range quotes and instruction construction | Hand-written instruction encodings, Jupiter or any swap/bridge provider, Orca REST as a substitute for RPC/SDK verification |

Adding a provider or changing the position type is a RECTOR-approved scope change, never a builder decision. Secrets: `COINGECKO_API_KEY` and `SOLANA_RPC_URL` exist only in the server environment; RPC endpoints are restricted to an operator-configured HTTPS allowlist (`SOLANA_RPC_ALLOWLIST`); arbitrary user-provided RPC URLs are never fetched server-side.

## 2. Deterministic candidate discovery and ranking **[NORMATIVE]**

Discovery runs before any verdict and is an operator-side preregistration dependency. The pipeline is fully deterministic — the same chain/market state yields the same candidate — and no outcome-based substitution is permitted at any step.

1. **Pool ranking.** List eligible Orca pools: fixed-fee protocol eligibility (adaptive-fee pools rejected — detection: current program source defines `is_initialized_with_adaptive_fee_tier()` as `fee_tier_index() != tick_spacing`), CoinGecko tracking present, transferable-NFT support. Rank by **seven-day volume descending**; ties broken by pool address (lexicographic).
2. **Position selection within the ranked pool.** Discover non-vault, transferable-NFT, in-range positions above `minDiscoveryActiveShare = 0.10%`; choose **largest liquidity**, tie-breaking by lexicographic position mint. **Vault-owned NFT positions are explicitly excluded.**
3. **Discovery mechanism.** A verified Orca discovery API, or `getProgramAccounts` with a documented memcmp filter (offset 8 for `whirlpool` in the official position layout) with verified provider support for that filter. **[GATE]** Discovery capability is verified on Day 1. Any discovery-provider change requires RECTOR approval.
4. **Objective gates per candidate.** The demo candidate is the **first candidate passing all objective gates**: fixed-fee protocol eligibility, CoinGecko tracking, transferable non-vault NFT, orientation/coverage checks (§7.1) and snapshot stability (§6.15).
5. **Fallback rule.** If the deterministic position is rejected by a gate, fall back to the **next pool in the same ranked order**, recording the rejection reason; **never select a different position within the failed pool**. If no candidate passes, report `UNCERTAIN` / no eligible candidate rather than selecting by outcome.
6. **Operator ownership.** A RECTOR-owned funded position wallet must pass the same gates and ranking and disclose operator ownership. Candidate existence is never assumed.

Excluded at import and at discovery, with typed reasons (§8.1 class (i)): non-Orca positions, adaptive-fee pools, Splash/full-range pools, vault-owned NFT positions, PositionBundles, non-transferable positions, and every non-Orca protocol (Raydium, Meteora DLMM, others).

## 3. Position import and inventory preflight **[NORMATIVE]**

1. User selects Solana mainnet-beta and connects a wallet read-only or pastes a position NFT mint.
2. LPVerdict derives the Orca position account and Whirlpool address with the official SDK; a wallet scan is only a cross-check.
3. It verifies the position token account, owner, mint, pool address and token ordering, rejecting PositionBundle, non-transferable-position, vault, adaptive-fee, Splash/full-range and non-Orca inputs with typed reasons.
4. It snapshots the Whirlpool, position, token mints and required tick arrays, recording RPC context slots (§5).
5. **Fee-payer preflight:** check only the fee payer/funder SOL balance for quoted network + priority + rent + a 10% lamport buffer. With a third-party demo position the owner is the presumed fee payer (public `getBalance`; their token A/B balances are never read or displayed). Rebalance search inventory defaults to the principal-only close quote (`I_A = closeQuoteA`, `I_B = closeQuoteB`); accrued fees (`F_owed`) are not search inventory and are carried separately exactly once in the action net values (§6.12–§6.13); any optional declared top-up is recorded separately. Failure returns `REBALANCE_INFEASIBLE_FUNDS`, never a faked rebalance.

Acceptance: a valid import returns one position, one pool, position-derived inventory, fee-payer preflight and a source manifest. Invalid inputs return a typed reason and never create a verdict.

## 4. Canonical hash specification **[NORMATIVE]**

All hashes are SHA-256 (`node:crypto`) over **canonical JSON**:

- Keys sorted lexicographically at every object level; UTF-8 encoding; no whitespace.
- Integer token amounts as raw base-unit integers or canonical integer strings; **never floats anywhere in hashed structures** — prices and derived values that are not exact integers are serialized as fixed-precision decimal strings produced by the verified decimal path.
- Fixed field set per receipt schema (§8.2); unknown/absent fields serialize as `null`, never omitted.
- The frontend never computes hashes; every hash is produced server-side and consumed as an opaque string.

Hash scope:

- `evaluationHash` — normalized pre-inspect inputs and all scenario outputs.
- `verdictHash` — `evaluationHash` scope **plus** the recommended verdict and `selectedAction`; **excludes** inspect and receipt fields.
- `inspectReceiptHash` and `requestExitReceiptHash` — separate receipts with separate hashes; neither ever mutates the stored verdict, `selectedAction` or `verdictHash`.

Acceptance: replay of the same normalized snapshot and recommended verdict reproduces `evaluationHash` and `verdictHash` bit-identically across runs and machines; a fresh live run produces new hashes and claims only the same verdict label for materially unchanged inputs.

## 5. Snapshot pipeline and consistency **[NORMATIVE]**

- `getMultipleAccounts` reads the Whirlpool, position, both mints and required tick arrays in one RPC snapshot, recording the context slot per read; chunking must preserve snapshot consistency or fail closed. **Reward accounts join the same snapshot:** the Whirlpool's `reward_infos` slots carry only the reward mint and vault *addresses*, so the **reward mint accounts** (decimals, Token-2022 extensions) and **reward vault token accounts** (balances, for the runway cap) of initialized active rewards are fetched in the same consistent snapshot, not inferred from the Whirlpool decode alone.
- Consistency loop: at most **three attempts within 90 seconds**. Position bytes must be **identical** across passes; pool/tick changes must stay within materiality tolerances (§6.15). Retryable states are internal (`STALE_RPC_RETRY` for node lag, `SNAPSHOT_CHANGED` for material drift); exhaustion returns the terminal `SNAPSHOT_UNSTABLE` with **no verdict** — never a patched result.
- Freshness gates: current position/pool/reference responses fetched within **90 seconds** (`STALE_SOURCE` otherwise); `getSlot(finalized) − accountContextSlot ≤ 2` at every read; `finalized` commitment for all economics and simulation; a `confirmed` preview is never promoted to a final verdict.
- `snapshotId`, `computedAt`, `chainSlot`, `dataAsOf` and `usdAsOf` are recorded on every snapshot.
- Before simulation, re-read the position and require **exact byte equality**; Whirlpool and tick state may differ only within the §6.15 tolerances. Re-quote and compare simulated token/fee deltas at the simulation slot; on mismatch, discard the candidate receipt and all computed values, re-snapshot and recompute the same selected action under the same ceilings.

An uninitialized tick array is not evidence of zero liquidity: use Orca's documented default/SDK handling; if required tick state cannot be established consistently, mark the run unsupported rather than substituting empty ticks.

## 6. Mathematical model **[NORMATIVE — ported from SPEC §8 verbatim-faithful]**

### 6.1 Unit conventions

- **A = base token in the calculations; B = quote token in the calculations**, following Orca token ordering, not CoinGecko display order.
- Raw integer amounts remain raw until conversion; decimals come from the mints.
- `P` is quote B per base A after decimal adjustment: `P = (sqrtPrice / 2^64)^2 × 10^(decimalsA − decimalsB)`.
- `s = √P`, `sL = √P_lower`, `sU = √P_upper`.
- Internal action values are in **B units**. USD is a separate display conversion, never silently treated as USDC.
- `slot` is chain state; `timestamp` is UTC Unix seconds. They are related but not interchangeable.
- `fee_rate` is in hundredths of a basis point; `protocol_fee_rate` is in basis points.
- Protocol-boundary calculations use exact integer math or a verified decimal-equivalent path; display rounding occurs last.

### 6.2 Position token amounts and principal value

For current liquidity `L` and clamped square-root price `s_c = clamp(s, sL, sU)`:

- Base A amount: `x = L × (1/s_c − 1/sU)`
- Quote B amount: `y = L × (s_c − sL)`
- LP principal value in B: `V_LP(P) = xP + y`

`V_LP` is an accounting valuation at the pool reference price, not guaranteed withdrawal proceeds. Only SDK-quoted token deltas and simulation results are used for execution values.

Boundary identities: at/below `P_lower`, `y=0`; at/above `P_upper`, `x=0`; at an interior price, both formulas apply. Doubling `L` doubles token amounts and active-liquidity share but must not change per-unit prices.

### 6.3 Current protocol-confirmed fees

The position stores `fee_growth_checkpoint_a/b` and `fee_owed_a/b`. LPVerdict uses SDK refresh/quote rather than reimplementing global/tick fee-growth rounding. Conceptually:

`F_A = floor(L × (feeGrowthInside_A − checkpoint_A) / 2^64) + feeOwedA_before`, and similarly for B.

Current fee value in B is `F_current = F_A × P + F_B`. This is the only current-fee number used in the decision. Pool-volume fees below are scenarios, not current claims.

Unharvested fee tokens remain exposed to scenario price: `F_owed(P_h) = F_A × P_h + F_B`. `F_current = F_owed(P0)` is only the current display; action net values use `F_owed(P_h)`.

### 6.4 Fixed LP fee fraction

- `f_pool = fee_rate / 1,000,000`
- `f_protocol_share = protocol_fee_rate / 10,000`
- `f_LP = f_pool × (1 − f_protocol_share)`

Current Orca documentation describes 87% to LPs, 12% to the DAO and 1% to the Climate Fund. The implementation uses onchain values and verifies the documented distribution during validation rather than hardcoding 87%.

### 6.5 Current active-liquidity share

`s0 = L_position / L_pool`

`L_pool` is **active liquidity at the current tick**, not total pool liquidity or TVL. If the position is out of range, its current fee-accrual share is zero regardless of the raw ratio.

Action shares must not reuse the pre-action denominator blindly. Let `L_other = L_pool_before − L_current_if_active`. After rebalancing, `L_pool_after = L_other + L'_if_active`, so `s_rebalance = L'_if_active / L_pool_after`. After reducing by liquidity fraction `r`, `L_pool_after = L_other + (1−r)L_current_if_active`, so `s_reduce = (1−r)L_current_if_active / L_pool_after`.

Historical Orca active liquidity is not available from CoinGecko's liquidity-events endpoint (Orca unsupported; the endpoint returns `400`), so `s0` is used only for current and scenario projections, never as historical share. Current fee history comes from protocol checkpoints.

### 6.6 Price-in-range as an interval

Request `include_empty_intervals=true`. An empty, zero-swap interval has `OHLC = previous close, volume = 0`; because a CLMM price changes on swaps, that is valid pool state for range classification. It is not a trade and contributes zero volume. Distinguish API forward-filled empty intervals from missing intervals: empty intervals classify normally with zero volume; missing intervals widen TIR and invalidate affected volume windows.

For each expected one-minute interval `i` with low `l_i` and high `h_i`:

- `TIR_i = 1` if `l_i ≥ P_lower` and `h_i ≤ P_upper` (entirely inside).
- `TIR_i = 0` if `h_i < P_lower` or `l_i > P_upper` (entirely outside).
- Otherwise `TIR_i ∈ [0,1]` (the path could have crossed a boundary; high/low alone cannot decide).

Let `n` be the **expected** number of minute boundaries. A returned empty interval is classified normally. A missing interval — one not returned even with `include_empty_intervals=true` — is assigned `TIR_i ∈ [0,1]`, widening uncertainty rather than being skipped or counted as zero.

- `TIR_min = count(definitely inside) / n`
- `TIR_max = count(not definitely outside) / n`
- `returnedCoverage = returned intervals (including empty) / n`
- `swapCoverage = intervals with at least one swap / n`

The primary scenario uses `(TIR_min + TIR_max)/2`; sensitivity uses both endpoints. This is interval-censored **pool-price-in-range**, not a claim that the position was inside exactly that fraction of time. These are forward scenario inputs, not position-history attribution; opening time is required only for original-deposit HODL or actual-history claims.

### 6.7 Volume scenarios, anomaly sampling and price sets

Use nonoverlapping, complete seven-day windows from minute OHLCV with `currency=token`, so price and volume are in the pool's quote token. Empty zero-swap intervals are valid zero-volume observations. Missing intervals make a window incomplete; incomplete windows are excluded from core quantiles rather than treated as zero volume.

For at least four complete windows, calculate `V_h^q` at `q ∈ {0.25,0.50,0.75}`. If fewer exist, show raw observations but do not issue a robust action verdict. The mandatory horizon is seven days; if 28-day minute retention is unavailable, use the largest complete horizon and disclose it. Never compare seven-day benefits with 24-hour costs.

For action `a`, horizon `h`, liquidity share `s_a`, time-in-range `t`, coverage `c`, and endpoint eligibility `I_a(P_h)`:

`F_h(a,q,t,c,P_h) = I_a(P_h) × V_h^q × f_LP × s_a × t × c`

`I_a(P_h) = 1` only when the scenario endpoint lies within that action's range, otherwise `0`. This deliberately zeroes fees for endpoint-outside cells: partial-period accrual after leaving range is not modeled. It can make a narrower rebalance lose to a wider wait range at boundary cells, and that risk remains visible.

- `c` models uncertainty in active-liquidity/routing coverage: baseline `c=1`, sensitivity `c=0.5`.
- `t ∈ {TIR_min, (TIR_min+TIR_max)/2, TIR_max}`, recomputed per candidate range: REBALANCE uses its proposed bounds; WAIT and REDUCE use existing bounds.
- `s_a` is the post-action current share computed from `L_other` and the action's active liquidity, held constant within a scenario rather than asserted as historical/future share.
- `q` is a historical volume scenario, **not a probability**.
- Adaptive fee scenarios are unsupported.

**Reward income is modeled, not excluded (ADR-6).** The Whirlpool account carries `reward_infos`, a **fixed 3-slot array** — each slot stores the reward **mint**, the reward **vault address**, and `emissions_per_second_x64` (a Q64.64 raw base-unit per-second rate). Slots with `mint == default` or `emissions_per_second_x64 == 0` are uninitialized/inactive and **contribute exactly 0** — they are expected pool state (every pool with fewer than three active rewards has them), never "unknown reward state". For each **initialized active reward** `i` (`mint ≠ default`):

`R_h(a,t,c,P_h) = Σ_i I_a(P_h) × s_a × t × c × min(r_emis,i × T_h, bal_i) × v_R,i`

- `r_emis,i = emissions_per_second_x64,i / 2^64 / 10^decimals_i` — human token units per second; `decimals_i` comes from the **reward mint account**, which is fetched alongside the snapshot (the Whirlpool slot stores the vault *address*, not the balance).
- `bal_i` is the reward vault token account balance in token units, also fetched in the same snapshot; the `min` caps pool-level emission at the **funded runway** before any LP share is applied — income past the runway is truncated, never extrapolated.
- `v_R,i = priceUSD(rewardMint_i) / priceUSD(mintB)` at `usdAsOf` (CoinGecko simple price); `v_R,i = 1` when `rewardMint_i == mintB`. Token-2022 reward mints are handled like any other mint, with unsupported extensions rejected by the §7.1 extension check.
- `s_a`, `t`, `c`, `I_a(P_h)` are the same share/TIR/coverage/endpoint factors as the fee formula. Scenario income per cell is `F_h + R_h`.

A hypothetical rebalance arm earns the target pool's **current reward rates** on its new range — a disclosed assumption, since future emissions are not observable. Fail-closed discipline, scoped to **initialized active rewards only**: unknown or unsupported reward state (unsupported reward-token program, undecodable reward mint) → disclosed exclusion with the typed reason in `excludedComponents` **or** UNCERTAIN — never a fabricated APY; an **active** reward with no usable price → `REWARD_VALUATION_UNSUPPORTED` (typed failure, §8.1 class (ii)) or UNCERTAIN — never a recommendation, never a fee-only verdict presented as complete, never WAIT.

**Anomaly sampling.** Sample only the most recent complete 24h with `include_anomalous=true`, at most **10 pages / 3,000 trades**, cached per UTC day. Compute `anomalyFraction = anomalousNotionalB / sampledNotionalB`. Require ≥99% of sampled trades within the corresponding candle low/high ±0.1% and sampled notional within 2% of OHLCV volume for the **actual sampled sub-window** (first to last complete minute containing sampled trades), not full 24h. Apply the anomaly adjustment only as a sensitivity range from `V_ohlc × (1 − anomalyFraction)` to `V_ohlc` — never as an exact seven-day subtraction. If pages are capped or checks fail, label coverage-limited or block affected scenarios; if the sample cannot support the range, return `ANOMALY_UNSUPPORTED`. Do not require complete seven-day trade pagination or assume OHLCV excludes anomalies.

**Scenario cells are paired by name and level:** every action is compared at the same `P_h`, volume `q`, TIR level (`min` with `min`, midpoint with midpoint, `max` with `max`), coverage `c` and cost level `k`. TIR values differ because ranges differ, but levels are never mixed to favor an action.

- **Core price set (`S_core`):** `P0`, current lower/upper bounds, `P0×0.95`, `P0×1.05`, `P0×0.85`, `P0×1.15`, `P0×0.70`, `P0×1.30`, seven-day low and seven-day high — deduplicated and sorted. Core cells use `q=0.50`, `c=1`, TIR midpoint and base cost. `min_core Δ` determines whether an action is robustly better.
- **Stress price set (`S_stress`):** the superset `S_core ∪ {best-candidate lower/upper bounds, just-outside-current bounds, just-outside-candidate bounds, 30-day extremes if available}`. Stress cells use the full cross-product of `q ∈ {0.25,0.50,0.75}`, TIR levels `{min,mid,max}`, `c ∈ {0.5,1}` and cost levels `{low,base,high}`. Proposed bounds and just-outside points stay out of core so a new range is not structurally penalized by its own zero-fee boundary cells; stress keeps those risks visible.

### 6.8 Divergence loss and baselines

Current-composition HODL at evaluation start is `x0,y0`: `V_HODL(P) = x0P + y0`.

Divergence loss at scenario price: `IL(P) = V_LP(P) − V_HODL(P)` and `IL_pct(P) = IL(P) / V_HODL(P)`.

Negative IL means underperformance versus holding, not necessarily an absolute loss from the original deposit. If complete deposit history is unavailable, the product says **current-composition HODL** and does not claim since-entry PnL. Original-deposit HODL requires actual deposit token amounts from position history.

Passive-LP baseline is a constant-product full-range position initialized with the same principal value `V0 = V_LP(P0)` and a 50/50 allocation at `P0`: `V_passive(P) = V0 × √(P/P0)`. It is shown **before fees, rewards and costs** and must equal `V0` at `P0`.

### 6.9 LVR/adverse-selection diagnostic (stretch only)

Only with sufficient swap-minute history (default `swapCoverage ≥ 80%` over seven days and at least three UTC days with data), estimate daily realized variance `σ_day²` from log returns. Otherwise suppress the diagnostic and display **LVR not included**. It is not required for the mandatory path.

For an in-range CLMM position under the diffusion approximation:

`LVR_rate = (σ_day² × P² / 2) × |dx/dP| = σ_day² × L × √P / 4`

- For a constant-product position this reduces to `σ_day² V / 8`.
- Out of range, `dx/dP = 0`, so the instantaneous in-range LVR rate is zero; there are no swap fees either.
- This is a **model-based instantaneous rate**, not observed toxic flow, realized arbitrage profit or a forecast.
- It is never subtracted again from LP value: the price-path LP value already embodies the cost of trading at stale prices.

A scenario break-even pool volume is `V_be = LVR_rate / (f_LP × s0 × t × c)`, compared with historical volume scenarios and labeled meaningless if `s0=0`, volatility coverage is inadequate or the denominator is zero.

### 6.10 Out-of-range exposure and policy meaning

For `P ≤ P_lower`: `x = L(1/sL − 1/sU)`, `y = 0`, entirely base A, zero projected swap fees while outside. For `P ≥ P_upper`: `x = 0`, `y = L(sU − sL)`, entirely quote B, zero projected swap fees while outside.

Exposure percentages are `xP/V_LP` and `y/V_LP`; a zero denominator yields `UNKNOWN`, not 0%.

- **Token-mix exposure** does not change when liquidity is decreased. REDUCE cannot cure it. EXIT removes LP range exposure but leaves wallet token exposure intact because no swap occurs.
- **Pool capital at risk** (`V_LP`) and **active-liquidity share** (`s0`) do decrease with liquidity reduction and are the only risks REDUCE may claim to mitigate.
- Test liquidity-reduction fractions `r ∈ {0.25,0.50,0.75}`. Choose the smallest tested fraction that brings `V_LP` and `s0` within policy. If none fits, EXIT is a candidate when the user allows it; otherwise the result is UNCERTAIN.
- Defaults: `maxActiveLiquidityShare = 10%` and `maxPoolValueQuote` unset. Token-mix percentages are always shown and trigger `SINGLE_TOKEN_RANGE_EXPOSURE` at ≥99.5% of either token, but there is no action cap. Only a separate request-EXIT action can remove LP range exposure; it does not change the recommendation/hash or wallet exposure.

### 6.11 Action costs

For action `a`: `C_a = N_a + Pr_a + R_nonrefundable,a + E_a + D_a`

- `N_a`: network fee in B from `getFeeForMessage`, converted using the current SOL/B reference.
- `Pr_a`: priority fee = `unitsConsumed × prioritizationFee(micro-lamports/CU) / 1,000,000`, converted to B. p50/p95 samples are scenarios, not quotes.
- `R_nonrefundable,a`: nonrecoverable rent and initialization costs. Upfront and refundable rent are displayed separately and included in liquidity-required, not hidden in economic cost.
- `E_a`: execution allowance in B:
  - **REDUCE and EXIT:** `E_a = 0`. Minimum-output/slippage thresholds are displayed separately and are not booked as a cost.
  - **REBALANCE:** central `E = V_a × max(r_stale, 50bps/10,000)`, with allowance range **0 to 2E**. `V_a` is the quote-token principal affected by the rebalance; `r_stale` is the empirical p95 absolute one-minute adverse return; 50bps is the default protocol liquidity slippage tolerance. This is an allowance range, not a certain cost; `max()` avoids double-counting market movement and minimum-output protection.
- `D_a`: rebalance downtime allowance = projected fee rate × measured slot-time × scenario slot gap. One-slot and two-slot scenarios are shown; if atomic composition is unsupported, the two-slot case applies. REDUCE and EXIT have `D_a=0`.

WAIT has `C_wait = 0`. Network, priority and rent costs are one-off and are not divided by horizon; only fee projections and downtime use the selected horizon.

### 6.12 Inventory-constrained REBALANCE search

REBALANCE is a **mix-and-match range search using only position-derived inventory**, never an external wallet-balance search and never a token swap.

1. Compute the SDK quote for closing/collecting the current position. **Principal-only search inventory** is `I_A = closeQuoteA` and `I_B = closeQuoteB`. `F_owed` is not part of search inventory and is carried exactly once as a separate current-value component in `NV_wait` and `NV_rebalance`.
2. Preserve the current multiplicative range width `R = P_upper/P_lower`.
3. Evaluate a deterministic center grid `C_j = P0 × (1 + 0.005j)`, `j ∈ {−4,…,4}`. Desired bounds are `C_j/√R` and `C_j×√R`; round the lower tick down and upper tick up to valid tick spacing and display exact realized ticks.
4. For each candidate, use official Orca SDK liquidity quotes to allocate only `I_A/I_B`. Compute `L'`, deployed token amounts, residual tokens, upfront rent and fee-payer requirement.
5. Require `0 < L' ≤ 1.05L` (ε=5%, a disclosed design assumption) and `residualValue ≤ 50%` of principal position value `V_LP(P0)`. Search inventory is principal-only close-quote; accrued fees are carried separately once (§6.13 receipt discipline), not as search inventory. Residual, deployed-value objective and withdrawn amounts are principal-only; no current fee is counted twice. Among feasible candidates, maximize deployed value `x'P0 + y'`; break ties by smallest `|j|`, then lower tick index.
6. Report the best candidate, residual, rent, cost reason and `F_owed` separately. If no candidate fits, mark the arm `REBALANCE_INFEASIBLE_RESIDUAL` with the best attempted residual/cost reason and evaluate the remaining arms.

Optional declared top-up `T_A/T_B` is not used in the default range search. It is included identically as `U = T_A P_h + T_B` in WAIT and every other arm's total portfolio value, so it cannot change their relative advantage or flip the verdict. No second position or external swap provider is introduced.

### 6.13 Action net values at horizon

For scenario price `P_h`, volume `q`, time-in-range `t`, coverage `c` and cost scenario `k`, with `U = T_A P_h + T_B` (optional declared top-up, included identically in every arm and never used in the default rebalance search):

- `NV_wait = V_LP(P_h; L, bounds) + F_owed(P_h) + F_h(wait) + R_h(wait) + U − 0`
- `NV_rebalance = V_LP(P_h; L', bounds') + residual_x P_h + residual_y + F_owed(P_h) + F_h(rebalance) + R_h(rebalance) + U − C_rebalance`
- `NV_reduce = V_LP(P_h; L_remaining, bounds) + withdrawn_x P_h + withdrawn_y + F_owed(P_h) + F_h(reduce) + R_h(reduce) + U − C_reduce`
- `NV_exit = withdrawn_x P_h + withdrawn_y + F_owed(P_h) + U − C_exit`

`L'`, residual and withdrawn amounts come from Orca SDK quotes and inspection simulation, not proportional approximations. `U` cancels when computing every action's advantage over WAIT, so top-up cannot flip the verdict. Fees are kept separate from IL in the receipt.

Principal-only residual and `withdrawn_*` are used throughout. `F_owed(P_h)` appears **exactly once** in each of WAIT, REBALANCE, REDUCE and EXIT, never inside `closeQuote`, residual or withdrawn principal.

### 6.14 Verdict rule and precedence

For each action and paired scenario cell `z`: `Δ_a(z) = NV_a(z) − NV_wait(z)`.

- **REBALANCE (robust):** `min_core Δ_rebalance > 0` **and no negative stress cell**, with feasible inventory/rent preflight, no `ACTIVE_SHARE_UNSUPPORTED`, and no higher-precedence policy action. Inspection is an annotation and does not change this verdict or its hash.
- **REBALANCE (conditional):** `min_core Δ_rebalance > 0` **and at least one negative stress cell**, with the same feasibility and precedence checks. Display failing cells; do not call it robust.
- **REBALANCE_INFEASIBLE_FUNDS / REBALANCE_INFEASIBLE_RESIDUAL:** per-arm reasons, not top-level verdicts. The arm is removed and the recommendation is derived from WAIT/REDUCE/EXIT. Report best attempted residual/cost reason.
- **REDUCE (risk-driven):** the smallest tested fraction that brings pool capital and active-liquidity share within policy. It is not a token-mix fix or a return-optimization claim.
- **EXIT (policy-driven):** a user-defined pool-capital/liquidity breach where no tested REDUCE fraction fits, or the user explicitly allows full exit. Requesting EXIT remains a separate hash-neutral action receipt and does not change the recommendation. A pool/data-integrity failure instead produces no verdict and never auto-triggers EXIT.
- **WAIT:** no policy override, every candidate is no better than waiting in every core scenario, and no policy breach requires action.
- **Other eligible actions:** pass scenario/policy eligibility but have no inspection/validation claim. They are not robust, conditional or recommended, and their validation metadata does not alter `verdictHash`.
- **UNCERTAIN — no action recommended:** core signs are mixed or required evidence is incomplete inside an otherwise valid run. A data/coverage/orientation gate failure is not an UNCERTAIN verdict: it is a typed failure with no verdict (§8.1 class (ii), including `SNAPSHOT_UNSTABLE`, handled by the bounded snapshot loop) — typed failure or UNCERTAIN, never a recommendation, never WAIT.

Precedence: **data-integrity failure (no verdict) → policy-driven EXIT/REDUCE → REBALANCE → WAIT/UNCERTAIN.** Requesting EXIT is outside the recommendation state machine and never changes `verdictHash`.

**Inspection selection (deterministic):** choose the best eligible non-WAIT arm by the same precedence (policy-driven EXIT/REDUCE, then robust REBALANCE, then conditional REBALANCE). If no eligible non-WAIT arm exists, inspect EXIT as **INSPECT_EXIT**, explicitly labeled as inspection and never a recommendation. The demo uses this rule.

No composite score, expected probability, arbitrary weighting or "best APY" ranking is permitted.

### 6.15 Fail-closed thresholds and typed outcomes **[NORMATIVE table]**

| Check | Default threshold | Failure outcome |
|---|---|---|
| RPC node lag | At each read, `getSlot(finalized) − accountContextSlot ≤ 2` | Retryable `STALE_RPC_RETRY` inside the same three-attempt/90-second loop; final `SNAPSHOT_UNSTABLE` if exhausted |
| Position discovery capability | Verified Orca discovery API, or `getProgramAccounts` with documented memcmp filter (offset 8 for `whirlpool`) and provider support; vault-owned NFT positions explicitly excluded | `DISCOVERY_UNSUPPORTED`; UNCERTAIN/no eligible candidate. Rejected deterministic position falls back to the next pool in ranked order with the reason recorded; never a different position in that failed pool. Provider change requires RECTOR approval |
| Snapshot stability | At most three attempts within 90 seconds; position bytes identical; pool/tick changes within materiality tolerances | Retryable `SNAPSHOT_CHANGED`, then final `SNAPSHOT_UNSTABLE`; no verdict |
| Pool-price materiality | `\|Δln P\| ≤ 10bps` between passes | Excess is `SNAPSHOT_CHANGED` and requires recompute |
| Other-liquidity materiality | `\|L_other_after − L_other_before\| / L_other_before ≤ 2%` | Excess is `SNAPSHOT_CHANGED` and requires recompute |
| Fee-checkpoint materiality | Relative change in pool fee-growth globals ≤1%; position checkpoints must be byte-identical. Zero-to-nonzero or nonzero-to-zero is material unless both values are zero | Excess is `SNAPSHOT_CHANGED` and requires recompute |
| Current source age | Current position/pool/reference responses fetched within 90 seconds | `STALE_SOURCE`; no verdict |
| Minute-OHLCV lag | Day-1 measured p95 lag over at least 30 one-minute samples +60 seconds, capped at 300 seconds; latest completed candle must be within that cap | `DATA_COVERAGE_INSUFFICIENT` — typed failure or UNCERTAIN, never a recommendation, never WAIT |
| Returned interval coverage | At least 90% for a robust verdict; missing minutes widen TIR | `INSUFFICIENT_HISTORY` — typed failure or UNCERTAIN, never a recommendation, never WAIT |
| Swap-minute coverage | At least 50% for a robust verdict; at least 80% for optional LVR | Limited/no robust action, or LVR suppressed — typed failure or UNCERTAIN, never a recommendation, never WAIT |
| Complete nonoverlapping windows | At least four fully complete seven-day windows for core scenarios; partial windows are stress-only | Raw/partial observations only — typed failure or UNCERTAIN, never a recommendation, never WAIT |
| Active-liquidity share | Above 10% warns; above 25% blocks rebalance because share-driven fee projection is unreliable | `ACTIVE_SHARE_WARNING` or `ACTIVE_SHARE_UNSUPPORTED`; REDUCE remains evaluable |
| Anomalous trade handling | Sample the most recent complete 24h with at most 10 pages/3,000 trades, cached per UTC day; require ≥99% of sampled trades within candle range and sampled notional within 2% of OHLCV for the actual sampled sub-window; apply sampled anomaly adjustment only as a sensitivity range | `ANOMALY_UNSUPPORTED` or coverage-limited sensitivity; UNCERTAIN when evidence is insufficient — typed failure or UNCERTAIN, never a recommendation, never WAIT |
| Candle-versus-now tolerance | `τ = max(2 × r_1m_p95, (lagCapSeconds/60) × 1bp)` from measured one-minute volatility and allowed lag — not a fixed 1%; latest completed candle close vs current Orca `sqrt_price` | `POOL_PRICE_MISMATCH`; affected scenarios blocked, UNCERTAIN |

Opening time is not a fail-closed requirement for current-composition scenarios; it is required only for original-deposit HODL and claims about actual position history.

## 7. CoinGecko evidence adapter

### 7.1 Live orientation, unit and anomaly checks **[NORMATIVE]**

- Confirm `dex.id = orca`, pool address and both token mints match CoinGecko. Map `meta.base/quote` to Orca A/B **by mint address and decimals**, never by symbol or display order.
- Validate pool fee rate, protocol fee share, tick spacing, liquidity, sqrt-price and current tick from chain state; reject unsupported token extensions.
- Candle-versus-now check only: compare current Orca `sqrt_price` with the **latest completed** CoinGecko OHLCV close, never a historical same-minute Orca price; tolerance τ per §6.15.
- Per-trade price check: when input is A, `priceBperA = (toRawB/fromRawA) × 10^(decimalsA−decimalsB)`; when input is B, `priceBperA = (fromRawB/toRawA) × 10^(decimalsA−decimalsB)`. Require ≥99% of sampled trades within the candle low/high ±0.1%; a lower ratio blocks affected scenarios.
- Per-trade notional check: reconcile the capped sample against OHLCV `currency=token` volume for the actual sampled sub-window (§6.7); mismatch >2% labels coverage-limited or blocks affected scenarios.
- Denomination or orientation that cannot be verified blocks the affected scenarios and returns UNCERTAIN rather than guessing. Long-tail pools are used only to verify this UNCERTAIN behavior outside the mandatory judge path; the judge example remains a liquid top Orca pool.

### 7.2 Caching, rate limits and budget

Application TTLs (choices, not claims about CoinGecko internals):

| Data | Default cache behavior |
|---|---|
| Network/DEX metadata | 24 hours |
| Completed historical OHLCV candles | 24 hours; incomplete current candle is not cached as history |
| Current pool/token reference prices | 15 seconds, with `fetchedAt` preserved |
| Current pool composition | 15 seconds |
| Recent pool trades | 10 seconds with cursor integrity; bounded 24h reconciliation sample cached per UTC day, max 10 pages/3,000 trades |
| RPC current position/pool state | 5 seconds for display; never reused across a changed context slot for a new verdict |
| Fee/priority estimates | 10 seconds and tied to message/context |

- In-flight deduplication by full endpoint and normalized parameters.
- Token-bucket ceiling **400 RPM** (headroom below the 500 RPM Analyst cap); maximum four concurrent CoinGecko requests.
- Typical seven-day run budget: **≤25 calls**; larger complete-horizon mode: **≤100 calls** including the bounded 10-page trade sample, pagination, retries and quota checks. **No complete seven-day trade pagination is permitted.**
- Retry only transient network errors, 408, 429 and 5xx. Honor `Retry-After` when present; otherwise capped exponential backoff with jitter. **Never retry 400/401/403.**
- Content mismatch and `STALE_RPC_RETRY` are not HTTP errors: they trigger the bounded re-snapshot-and-recompute loop, never exponential backoff or value patching. All attempts share per-run call/page ceilings and the 90-second deadline.
- An expired cursor restarts pagination without silently treating a partial page as complete; an unusable cursor surfaces the typed `CURSOR_FAILURE` state.
- Quota checks at run start/end via `GET /key`; hard per-run call and page ceilings stop runaway history reconstruction.

### 7.3 Data-quality controls

Schema validation, base58 address validation, mint ordering, decimals and token-extension checks; duplicate trade ID detection, nonmonotonic blocks, overlapping candles, repeated timestamps and missing expected bars; anomalies requested explicitly (`include_anomalous=true`) and their fraction computed — never assuming OHLCV excludes them; freshness checks covering RPC context slot, source fetch time, pool-price agreement and measured OHLCV lag; token metadata sanitized as untrusted text (external images/links never executable). Every result includes `excludedComponents` — MEV not captured by LVR, historical active-liquidity changes, taxes and protocol exploits — plus a per-reward **modeling state** (`modeled` / `excluded` with the typed reason). Rewards appear under `excluded` only when reward state is unknown or unsupported (ADR-6), never by default.

## 8. API contract (BE↔FE) **[NORMATIVE]**

All request/response bodies are zod-validated; the schemas are the single source of truth shared with the frontend. The client is render-only: it never computes verdicts, hashes or scenario math.

| Endpoint | Contract |
|---|---|
| `POST /api/verdict` | Body `{ positionMint }`. Returns `200` + `VerdictReceipt` **or** `200` + `TypedFailure`. Verdict outcomes — including `UNCERTAIN` — are 200 with an outcome enum; transport-level problems are 4xx/5xx. |
| `POST /api/inspect` | Body `{ snapshotId, action }`. Returns `InspectReceipt`. Never mutates the stored verdict, `selectedAction` or `verdictHash`. Enforces the one-inspection-per-run rule server-side; a second inspect request on the same run is rejected as a typed error. |
| `GET /api/verdict/{snapshotId}` | Stored-receipt replay (hash-stability demonstration). |
| `GET /api/evidence/{snapshotId}` | Source manifest: slots, timestamps, cursors, endpoint ledger, attribution metadata. Contains no API key or RPC secret. |

### 8.1 Response taxonomy — three classes

Every response state is zod-validated and belongs to exactly one class:

**(i) Import rejections** — typed F-01 reasons, returned as `200` with a rejection enum, never a verdict: non-Orca position, adaptive-fee pool, Splash/full-range pool, vault-owned NFT position, PositionBundle, non-transferable position, unsupported token extension, owner mismatch, and every non-Orca protocol input (DLMM, Raydium, Meteora, others).

**(ii) Terminal gate failures** — produce **no verdict**; returned as `200` + `TypedFailure`: `SNAPSHOT_UNSTABLE`, `STALE_SOURCE`, `DATA_COVERAGE_INSUFFICIENT`, `INSUFFICIENT_HISTORY`, `ANOMALY_UNSUPPORTED`, `DISCOVERY_UNSUPPORTED`, `POOL_PRICE_MISMATCH`, `CURSOR_FAILURE`, `REWARD_VALUATION_UNSUPPORTED`. `STALE_RPC_RETRY` stays **internal-only** — it is a re-snapshot loop state; the API surfaces only its exhaustion outcome (`SNAPSHOT_UNSTABLE`). `SNAPSHOT_CHANGED` is likewise internal to the loop.

**(iii) Normal `VerdictReceipt`s** — including the `UNCERTAIN` outcome — carry per-arm reasons (`REBALANCE_INFEASIBLE_FUNDS`, `REBALANCE_INFEASIBLE_RESIDUAL`) and receipt warnings (`ACTIVE_SHARE_WARNING`, `ACTIVE_SHARE_UNSUPPORTED`, `SINGLE_TOKEN_RANGE_EXPOSURE`) **as fields**. Per §6.14 these are per-arm states inside a receipt, never top-level failures and never app-level error screens.

### 8.2 Receipt schema (fixed field set)

`VerdictReceipt`: `snapshotId`, `computedAt`, `chainSlot`, `dataAsOf`, `usdAsOf`, `modelVersion`, normalized inputs (position, pool, mints, decimals, ticks, liquidity, fee fields), source manifest reference, current economics (token amounts, fees owed, principal/total value, exposure, active share, baselines, inventory, optional declared top-up, per-reward modeling state — mint, emission rate, vault balance, valuation price and source), scenario cells (each with price, horizon, volume scenario, TIR level, coverage, endpoint eligibility, cost scenario, fee income, reward income), action comparison (per arm: net values, Δ cells, costs with components, feasibility state), per-arm reasons and warnings, `selectedAction`, recommended verdict with confidence category (`robust` / `conditional` / `not supportable`), `excludedComponents`, `evaluationHash`, `verdictHash`. Separate receipts: `InspectReceipt` (with `inspectReceiptHash`) and the request-EXIT receipt (with `requestExitReceiptHash`). No field set changes without a `modelVersion` bump.

## 9. Day-1 gate checklist **[GATE]**

Executable preflight, run before economics work; a failure before Day 7 is a re-target decision per the program index:

1. Candidate fixed-fee Orca pool with CoinGecko tracking and a transferable non-vault NFT position above `minDiscoveryActiveShare = 0.10%` exists and is discoverable.
2. Minute-OHLCV p95 lag (≥30 one-minute samples) within cap (measured p95 + 60s, capped 300s); swap-minute coverage ≥50%; ≥28-day retention, or the largest complete horizon is measured and disclosed.
3. OHLCV orientation (mint/decimals mapping) and sampled-notional reconciliation (≥99% trade validity, ≤2% notional mismatch on the actual sampled sub-window) pass on the candidate pool.
4. `getProgramAccounts` memcmp filter provider support verified (offset 8 for `whirlpool`, vault exclusion); Orca discovery API alternative verified otherwise.
5. RPC tolerances: `getMultipleAccounts` snapshot consistency, two-slot lag bound, `getFeeForMessage`, `getRecentPrioritizationFees`, `simulateTransaction` flags all behave as specified.
6. **Reward-state decode verification** on the candidate pool: `reward_infos` decode succeeds; **initialized active rewards** (`mint ≠ default`, `emissions_per_second_x64 > 0`) are enumerated — uninitialized or zero-emission slots are expected pool state and contribute zero, never a failure. For each active reward: reward mint account fetched (decimals, extension support), reward vault token account fetched (balance for the runway cap), CoinGecko simple price available; **measured emission-rate sanity** — `emissions_per_second_x64 / 2^64` (raw units) × price × seven-day horizon is nonzero and not grossly out of line with pool principal value (flagged for review, never clamped). An unsupported reward-token program or unpriceable active reward is recorded and arms the disclosed-exclusion / `REWARD_VALUATION_UNSUPPORTED` path (ADR-6). Reward presence is **not** a ranking or preference input — the deterministic ranking (§2) is untouched, and a reward-free pool (all slots uninitialized) passes this gate cleanly.
7. SDK pairing verified: current Kit pairing (`@solana/kit` + `@orca-so/whirlpools`) or the legacy pairing (`@orca-so/whirlpools-sdk` + `@solana/web3.js` 1.x), with the program ID asserted.
8. Judge-key needs and Analyst quota confirmed (`GET /key`); optional funded position wallet decision recorded (DR-1).
9. Fixture-terms status recorded: published-and-verified, or unpublished with the keyless-replay limitation disclosed (ADR-9).

## 10. Test strategy **[NORMATIVE CI gates]**

### 10.1 Known-answer mathematical and live-data tests

Every row is a CI gate; live-data rows run offline in fixture mode against the stored normalized snapshot.

| Test | Expected result |
|---|---|
| CLMM center/boundary amounts | Center produces expected balanced amounts; lower bound yields zero B; upper bound yields zero A; outside remains single-token |
| Liquidity scaling | Doubling liquidity doubles amounts and share but never changes price or IL percentage |
| Inventory-constrained range search | Candidates use principal-only `closeQuote`, `0<L'≤1.05L`, residual ≤50% of principal position value, principal-only residual/objective; extra wallet tokens cannot affect feasibility or verdict |
| Rebalance inventory conservation | At P0 with zero future fees, rewards and costs, `NV_rebalance − NV_wait = 0`; `F_owed` carried exactly once and absent from search/residual/withdrawn principal; optional declared top-up appears identically in every arm and cancels from Δ |
| Post-action liquidity share | Closing/reopening or reducing updates both numerator and denominator so own liquidity is not double-counted or omitted |
| Constant-product IL | `2√r/(1+r) − 1` matches known values at r=0.25, 0.5, 1, 2, 4 |
| Passive baseline | Value equals `V0` at `P0` and follows `V0√(P/P0)` thereafter |
| Tick/sqrt-price conversion | Q64.64 and decimal-adjusted prices round-trip against Orca formulas and independent SDK values |
| Decimal normalization | Six-, eight- and nine-decimal fixtures produce the same economic value with correct raw-unit differences |
| Fee distribution | Fixed fee and protocol-share calculations produce the documented 87% LP share when protocol fields encode it |
| Fee-token exposure | Base-denominated fees revalued at each scenario price; `F_current` equals `F_owed(P0)` only at current price |
| Out-of-range fees | Both below- and above-range positions project zero swap fees while outside |
| Endpoint-outside fees | A scenario ending outside that action's range has zero projected fees **and zero projected reward income** even if its TIR interval is nonzero |
| Reward pro-rata attribution | Doubling the position's active-liquidity share doubles projected reward income; a zero emission rate or an uninitialized `reward_infos` slot yields zero, never a fabricated default |
| Reward runway cap | Pool-level emission over the horizon is capped at the reward vault balance before the LP share is applied; income past the funded runway is truncated, never extrapolated |
| Reward token valuation | `v_R,i = priceUSD(rewardMint_i)/priceUSD(mintB)` at the recorded `usdAsOf`; `v_R = 1` for a reward minted in the quote token; an unavailable price yields `REWARD_VALUATION_UNSUPPORTED` or UNCERTAIN, never a number |
| Reward fail-closed | Unknown/unsupported reward state produces disclosed exclusion in `excludedComponents` with the typed reason, or UNCERTAIN — never WAIT, never an invented APY |
| Reward income split | Every arm's scenario income reconciles as `F_h + R_h` with the rendered fees/rewards lines; EXIT projects no future income of either kind |
| Empty versus missing intervals | Zero-swap intervals classify normally with zero volume; missing intervals widen TIR and invalidate affected volume windows |
| Time-in-range censoring | Inside, outside and straddling bars return 1, 0 and [0,1] respectively; interval never becomes a false exact point |
| Candidate range intervals | Rebalance recomputes time-in-range for proposed bounds instead of inheriting the old range's interval |
| LVR constant-product special case | Formula reduces to `σ²V/8`; zero volatility and out-of-range cases produce zero |
| LVR finite-difference check | Numerical `dx/dP` agrees with the analytic derivative within declared numerical tolerance |
| No double-counted LVR | A price-path LP valuation never has LVR subtracted again |
| Conservation | Before-cost wait/reduce/exit token and value totals reconcile after every action; no value is created by changing action labels |
| Exit at unchanged price | With zero future fees and costs, exit value equals current total value; no price improvement appears |
| Cost overlap and zero allowances | REDUCE/EXIT have `E=0`; REBALANCE uses central `E=V×max(r_stale,50bps)` with range 0…2E and no double-counting |
| Verdict dominance | All core cells positive with no negative stress cell → robust; core positive with some negative stress cells → conditional; mixed core cells → UNCERTAIN; all core cells nonpositive with no override → WAIT |
| Scenario pairing | Core and stress cells use the same price/volume/TIR-level/coverage/cost for every action; TIR minima and maxima are never compared across levels |
| Replay versus fresh run | Stored-snapshot replay reproduces `evaluationHash` and `verdictHash`; inspection/request-EXIT receipts have separate hashes and do not alter `verdictHash` |
| Risk-driven reduction | A policy breach can justify the smallest sufficient reduction without becoming a profit claim |
| Exposure-policy reduction | REDUCE lowers pool capital and active-liquidity share but never claims to change token mix or wallet exposure; no sufficient fraction yields EXIT/UNCERTAIN rather than a false cure |
| Opening-time boundary | Unknown opening time permits current-composition scenarios but blocks original-deposit HODL and actual-history claims |
| Live OHLCV price vs Orca sqrt_price | Latest completed candle vs current Orca state agrees within measured tolerance τ; larger mismatch blocks affected scenarios |
| Live meta.base/quote vs Orca A/B | Mint addresses and decimals match exactly or are remapped by mint; symbols never determine orientation |
| Live trade volume vs OHLCV volume | Sampled notional in B agrees within 2% of OHLCV volume for the actual sampled sub-window; incomplete/mismatched samples are coverage-limited or block affected scenarios |
| Live anomaly handling | `include_anomalous=true` computes the sampled anomaly fraction; ≥99% of sampled trades validate and sampled notional reconciles within 2%; anomaly adjustment is only a sensitivity range |

Property-based tests (`fast-check`) cover the invariants the known-answer table states: conservation under random inventories, verdict dominance under randomized cells, pairing discipline, hash stability under key reordering, and single-token boundary behavior.

### 10.2 Independent Orca SDK comparison (submission requirement)

At least one independent comparison is mandatory on the demo position, run as a CI-checkable harness:

- Position token amounts vs Orca SDK liquidity/token-amount utilities at center, both bounds, and both out-of-range states where fixtures permit — match within **one raw base-unit rounding tolerance**.
- Tick/sqrt-price conversions and liquidity quotes vs `@orca-so/whirlpools-core` (or the equivalent current core SDK).
- Current fee checkpoints and fee quotes vs `harvestPosition`/current fee quote — match exactly at the protocol boundary; never compared with pool-volume approximations.
- Decrease/rebalance/exit token deltas and fee quotes vs SDK and inspection simulation logs.
- Whirlpools program ID `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc` and deployment verified against the pinned official SDK/IDL.
- No instruction is ever built from untrusted user-supplied bytes; protocol-derived instructions only.
- Adaptive detection cross-checked against `fee_tier_index != tick_spacing`.

### 10.3 Sensitivity analysis

Vary one dimension at a time and show its effect on paired core and stress cells: price endpoints including exact bounds and just-outside cases; volume quantiles with/without anomalous trades; `TIR_min`/mid/`TIR_max`; coverage `c=0.5` vs `c=1`; one-minute volatility and insufficient-coverage suppression; priority p50/p95; slippage tolerance and stale-price allowance; one-slot/two-slot downtime; seven-day vs largest complete horizon. **No arbitrary overall confidence percentage is calculated**; verdict confidence is categorical: robust, conditional, or not supportable.

### 10.4 Post-submission validation (explicitly not submission blockers)

Five-position sweeps (in-range/below/above, stable/volatile pairs); prospective 1h/24h shadow comparisons; 30-day sensitivity and extended coverage; advanced LVR models and break-even volume. These must not delay the narrow submission; if performed later, mismatches and failures are published without cherry-picking or profitability claims.

## 11. Security **[NORMATIVE]**

**Inspection-only invariant.** The default runtime has no private-key input, no signing function and no `sendTransaction`/`sendRawTransaction` path — enforced by test: no broadcast-capable call site exists to reach. Only Orca instruction/quote APIs are used; any SDK `sendTx` callback is neither invoked nor wired into the runtime. The wallet supplies only a public address. Inspection does not prove landing, MEV protection or profitability, and the UI must say so. No position NFT is ever transferred or burned. Optional devnet signing is outside the default MVP, RECTOR-gated (ADR-2), and would use a fresh test position, client-side signing and a separate deployment configuration; mainnet signing requires a separate security review (server-side automation) — client-side signing is the production path (ADR-2), not a hackathon item.

**Input security.** Arbitrary transaction bytes and arbitrary RPC URLs are rejected; token metadata is untrusted content (sanitized; external images/links never rendered executable); rejections carry typed reasons.

**Simulation risk.** `replaceRecentBlockhash` changes the transaction; results are tied to a context slot. Exact position-byte mismatch discards the attempt; pool/tick changes beyond materiality trigger the bounded re-snapshot/recompute loop (three attempts/90s); exhaustion returns `SNAPSHOT_UNSTABLE`, never a patched verdict.

**Risk disclosures carried in-product.** Protocol risk (Whirlpool program, token program, Token-2022 extensions, pool configuration can fail or change — versions pinned and recorded); market risk (price, liquidity, volume, volatility, rewards can change faster than the model); model risk (historical volume, current share, interval-censored range state and GBM-based LVR are incomplete descriptions of the future); data risk (outages, rate limits, stale prices, missing history can invalidate a verdict). Financial disclaimer is mandatory and visible, but is not a substitute for correct math or risk controls.

**Secrets and privacy.** API-key header only — key material never in URLs, browser bundles, analytics or logs; logs redact authorization headers and query secrets; a leak triggers key rotation and incident handling, not deletion of one commit. Public wallet addresses are treated as potentially sensitive; default retention is session-local; durable receipts require explicit user choice. No advertising/analytics resale, no background wallet indexing, no persistent receipt without explicit consent.
