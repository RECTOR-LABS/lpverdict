# LPVerdict Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the LPVerdict judge path end to end — one Orca Whirlpool fixed-fee CLMM position NFT on mainnet-beta in, one deterministic WAIT/REBALANCE/REDUCE/EXIT verdict with emissions rewards modeled, all-in costs, baselines, interval-censored uncertainty and hash-linked receipts out, plus one inspection simulation — deployed at https://lpverdict.rectorspace.com.

**Architecture:** A Next.js 15 App Router app whose route handlers (Node runtime) orchestrate a fail-closed pipeline — deterministic discovery → import/preflight → one consistent RPC snapshot → CoinGecko market data → economics kernel → paired scenario cells → verdict → single inspection — persisting snapshots/receipts in Turso (file-backed SQLite locally/tests). The economics kernel (`src/econ/*`) is a pure, protocol-agnostic function layer with an adapter seam at decode/quote; SDK quotes are reached only through `src/providers/orca-quotes.ts`; the React client is render-only over zod-validated receipts; every hash is server-side canonical-JSON SHA-256. Gate tooling lives under `scripts/gates/` and never in product code.

**Tech Stack:** Next.js 15 (App Router, TypeScript strict) · zod (shared BE↔FE schemas) · `@solana/kit` + `@orca-so/whirlpools` + `@orca-so/whirlpools-core` + `@orca-so/whirlpools-client` (pairing verified at G7, exact versions pinned as a G7 output) · CoinGecko Analyst onchain REST · `@libsql/client` over Turso (prod) / file SQLite (local, tests) · vitest + fast-check (unit/property) + Testing Library (jsdom) for component tests · shadcn/ui new-york-v4 (Radix base) + Tailwind CSS v4 (`@theme inline` OKLCH) + Tremor Raw (vendored, Apache-2.0 headers) + Recharts in `ChartContainer` · pnpm 9.15.9 · Node 26 · Playwright (axe + keyboard walkthrough + demo shots).

**Spec:** `docs/SPEC-BE.md` (normative math §6, canonical hash §4, API §8, gates §9, CI test gates §10, security §11), `docs/PRD.md` §5 (judge path — verbatim-frozen), `docs/SPEC-FE.md`, `docs/SPEC-UIUX.md`, `docs/DESIGN-ADR.md`. The plan argues from these; executors read both.

## Slate sequencing

Four lanes run in parallel, one per repo, strictly sequential inside a lane. One shared CoinGecko Analyst key (500 RPM cap, 500k calls, valid to 31 Dec 2026) serves all four tracks: this lane self-limits to its 400 RPM token bucket and its gate scripts serialize their own calls, so lanes never fight over rate limit. Date pressure: a gate failure before **Day 7 = 2026-12-10** (Day 1 = 2026-12-04) is a re-target decision, so the lane holds at Tasks 28–35 only until RECTOR supplies the RPC endpoint and rulings — the controller batches those into one ask. G7 (SDK pairing) is the SPEC's hard stop and is Task 3, before any SDK-dependent work. Brand assets (Tasks 59–61) precede demo recording; the submission flip is RECTOR-gated at Task 63.

## Plan decisions

| Decision | Value chosen | Why |
|---|---|---|
| Package manager | pnpm 9.15.9 (`"packageManager": "pnpm@9.15.9"`, `.npmrc` carries `save-exact=true` so every install writes an exact pin) | README says "pinned package manager" without naming one; conventions fix pnpm; shadcn CLI via `pnpm dlx shadcn@latest` |
| Node | 26.x — `.nvmrc` = `26`, `engines.node` = `>=26 <27` | Conventions pin Node 26 for lpverdict; matches Vercel project 26.x and local default v26.14.0 |
| Next.js version | `15.5.29` (latest 15.x at plan time), React 19.x paired by the scaffold | Docs pin Next.js 15 (frozen); registry latest is 16.5.0 — a major bump would be a scope change, not taken |
| Orca/Solana SDK versions | G7 (Task 3) installs the exact pins `@orca-so/whirlpools@8.0.1`, `@orca-so/whirlpools-core@3.1.1`, `@orca-so/whirlpools-client@7.0.0`, `@solana/kit@5.5.1` (newest 5.x — satisfies the `^5.0.0` peer the installed whirlpools declares) and **verifies** the pairing against current Orca docs; the verified result is recorded in `evidence/day-1/g7-sdk-pairing.json` | SPEC-BE §1/§9.7/§10.2 make exact pins a Day-1 output; the observed peer-range gap (kit latest is 8.6.0) proves pre-deciding numbers would be wrong. dev.orca.so confirms "TypeScript Kit: @orca-so/whirlpools — compatible with Solana Kit" |
| Other exact dev pins (Task 1) | `vitest@5.1.2`, `fast-check@4.11.0`, `tsx@4.23.15`, `prettier@3.10.2`, `@playwright/test@1.65.2`, `@axe-core/playwright@4.14.1`, `dotenv@18.0.10` | Conventions: exact dependency versions pinned at scaffold time, no ranges |
| Later exact pins | `zod@4.6.7` (Task 2 — first zod consumer), `@libsql/client@0.18.0` (Task 23), `@testing-library/react@16.3.3` + `@testing-library/jest-dom@8.0.0` + `jsdom@31.0.1` (Task 44), `@resvg/resvg-js@2.6.2` + `png-to-ico@3.0.2` (Task 61) | Installed by the task that first consumes them; `.npmrc save-exact` keeps the pins exact |
| TypeScript | `strict: true`, `moduleResolution: "bundler"`, `noUncheckedIndexedAccess: true` | Docs pin strict; `noUncheckedIndexedAccess` guards the fail-closed indexing discipline of the kernel |
| Turso credential names | `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` (injected by the Vercel Marketplace `tursocloud/database` integration) | Docs name no storage credentials; conventions fix the names the code reads |
| Local/test storage URL | `file:./local/dev.db` (overridable via `LOCAL_LIBSQL_FILE`), `local/` git-ignored | SPEC-BE §1: file-backed SQLite is local development/tests only; Vercel FS not writable |
| Receipt retention | Server-side, keyed by `snapshotId` for `/replay` and `/evidence`, never user-linked, no PII (public mints only); no automated purge in-slice | ADR-9 operator-hosted replay + ADR-11 row 6 "session-only" apply to *user association*; opt-in user persistence stays production v1 |
| Storage schema | Three tables: `snapshots(snapshot_id PK, computed_at, chain_slot, payload)`, `receipts(snapshot_id+kind PK, hash, payload, created_at)`, `gate_evidence(gate+run_at PK, verdict, payload)` — payload = canonical JSON text; embedded idempotent migrations in `src/storage/migrate.ts` | Docs pin the topology but specify no schema; canonical-JSON payloads make replay byte-stable |
| Cron | None — no scheduler in the slice (ADR-3 REST batch) | Docs defer WebSocket/monitoring to production; nothing cron-hosted |
| Typefaces | Inter via `next/font` (self-hosted, weights 400/500/600/700), system mono stack (`ui-monospace, SFMono-Regular, Menlo, monospace`) for `font-mono`; every numeric value `font-mono tabular-nums` | SPEC-UIUX tabular-nums law; ADR-12 keeps Cal Sans and Satoshi out |
| Token values — dark (default) | `--background: oklch(0 0 0)`; `--card/--popover: oklch(0.145 0 0)`; `--primary: oklch(0.985 0 0)`, `--primary-foreground: oklch(0.145 0 0)`; `--secondary/--muted/--accent: oklch(0.205 0 0)`; `--muted-foreground: oklch(0.708 0 0)`; `--destructive: oklch(0.55 0.19 25)`; `--border/--input: oklch(1 0 0 / 10%)`; `--ring: oklch(0.556 0 0)`; `--border-subtle: oklch(1 0 0 / 6%)`; `--border-emphasis: oklch(1 0 0 / 18%)` | SPEC-FE §1 schema; SPEC-UIUX §1a pure-black default; Task 43's test asserts every value |
| Token values — light | `--background: oklch(0.985 0 0)`; `--card: oklch(1 0 0)`; `--foreground: oklch(0.145 0 0)`; `--primary: oklch(0.145 0 0)`, `--primary-foreground: oklch(0.985 0 0)`; `--muted: oklch(0.945 0 0)`; `--muted-foreground: oklch(0.45 0 0)`; `--border: oklch(0.145 0 0 / 12%)`; same `--destructive` | Light mode must pass WCAG AA (SPEC-FE §1) |
| Radius | `--radius: 0.375rem` (6px), derived scale puts 4px on badges/inputs | SPEC-UIUX §1a minimal 4–6px radii |
| Chart series hues (SPEC-UIUX §1b honored) | `--chart-1: oklch(0.70 0.17 245)` electric blue, `--chart-2: oklch(0.75 0.15 165)` emerald, `--chart-3: oklch(0.75 0.15 85)` amber, `--chart-4: oklch(0.55 0.01 255)` neutral ink, `--chart-5: oklch(0.45 0.01 255)` baselines; arms stay fixed `chart-1…4` (WAIT, REBALANCE, REDUCE, EXIT) via one shared `ChartConfig` | §1b names electric blue/emerald as the `chart-1`/`chart-2` series hues — adopted as-is so the spec's hue rule and the arm mapping hold simultaneously; chart-3/chart-4 get register-consistent values asserted by Task 43's test |
| Text tiers and status tints | Utilities `text-emphasis` (`--foreground`), `text-subtle` (`--muted-foreground`), `text-muted` (`--muted-foreground` at 80%); status badges on dark tints: success `oklch(0.75 0.15 165 / 0.15)`, warning `oklch(0.75 0.15 85 / 0.15)`, error `oklch(0.55 0.19 25 / 0.15)`, neutral `oklch(0.708 0 0 / 0.15)` with 900-weight label text | SPEC-UIUX §1a three-tier scale + dub 900-tint badge recipe; asserted in Task 43 |
| sloplint genre | `atmospheric` | Conventions register table |
| Demo vs non-demo build | Production build **is** the demo build; the request-EXIT flow renders only when `NEXT_PUBLIC_ENABLE_REQUEST_EXIT === "1"`, which is never set on Vercel — the control does not exist in the deployed app | SPEC-FE §9 "absent, not disabled"; a test pins the absence in the production bundle |
| Playwright | devDependency; `test:e2e` script; chromium-only install; axe via `@axe-core/playwright`; the `webServer` runs with `LPVERDICT_FIXTURE_DIR` + a `scenario` env so e2e never touches live providers | SPEC-FE §8; CI runs a dedicated e2e job alongside the five conventions steps |
| Env loading | `dotenv@18.0.10`; `scripts/gates/lib.ts` imports `dotenv/config` first, so every gate script and `scripts/storage/migrate.ts` reads the symlinked `.env`; vitest sets `test.env.LPVERDICT_FIXTURE_DIR` in `vitest.config.ts`; the Playwright `webServer` passes the fixture env; **live gate runs use `env -u LPVERDICT_FIXTURE_DIR pnpm tsx …`**; an empty-string value counts as unset everywhere | `tsx` does not read `.env`; one rule for scripts, tests and servers (Task 7's original `VAR=` form set an empty value) |
| Fixture mode | `LPVERDICT_FIXTURE_DIR=<dir>` switches **every** provider (CoinGecko client, RPC client) and the composed `buildDeps()` (Task 37) to recorded/synthesized fixtures; the running app selects a scenario with the `scenario` query parameter (`/run?scenario=robust-rebalance`), honored **only** when fixture mode is on, mapping to `fixtures/scenarios/<name>/`; all committed fixtures are **synthesized** — RPC account blobs encoded with the SDK codecs from literal values, CoinGecko JSON hand-authored in the API's shape — never raw recordings (ADR-9 default; Task 63 scans for raw-recording patterns) | SPEC-BE §10.1 live rows run offline in fixture mode; CI never calls a live service; keeps ADR-9's "raw CoinGecko responses are never published" true of the repo the submission flips public |
| Fixture directories (owner tasks) | `fixtures/coingecko/` → Task 6; `fixtures/rpc/` + `fixtures/scenarios/` (pipeline set) → Tasks 24/26/27; `fixtures/receipts/` + `fixtures/scenarios/` (UI set) → Task 46; `fixtures/sdk-comparison/` → Task 37 | Every fixture dir has exactly one producing task |
| One-inspect guard | Second `POST /api/inspect` on a spent snapshot → `409` + typed body `InspectRejectedSchema` (`{ code: "INSPECT_ALREADY_RUN", snapshotId }`), a third zod class on the inspect endpoint | SPEC-BE §8 server-side one-inspection rule needs a deterministic typed shape |
| Day-1 caps config | `config/day1-caps.json` written by Gate G2 (`scripts/gates/g2-ohlcv-coverage.ts`), schema: `{ measuredAtUtc, sampleCount, measuredP95LagSeconds, lagCapSeconds, lagCapMaxSeconds: 300, swapCoverage, returnedCoverage7d, retentionDays, largestCompleteHorizonDays, r1mP95Bps }` — **gate evidence only**; at verdict time τ uses the verdict pool's own one-minute p95 computed per run (`oneMinuteP95Bps(bars)`), never the proxy pool's value | SPEC-BE §6.15 derives τ from the volatility of the pool being judged; a calmer/wilder proxy pool would fake `POOL_PRICE_MISMATCH` |
| Policy config | `config/policy.json` holds the §6.15/§6.10 defaults verbatim (see Task 16) | Thresholds ratifiable in one file; RECTOR ratifies the values (Task 35 ask) |
| Cost levels | The three cost levels are pinned: **low** = priority p50 + allowance 0 + one-slot downtime; **base** = priority p50 + allowance E + one-slot; **high** = priority p95 + allowance 2E + two-slot | §6.11 one-slot/two-slot scenarios and the 0–2E allowance range, made enumerable for the stress cross-product |
| Verdict route duration | `export const maxDuration = 60` on `POST /api/verdict` | The run is bounded by the 90s snapshot loop and the §7.2 budget; 60s is the Vercel Pro ceiling that covers it with margin |
| Receipt contract additions | The §8.2 field set (frozen under `modelVersion lpverdict-orca-clmm-v1`) is committed in full in Task 5: nested `Inputs`, `CurrentEconomics`, `ArmEconomics`, `Baselines`, `LvrState`, `RewardModelingState`, `DiscoveryRecord` (ranked pools + recorded rejections), per-cell `series` (per-minute TIR classification counts), `overrides`, `freshUntilUtc` | SPEC-BE §8 requires the schemas as the single source of truth; SPEC-UIUX screens (chart band, ranked list, "the UI shows which" wallet mode, verdict-expired) consume exactly these fields |

## RECTOR-gated steps

| Task | Exact ask | What it unblocks |
|---|---|---|
| 28 | Provision a Turso Cloud database through the Vercel Marketplace **Free plan** connected to project `lpverdict` for production, preview and development — click through the Marketplace install, or authorize the controller to run `vercel integration add tursocloud/database --name lpverdict-turso --billing-plan <free plan id> -e production -e preview -e development` in the primary checkout (claim a sandbox resource in your browser if asked) | Receipt/snapshot persistence in production from batch 3 onward; `/replay` and `/evidence` share links |
| 30 | Supply `SOLANA_RPC_URL` (mainnet-beta HTTPS endpoint) and `SOLANA_RPC_ALLOWLIST` into `~/Documents/secret/lpverdict/.env`; controller syncs both to Vercel production/preview as sensitive variables (asked once, covers Tasks 30–34) | Gate G1 and every live RPC read (import, snapshot, discovery, inspection) |
| 31 | Same RPC inputs as Task 30 | Gate G3 orientation/reconciliation |
| 32 | Same RPC inputs as Task 30 | Gate G4 discovery-capability verification |
| 33 | Same RPC inputs as Task 30 | Gate G5 RPC tolerances |
| 34 | Same RPC inputs as Task 30 | Gate G6 reward decode |
| 35 | Rulings bundle (asked once with Tasks 30–34): (a) **G8/DR-1 wallet mode** — read-only third-party demo position with owner as presumed fee payer (docs default, ADR-7) vs RECTOR-owned funded position wallet only if it wins the same ranking; (b) **ratify §6.15 thresholds** in `config/policy.json` as specified; (c) **G9/ADR-9 fixture terms** — fixture unpublished with keyless-replay limitation disclosed (docs default) vs published after terms verification with CoinGecko support; (d) confirm Analyst quota live; (e) **ADR-11 row 7** — LVR diagnostic enabled-with-coverage (docs default: enabled at ≥80% swap coverage and ≥3 UTC days, suppressed otherwise, never in verdict math) vs disabled; (f) **DR-2 devnet stretch** — out of scope unless RECTOR explicitly pulls it in while Days 11–14 run ahead (docs default: out) | Verdict runs on live data; demo wallet mode; LVR gating; fixture publication claim; devnet scope |
| 60 | Approve the brand mark: pick between the two rendered candidate marks (range-bracket vs gavel-scale, both committed in Task 59) and approve the SVG set in `public/brand/` before any favicon/og-image derives from it | Task 61 (favicon set, og-image, README badge) and demo recording |
| 63 | Submission flip at point of risk — **RECTOR-GATED:** (1) attach `lpverdict.rectorspace.com` to the production deployment and create the CNAME at Cloudflare; (2) rule ADR-11 row 9: public wallet/position addresses (docs default: public, operator ownership disclosed), video publication, license choice, and approve final submission content at the Day-12 freeze; (3) on explicit go, make the repo public and turn Vercel Authentication off | Live demo link on the production domain; public repo; final submission content |

Devnet signing (DR-2/ADR-2) has no task: it is ruling (f) of Task 35 — the docs default keeps it out, and only RECTOR's explicit answer pulls it in as a plan amendment.

## Spec conflicts ruled

| Conflict (§ vs §) | Ruling | Authority |
|---|---|---|
| SPEC-BE §9 "run before economics work" vs conventions' task-ordering rule (every task runnable without a RECTOR input is numbered first) | Phase 0 carries the two gates runnable without RECTOR input (G7 hard stop as Task 3; G2 as Task 7 immediately after the CoinGecko adapter it needs) and the toolchain they require; the offline kernel runs next (Tasks 8–20); RPC-dependent and live-data work (Tasks 22+) follows, and the RPC-gated gates (Tasks 30–35) precede all live verdict work (Task 37+) — which is what §9's preflight intent protects. Task 28 (Turso) is gated and numbered after the five runnable pipeline tasks it does not block | Conventions file (binding); SPEC-BE §9 preamble |
| SPEC-BE §1 "pinned to exact versions" vs docs naming no numbers, plus observed drift (`@orca-so/whirlpools@8.0.1` declares peer `@solana/kit ^5.0.0` while kit latest is `8.6.0`) | G7 installs the peer-satisfying pins (`whirlpools 8.0.1` + `kit 5.5.1` + `core 3.1.1` + `client 7.0.0`) and verifies the pairing against current Orca docs; if the docs show a different maintained pairing, G7 fails closed and RECTOR is notified | SPEC-BE §1 [GATE], §9.7, §10.2 |
| ADR-11 row 6 "session-only" receipt retention vs SPEC-BE §1 Turso storage + §8 replay/evidence endpoints | Receipts persist server-side keyed by `snapshotId` (operator-hosted replay per ADR-9) with no user linkage and no PII; "session-only" governs *user association*; opt-in user persistence stays production v1 | ADR-9, SPEC-BE §8; ADR-11 row 6 read in context |
| README L150 "pinned package manager" unnamed vs conventions' pnpm 9.15.9 | pnpm — docs are silent, conventions binding (recorded in Plan decisions, not a conflict of values) | Conventions file |
| Registry latest `next@16.5.0` vs docs' Next.js 15 pin | Pin `15.5.29`; a major bump is a scope change requiring RECTOR approval, not taken silently | Docs of record (SPEC-BE §1, SPEC-FE §1) |
| SPEC-BE §7.1 wants live orientation/anomaly rows in CI vs conventions "tests and CI never call a live service" | The four `Live *` rows of §10.1 run **offline in fixture mode** against synthesized fixtures (SPEC-BE §10.1 preamble says exactly this); the G3 gate does the live verification and its sanitized, synthesized result becomes the fixture | SPEC-BE §10.1 preamble; ADR-9 (raw responses never published) |
| SPEC-FE §9 "demo build" vs production deploy serving judges | The production build is the demo build; request-EXIT exists only behind `NEXT_PUBLIC_ENABLE_REQUEST_EXIT=1`, never set in any deployed environment — the control does not exist in the deployed bundle, enforced by a test | SPEC-FE §9 (invariant is behavioral absence), conventions (one production deployment) |
| SPEC-FE §3 stage progress vs the blocking `POST /api/verdict` contract | The run view shows an **indeterminate skeleton with elapsed time against the bounded 90s deadline** while the single POST is in flight, and renders source-manifest breadcrumbs (slots, fetch ages, lag) **after** the receipt returns — no timers, no second API, no polling (a progress channel would change the frozen §8 contract) | SPEC-FE §2/§3 (transitions driven by receipt state, never timers); SPEC-BE §8 kept frozen |
| Chart hue mapping vs SPEC-UIUX §1b | §1b's electric blue/emerald are adopted verbatim as `chart-1`/`chart-2` (WAIT/REBALANCE); REDUCE and EXIT take register-consistent amber/neutral-ink values, all pinned in Plan decisions and asserted by Task 43's test | SPEC-UIUX §1b |
| Committed fixtures vs ADR-9 "raw CoinGecko responses are never published" | All committed fixtures are synthesized (SDK-codec-encoded literals; hand-authored CoinGecko-shaped JSON); no raw provider recording is ever committed; Task 63's pre-flip scan greps for raw-recording markers | ADR-9 default; Task 35(c) ruling |

## Global Constraints

- Stack (SPEC-BE §1, normative): Next.js 15 App Router, TypeScript strict, route handlers on the Node runtime; `zod` schemas are the single source of truth for receipt JSON shared BE↔FE; `vitest` + `fast-check`; `node:crypto` SHA-256 over canonical JSON for all hashes; **Turso/libSQL** for snapshot/receipt storage (file-backed SQLite local/tests only — the Vercel runtime has no writable filesystem); Vercel Pro (LABS-1) push-to-deploy.
- Whirlpools program ID `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc` asserted at boot (SPEC-BE §1, §10.2).
- Orca/Solana pairing (SPEC-BE §1): `@solana/kit` + `@orca-so/whirlpools` (+ `@orca-so/whirlpools-core`), exact versions pinned by G7; legacy `@orca-so/whirlpools-sdk` pairs with `@solana/web3.js` 1.x only.
- Client is render-only (SPEC-FE §1): it never computes verdicts, scenario math or hashes; every number on screen is a receipt field; hashes are opaque strings.
- CoinGecko controls (SPEC-BE §7.2): 400 RPM token bucket, ≤4 concurrent requests, ≤25 calls typical run / ≤100 history mode, anomaly sample ≤10 pages / 3,000 trades cached per UTC day, **no complete seven-day trade pagination**; retry only transient/408/429/5xx, honor `Retry-After`, never 400/401/403; TTLs — dexes 24h, completed candles 24h, current reference/composition 15s, trades 10s, RPC state 5s, fee estimates 10s; in-flight dedup by full endpoint + normalized params; cursor integrity — an expired cursor restarts pagination, an unusable cursor surfaces `CURSOR_FAILURE`; quota via `GET /key` at run start/end.
- Data-quality controls (SPEC-BE §7.3, normative): duplicate trade ID detection, nonmonotonic blocks, overlapping candles, repeated timestamps, missing expected bars, base58 address validation, mint ordering, decimals and token-extension checks, token metadata sanitized as untrusted text (external images/links never rendered executable); every result carries the default `excludedComponents` — MEV not captured by LVR, historical active-liquidity changes, taxes, protocol exploits — plus per-reward modeling state.
- Snapshot pipeline (SPEC-BE §5): ≤3 attempts within 90s; position bytes identical across passes; `|Δln P| ≤ 10bps`, `|ΔL_other|/L_other ≤ 2%`, fee-growth ≤1%; freshness 90s (`STALE_SOURCE`); `getSlot(finalized) − accountContextSlot ≤ 2`; `finalized` commitment for all economics and simulation; reward mint + vault accounts join the same snapshot; `snapshotId`, `computedAt`, `chainSlot`, `dataAsOf`, `usdAsOf` on every snapshot; before simulation, position re-read requires exact byte equality.
- Coverage gates (SPEC-BE §6.15): returned ≥90% (`INSUFFICIENT_HISTORY`), swap ≥50% robust / ≥80% + ≥3 UTC days for LVR, ≥4 complete seven-day windows for core, OHLCV lag cap = measured p95+60s ≤300s (`DATA_COVERAGE_INSUFFICIENT`), τ = `max(2 × r_1m_p95, (lagCapSeconds/60) × 1bp)` computed **per run from the verdict pool's own bars** (`POOL_PRICE_MISMATCH`).
- Strict-gate rule (SPEC-BE §6.15, §8.1): every coverage/orientation/snapshot failure is a typed failure (class ii, no verdict) or `UNCERTAIN` — **never a recommendation, never WAIT**; `STALE_RPC_RETRY`/`SNAPSHOT_CHANGED` are internal-only.
- Liquidity share (SPEC-BE §6.5): `L_other = L_pool − L_if_active`; `s_rebalance = L'_if_active / (L_other + L'_if_active)`; `s_reduce = (1−r)L / (L_other + (1−r)L)`; share is **0 whenever the position is out of range**; the pre-action denominator is never reused blindly.
- Rebalance (SPEC-BE §6.12): principal-only close-quote inventory (`I_A = closeQuoteA`, `I_B = closeQuoteB` from the SDK quote); `F_owed` carried exactly once; width preserved `R = P_upper/P_lower`; center grid `P0 × (1 + 0.005j)`, `j ∈ {−4…4}`; require `0 < L' ≤ 1.05L` and residual ≤50% of `V_LP(P0)`; maximize deployed value, ties by smallest `|j|` then lower tick; reduce `r ∈ {0.25, 0.50, 0.75}`; `L'`, residual and withdrawn amounts come from Orca SDK quotes — never proportional approximations.
- Costs (SPEC-BE §6.11): REDUCE/EXIT `E_a = 0`; REBALANCE `E = V_a × max(r_stale, 50bps)`, allowance range 0–2E; `C_a = N_a + Pr_a + R_nonrefundable,a + E_a + D_a`; WAIT `C_wait = 0`; one-off costs never divided by horizon; SOL-denominated fees convert to B via the CoinGecko SOL price at `usdAsOf` (display conversion, never silently USDC).
- Policy (SPEC-BE §6.10): active-share >10% warns, >25% blocks rebalance; `SINGLE_TOKEN_RANGE_EXPOSURE` at ≥99.5% single token is warning-only.
- Verdict precedence (SPEC-BE §6.14): data-integrity failure (no verdict) → policy-driven EXIT/REDUCE → REBALANCE → WAIT/UNCERTAIN; inspection never changes `selectedAction` or `verdictHash`; no composite score, expected probability or "best APY" ranking anywhere.
- Canonical hash (SPEC-BE §4): keys sorted at every level, UTF-8, no whitespace; integer base units or canonical integer strings; **no floats in hashed structures** — non-integers as fixed-precision decimal strings; unknown/absent fields serialize as `null`, never omitted; `evaluationHash`, `verdictHash`, `inspectReceiptHash`, `requestExitReceiptHash` scopes as §4 defines; replay must **re-derive** both hashes from the stored normalized snapshot, not echo the stored row; FE never computes hashes.
- Security (SPEC-BE §11): default runtime has no private-key input, no signing function, no `sendTransaction`/`sendRawTransaction` call site — test-enforced; `simulateTransaction` with `sigVerify=false`, `replaceRecentBlockhash=true`, base64, `finalized`; no instruction built from untrusted user bytes; secrets header-only, server-side, never in URLs/bundles/logs; `SOLANA_RPC_ALLOWLIST` enforced before any RPC call; arbitrary user RPC URLs never fetched.
- CSP (SPEC-FE §10, production): `script-src 'self' 'nonce-{generated}' 'strict-dynamic'`; `style-src 'self' 'unsafe-inline'`; `connect-src 'self'`; `img-src 'self' data:`; `frame-ancestors 'none'`; `base-uri 'self'`; `form-action 'self'`; nonce via middleware on every route; nonce rotation asserted; no inline event handlers anywhere.
- Motion/UI floor (SPEC-FE §1, SPEC-UIUX §1a, ADR-12): one easing `cubic-bezier(0.16, 1, 0.3, 1)`; transform/opacity only, `transition: all` banned; `:focus-visible` everywhere; `prefers-reduced-motion` fallbacks; `tabular-nums` on every numeric value through one `formatValue`/`formatDelta` pair; token-only colors/fonts; one primary button style; capped container; no card-in-card; no purple-blue gradients; no tracked-caps labels; no invented metrics; designed loading/empty/error states; WCAG AA both modes; the four arms hold fixed `chart-1…chart-4` slots via one shared `ChartConfig`.
- Register (SPEC-UIUX §1a, verbatim): "Within the four-repo slate, LPVerdict's register is the **dark-default pure-black trading terminal**: minimal radii (4–6px), electric blue/emerald chart series, mono-forward tabular numerals, terminal austerity." Must not: paper neutrals, friendly large radii, consumer chrome. Genre for `sloplint`: `atmospheric`. Every UI task's report names the register traits it expressed.
- Every UI build task ends with `node /Users/rector/.agents/skills/hallmark/scripts/sloplint.mjs <changed src paths> --scope app --genre atmospheric` → zero `FAIL`; each `REFLEX` waiver written in the task's report with its reason.
- Turso Free limits (Vercel Marketplace, verified 2026-12-04): 100 databases, 5 GB storage, 500M rows read and 10M rows written per month. Expected peak usage this app: a few hundred snapshots/receipts (<5 MB) and gate evidence rows — orders of magnitude inside limits. Tests and CI never call a live service.
- Deadline 2026-12-15 23:59 UTC. No signing, broadcasting or mainnet funding in any task. Commits: Conventional Commits, one per task step, English, no AI attribution. Repos stay private with Vercel Authentication on until the submission flip. Plans never call `vercel link` — the Vercel link arrives by copying `.vercel/` (lane setup does this).
- Toolchain: pnpm 9.15.9; Node 26; scripts `test` (vitest), `test:e2e` (Playwright), `lint` (eslint), `typecheck` (`tsc --noEmit`), `build`; 2-space indent; `.github/workflows/ci.yml` runs install (frozen lockfile), lint, typecheck, test, build (+ e2e job) on PRs and pushes to `main`, no secrets in CI.
- Position/pool inputs are never assumed: `minDiscoveryActiveShare = 0.10%`, vault-owned NFT positions excluded, fallback goes to the next pool in ranked order (never a different position in the failed pool), no hard-coded demo position anywhere.

## Review Focus

1. **A gate failure must never become a verdict** — a judge hitting `SNAPSHOT_UNSTABLE` or `DATA_COVERAGE_INSUFFICIENT` must see a typed screen, never WAIT. Pinned by `tests/econ/verdict.test.ts > "gate failure yields typed failure, never WAIT"` (Task 20).
2. **No value created by relabeling** — the conservation identity (`NV_rebalance − NV_wait = 0` at P0 with zero fees/rewards/costs, `F_owed` exactly once, top-up `U` cancels) and the post-action share rule are the product's core integrity claims. Pinned by `tests/econ/conservation.test.ts > "rebalance vs wait conserved at P0"` (Task 19) and `tests/econ/share.test.ts > "post-action share updates numerator and denominator"` (Task 16).
3. **Replay stability, re-derived** — a stored normalized snapshot must **re-derive** `evaluationHash`/`verdictHash` bit-identically, and hash scope must survive key reordering. Pinned by `tests/lib/hash.test.ts > "key reordering changes nothing"` (Task 4), `tests/pipeline/engine.test.ts > "recompute from stored snapshot matches stored hashes"` (Task 37), and `tests/econ/verdict.test.ts > "replay reproduces hashes bit-identically"` (Task 20).
4. **Censoring honesty** — straddling minutes stay intervals `[0,1]`, missing minutes widen uncertainty (never skipped/zero), empty ≠ missing. Pinned by `tests/econ/tir.test.ts > "straddling and missing minutes stay censored"` (Task 11).
5. **Render-only client** — no `"use client"` file's import graph reaches `src/econ/**`, and the client bundle carries no hash-assembly or scenario-math symbols. Pinned by `tests/e2e/render-only.test.ts > "client bundle imports no kernel code"` (Task 56).

---

## Phase 0 — Day-1 gates runnable without RECTOR input, and the toolchain they need

### Task 1: Repo scaffold — Next.js 15 + toolchain + CI

**Files:**
- Create: `package.json`, `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `eslint.config.mjs`, `.npmrc`, `.nvmrc`, `.prettierrc`, `vitest.config.ts`, `playwright.config.ts`, `.github/workflows/ci.yml`, `src/app/layout.tsx`, `src/app/page.tsx`, `public/` (scaffold default)
- Modify: `.gitignore` (append `evidence/**/raw/`)
- Test: `tests/smoke.test.ts`

**Interfaces:**
- Consumes: nothing (first task).
- Produces: scripts `test` / `test:e2e` / `lint` (eslint, as generated by the template — `next lint` is deprecated) / `typecheck` / `build`; `packageManager: "pnpm@9.15.9"`; `engines.node: ">=26 <27"`; `.npmrc` = `save-exact=true`; `.nvmrc` = `26`; vitest matching `tests/**/*.{test,spec}.{ts,tsx}` with `environmentMatchGlobs: [["tests/ui/**", "jsdom"]]` and `test.env.LPVERDICT_FIXTURE_DIR = "<repo>/fixtures"`; empty Next 15 app that builds and deploys.

- [ ] **Step 1: Scaffold Next.js 15 into a temp dir and move it in** (repo root is non-empty, so `create-next-app` cannot run in place; `--turbopack` avoids the interactive prompt)

```bash
pnpm create next-app@15.5.29 /tmp/lpverdict-scaffold --ts --eslint --app --src-dir --tailwind --import-alias "@/*" --use-pnpm --turbopack --skip-install
cp -a /tmp/lpverdict-scaffold/package.json /tmp/lpverdict-scaffold/tsconfig.json /tmp/lpverdict-scaffold/next.config.ts /tmp/lpverdict-scaffold/postcss.config.mjs /tmp/lpverdict-scaffold/eslint.config.mjs /tmp/lpverdict-scaffold/src .
rm -rf /tmp/lpverdict-scaffold
```
Expected: `package.json`, `tsconfig.json`, `src/app/*` present; `README.md`, `docs/`, `.env.example`, `.gitignore` untouched.

- [ ] **Step 2: Pin the toolchain** — in `package.json` set `"packageManager": "pnpm@9.15.9"`, `"engines": { "node": ">=26 <27" }`, and scripts: `dev`/`build`/`start` (Next defaults), `"test": "vitest run"`, `"test:e2e": "playwright test --pass-with-no-tests"`, `"lint": "eslint ."`, `"typecheck": "tsc --noEmit"`, `"format": "prettier --write ."`. Then:

```bash
printf 'save-exact=true\n' > .npmrc
pnpm add -D vitest@5.1.2 fast-check@4.11.0 tsx@4.23.15 prettier@3.10.2 @playwright/test@1.65.2 @axe-core/playwright@4.14.1 dotenv@18.0.10
printf '26\n' > .nvmrc
printf '{\n  "semi": true,\n  "singleQuote": false,\n  "tabWidth": 2,\n  "printWidth": 100\n}\n' > .prettierrc
pnpm install
```
Expected: install succeeds; `package.json` shows exact versions (no `^`/`~` ranges).

- [ ] **Step 3: Write `vitest.config.ts`** — `environment: "node"`, `include: ["tests/**/*.{test,spec}.{ts,tsx}"]`, `exclude: ["tests/e2e/**"]`, `environmentMatchGlobs: [["tests/ui/**", "jsdom"]]`, `test.env: { LPVERDICT_FIXTURE_DIR: "<repo>/fixtures" }`, `resolve: { alias: { "@": path.resolve(__dirname, "src") } }` (the `@/*` import alias tests use from Task 3 on), `esbuild: { jsx: "automatic" }` (jsdom `.tsx` files under Next's `"jsx": "preserve"` tsconfig); write `tests/smoke.test.ts` asserting `1 + 1 === 2` (placeholder — Task 4 deletes it).

- [ ] **Step 4: Write `playwright.config.ts`** — `testDir: "tests/e2e"`, `use: { baseURL: "http://localhost:3000" }`, `webServer: { command: "pnpm build && pnpm start", port: 3000, reuseExistingServer: true, env: { LPVERDICT_FIXTURE_DIR: "<repo>/fixtures", SCENARIO: "landing" } }`, `projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }]`.

- [ ] **Step 5: Write `.github/workflows/ci.yml`** — job `verify`: `pnpm/action-setup@v4` (version 9.15.9), `actions/setup-node@v4` with `node-version: 26` and `cache: pnpm`, then `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`; job `e2e`: same setup plus `pnpm exec playwright install --with-deps chromium` and `pnpm test:e2e`. No secrets anywhere in the file.

- [ ] **Step 6: Append `evidence/**/raw/` to `.gitignore`** (the `/local/` and `.worktrees/` lines are already in the repo's committed `.gitignore` from the plan commit).

- [ ] **Step 7: Verify and commit**

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
Expected: all four exit 0. Commit:

```bash
git add -A && git commit -m "chore: scaffold Next.js 15 app with pinned toolchain and CI"
```

### Task 2: Gate harness — evidence schema, runner, env loading

**Files:**
- Create: `src/schema/gate.ts`, `scripts/gates/lib.ts`, `evidence/day-1/.gitkeep`
- Modify: `package.json` (+`zod@4.6.7` — first zod consumer, installed here)
- Test: `tests/gates/lib.test.ts`

**Interfaces:**
- Consumes: `hashScope` arrives in Task 4 — this task does not hash; it validates and writes evidence.
- Produces: `GateEvidenceSchema` (zod, in `src/schema/gate.ts`): `{ gate: string, runAtUtc: string, verdict: "pass" | "fail", passCriterion: string, measured: string, failAction: string, inputs: string[] }` with type `GateEvidence`; `runGate(meta: Omit<GateEvidence, "verdict" | "measured" | "runAtUtc">, fn: () => Promise<GateEvidence>): Promise<"pass" | "fail">` — executes the gate fn, validates its evidence against `GateEvidenceSchema`, sanitizes (throws if any string field contains `x-cg-pro-api-key`, `TURSO_AUTH_TOKEN`, or a `https://` RPC URL — host names only), writes `evidence/day-1/<gate>-<date>.json`, and **returns** `"pass" | "fail"` — the caller script decides `process.exitCode`; `import "dotenv/config"` at the top of `lib.ts` so every gate script and `scripts/storage/migrate.ts` reads the symlinked `.env` (an empty-string value counts as unset); gate scripts are tooling under `scripts/`, never imported by product code.

- [ ] **Step 1: install zod** — `pnpm add zod@4.6.7` (exact via `save-exact`; needed by `GateEvidenceSchema` below).

- [ ] **Step 2 (RED): `tests/gates/lib.test.ts`** — `runGate` with a passing fn writes the evidence file and returns `"pass"`; with a throwing fn returns `"fail"`, writes evidence with `verdict: "fail"` and the error message in `measured`; evidence whose `measured` contains `x-cg-pro-api-key` throws (sanitizer check); `runGate` never calls `process.exit` (assertable: the function returns). Run — Expected: FAIL (modules missing).

- [ ] **Step 3 (GREEN): implement** `src/schema/gate.ts` and `scripts/gates/lib.ts`. Run — Expected: PASS.

- [ ] **Step 4: Commit** — `git add package.json pnpm-lock.yaml src/schema/gate.ts scripts/gates evidence tests/gates && git commit -m "feat: gate evidence schema, runner and env loading"`

### Task 3: Gate G7 — SDK pairing verification (hard stop)

RECTOR input: none. This gate is the SPEC's "before any other work" stop and runs immediately after the scaffold; it is not a RECTOR-gated task.

**Files:**
- Create: `src/providers/program-id.ts`, `scripts/gates/g7-sdk-pairing.ts`, `evidence/day-1/g7-sdk-pairing.json`
- Modify: `package.json` (exact SDK pins), `pnpm-lock.yaml`
- Test: `tests/providers/program-id.test.ts`

**Interfaces:**
- Consumes: Task 1 toolchain, `runGate` (Task 2).
- Produces: `assertWhirlpoolProgramId(): void` (throws if the SDK-resolved program ID ≠ `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`); evidence per `GateEvidenceSchema` with `passCriterion` quoting SPEC-BE §9.7 verbatim: "SDK pairing verified: current Kit pairing (`@solana/kit` + `@orca-so/whirlpools`) or the legacy pairing (`@orca-so/whirlpools-sdk` + `@solana/web3.js` 1.x), with the program ID asserted"; the evidence `measured` field records the pinned quadruple `@orca-so/whirlpools@8.0.1 + @orca-so/whirlpools-core@3.1.1 + @orca-so/whirlpools-client@7.0.0 + @solana/kit@5.5.1`; every later task imports SDK surfaces only through these pinned versions.

- [ ] **Step 1 (RED): write `tests/providers/program-id.test.ts`**

```ts
import { describe, it, expect } from "vitest";
import { assertWhirlpoolProgramId } from "@/providers/program-id";

describe("program id boot assertion", () => {
  it("accepts the pinned Whirlpools mainnet program", () => {
    expect(() => assertWhirlpoolProgramId()).not.toThrow();
  });
});
```
Run: `pnpm exec vitest run tests/providers/program-id.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 2: install the pinned pairing and verify it against Orca docs**

```bash
pnpm add @orca-so/whirlpools@8.0.1 @orca-so/whirlpools-core@3.1.1 @orca-so/whirlpools-client@7.0.0 @solana/kit@5.5.1
pnpm why @solana/kit
```
Expected: `@solana/kit 5.5.1` satisfies the `^5.0.0` peer of the installed `@orca-so/whirlpools`. Then check `https://dev.orca.so/SDKs/Overview/`: it must state "TypeScript Kit: `@orca-so/whirlpools` — compatible with Solana Kit". If the current docs instead bless a different pairing (e.g. whirlpools >8 pairing with kit 8.x), STOP: do not substitute packages — report `BLOCKED`; the pairing switch is a plan amendment + RECTOR notification (G7 is the SPEC's hard stop).

- [ ] **Step 3 (GREEN): implement `assertWhirlpoolProgramId` in `src/providers/program-id.ts`** — reads the program ID from the installed SDK's constants export, compares to the literal `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`, throws `Error("whirlpool program id mismatch: <resolved>")` on any difference. Re-run the test — Expected: PASS.

- [ ] **Step 4: write `scripts/gates/g7-sdk-pairing.ts`** — builds the gate metadata (`gate: "g7-sdk-pairing"`, `passCriterion` as quoted above, `failAction`, `inputs: ["dev.orca.so docs check"]`), runs it through `runGate` from Task 2 (the fn fills `measured` = the pinned quadruple + docs URL), and sets `process.exitCode = 1` on `"fail"`. Run `env -u LPVERDICT_FIXTURE_DIR pnpm tsx scripts/gates/g7-sdk-pairing.ts` — Expected: exit 0, `evidence/day-1/g7-sdk-pairing.json` written with `verdict: "pass"`.

- [ ] **Step 5: Commit**

```bash
git add package.json pnpm-lock.yaml src/providers scripts/gates tests evidence && git commit -m "feat: gate G7 SDK pairing verified and pinned"
```

### Task 4: Canonical JSON + SHA-256 hash module

**Files:**
- Create: `src/lib/canonical.ts`, `src/lib/hash.ts`
- Delete: `tests/smoke.test.ts`
- Test: `tests/lib/hash.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `canonicalJson(value: JsonValue): string` (keys sorted lexicographically at every level, UTF-8, no whitespace, `null` for absent); `sha256Hex(input: string): string`; `hashScope(scope: Record<string, JsonValue>): string` (= `sha256Hex(canonicalJson(scope))`). All hash-scoped values must be strings (fixed-precision decimals) or integers — **no floats** (property-tested).

- [ ] **Step 1 (RED): `tests/lib/hash.test.ts`** — exact assertions:

```ts
it("sorts keys at every level and emits no whitespace", () => {
  expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
});
it("serializes absent fields as null, never omits them", () => {
  expect(canonicalJson({ a: undefined })).toBe('{"a":null}');
});
it("key reordering changes nothing", () => {
  expect(hashScope({ p: "1.5", q: 7 })).toBe(hashScope({ q: 7, p: "1.5" }));
});
```
plus a `fast-check` property: for `fc.record` of string/int keys, `canonicalJson` output contains no whitespace and re-parses to an equal object. Run — Expected: FAIL (module missing).

- [ ] **Step 2 (GREEN): implement** `src/lib/canonical.ts` (recursive sort; `undefined` → `null`; bigint → canonical integer string; throw on `number` values that are non-integers — the kernel passes `Dec` strings) and `src/lib/hash.ts` via `node:crypto` `createHash("sha256")`; delete `tests/smoke.test.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/lib tests/lib && git rm tests/smoke.test.ts && git commit -m "feat: canonical JSON and SHA-256 hash scope module"`

### Task 5: Zod shared schemas — response taxonomy and the full receipt contract

**Files:**
- Create: `src/schema/receipt.ts`
- Test: `tests/schema/receipt.test.ts`

**Interfaces:**
- Consumes: nothing (schemas are self-contained; every later task and the FE import them).
- Produces (exact exports): enums `ImportRejectionReason` = `"NON_ORCA_POSITION" | "ADAPTIVE_FEE_POOL" | "SPLASH_FULL_RANGE_POOL" | "VAULT_OWNED_POSITION" | "POSITION_BUNDLE" | "NON_TRANSFERABLE_POSITION" | "UNSUPPORTED_TOKEN_EXTENSION" | "OWNER_MISMATCH" | "NON_ORCA_PROTOCOL"`; `TerminalFailureCode` = `"SNAPSHOT_UNSTABLE" | "STALE_SOURCE" | "DATA_COVERAGE_INSUFFICIENT" | "INSUFFICIENT_HISTORY" | "ANOMALY_UNSUPPORTED" | "DISCOVERY_UNSUPPORTED" | "POOL_PRICE_MISMATCH" | "CURSOR_FAILURE" | "REWARD_VALUATION_UNSUPPORTED"`; `VerdictOutcome` = `"WAIT" | "REBALANCE" | "REDUCE" | "EXIT" | "UNCERTAIN"`; `ConfidenceCategory` = `"robust" | "conditional" | "not supportable"`; `PerArmReason` = `"REBALANCE_INFEASIBLE_FUNDS" | "REBALANCE_INFEASIBLE_RESIDUAL"`; `ReceiptWarning` = `"ACTIVE_SHARE_WARNING" | "ACTIVE_SHARE_UNSUPPORTED" | "SINGLE_TOKEN_RANGE_EXPOSURE"`; `Action` = `"WAIT" | "REBALANCE" | "REDUCE" | "EXIT"`; `DecSchema = z.string().regex(/^-?\d+(\.\d+)?$/)` (canonical decimal string — rejects `"1e5"` and floats). Nested schemas, all committed now because the field set is frozen under `modelVersion`: `MintStateSchema` (`{ address, decimals, symbol?, freezeAuthority: string | null }`); `PoolStateSchema` (`{ address, dexId: "orca", feeRateHundredthsBp, protocolFeeRateBp, tickSpacing, sqrtPriceX64: string, currentTick, liquidityPool: string, feeTierIndex, isFixedFee: true, mints: { a: MintStateSchema, b: MintStateSchema }, lowerTick, upperTick }`); `PositionStateSchema` (`{ mint, positionAccount, owner, lowerTick, upperTick, liquidityL: string, feeOwedA: string, feeOwedB: string, openingTimeUtc: number | null }`); `RewardModelingStateSchema` (`{ mint, emissionsPerSecond: string, vaultBalanceRaw: string, priceUsd: string | null, state: "modeled" | "excluded", reason?: string }`); `DiscoveryRecordSchema` (`{ ranked: [{ poolAddress, volume7dB: DecSchema, rejectedReason?: ImportRejectionReason }], rejections: [{ poolAddress, reason: string }], selected: { poolAddress, positionMint, activeShare: string }, walletMode: "third_party_owner_as_fee_payer" | "rector_funded_wallet" }`); `CurrentEconomicsSchema` (`{ amountA: string, amountB: string, priceP0: string, lowerBound: string, upperBound: string, inRange: boolean, feesOwedCurrent: string, principalValueB: string, totalValueB: string, activeShare: string, exposureAPct: string | "UNKNOWN", exposureBPct: string | "UNKNOWN", inventory: { closeQuoteA: string, closeQuoteB: string }, declaredTopUp: { a: string, b: string } | null, warnings: ReceiptWarning[], rewardStates: RewardModelingStateSchema[] }`); `BaselinesSchema` (`{ hodlValue: string, passiveValue: string, ilPct: string, depositHodlAllowed: boolean }`); `LvrStateSchema` (`{ state: "enabled" | "suppressed", reason?: string, rateBPerSecond?: string }`); `ArmEconomicsSchema` (`{ action: Action, bounds: { lower: string, upper: string }, liquidity: string, activeShareAfter: string, tir: { min: string, mid: string, max: string }, costsByLevel: Record<"low" | "base" | "high", { total: string, allowanceRange: [string, string] | null, downtime: string }>, withdrawn?: { a: string, b: string }, residual?: { a: string, b: string }, candidate?: { j, lowerTick, upperTick }, reasons: PerArmReason[], warnings: ReceiptWarning[] }`); `ScenarioCellSchema` (`{ price: string, horizonDays: z.number().int().min(1), volumeQ: "0.25" | "0.50" | "0.75", tirLevel: "min" | "mid" | "max", coverage: string, costLevel: "low" | "base" | "high", anomalyLevel: "observed" | "adjusted", endpointEligible: Record<Action, boolean>, feeIncome: Record<Action, string>, rewardIncome: Record<Action, string>, rewardExcluded?: string, netValue: Record<Action, string>, delta: Record<Exclude<Action, "WAIT">, string>, core: boolean, seriesCounts: { inside: number, outside: number, straddling: number, missing: number } }`); `TypedFailureSchema` (`{ code: TerminalFailureCode, measured?: string, threshold?: string, next: string }`); `InspectRejectedSchema` (`{ code: "INSPECT_ALREADY_RUN", snapshotId: string }`); `VerdictReceiptSchema` (`{ snapshotId, computedAt, chainSlot, dataAsOf, usdAsOf, freshUntilUtc, modelVersion: "lpverdict-orca-clmm-v1", inputs: { position: PositionStateSchema, pool: PoolStateSchema, discovery: DiscoveryRecordSchema, overrides: { volumeQ?: "0.25" | "0.50" | "0.75", costLevel?: "low" | "base" | "high" } | null }, manifest: SourceManifestSchema, current: CurrentEconomicsSchema, baselines: BaselinesSchema, lvr: LvrStateSchema, cells: ScenarioCellSchema[], arms: z.record(z.enum(Action), ArmEconomicsSchema), perArmReasons: Partial<Record<Action, PerArmReason[]>>, warnings: ReceiptWarning[], excludedComponents: string[], selectedAction: Action, inspectTarget: Action, outcome: VerdictOutcome, confidence: ConfidenceCategory, failingCells: string[], priceSeries: { tsUtc: number, close: string | null, status: "inside" | "outside" | "straddling" | "missing" }[], seriesCounts: { inside: number, outside: number, straddling: number, missing: number }, coverageDays: { dayUtc: string, returnedCoverage: string, swapCoverage: string, lagSeconds: number }[], anomaly: { fraction: string | null, tradesValidated: number, notionalMismatchPct: string, supported: boolean, reasons: string[] }, tokenRisk: { address: string, holderContext: string } | null, horizonDays: z.number().int().min(1), horizonDisclosure: string | null, evaluationHash, verdictHash }`); `InspectReceiptSchema` (`{ snapshotId, action, slot, logs: string[], unitsConsumed: number, feeLamports: string, tokenDeltas: { mint, deltaRaw }[], inspectReceiptHash }`); `RequestExitReceiptSchema` (`{ snapshotId, requestExitReceiptHash, createdAtUtc }`); `SourceManifestSchema` (`{ endpoints: [{ endpoint, params, fetchedAtUtc, cursor? }], rpcReads: [{ method, contextSlot, fetchedAtUtc }], quota: { startRemaining: string | null, endRemaining: string | null }, attribution: { coingecko: true } }`); `VerdictResponseSchema` = discriminated union `{ class: "receipt", receipt } | { class: "rejection", reason: ImportRejectionReason } | { class: "typed_failure", failure: TypedFailureSchema }`; parsers `parseVerdictReceipt`, `parseTypedFailure`, `parseInspectReceipt`, `parseInspectRejected`, `parseVerdictResponse` (each a `Schema.parse` wrapper).

- [ ] **Step 1 (RED): `tests/schema/receipt.test.ts`** — one `it` per class: parses a minimal valid receipt fixture (written inline, exercising the nested shapes); rejects `outcome: "wait"` (lowercase); rejects a cell whose `volumeQ` is `"0.60"`; rejects `horizonDays: 0`; asserts `DecSchema.safeParse("1e5").success === false` and `.safeParse("-1234.5").success === true`; asserts `VerdictReceiptSchema.shape.modelVersion.value === "lpverdict-orca-clmm-v1"`; asserts the union discriminates all three classes and `InspectRejectedSchema` accepts `{ code: "INSPECT_ALREADY_RUN", snapshotId: "s1" }`. Run — Expected: FAIL (module missing).

- [ ] **Step 2 (GREEN): implement** `src/schema/receipt.ts` with the exact exports above. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/schema tests/schema && git commit -m "feat: zod receipt and taxonomy schemas (single source of truth)"`

### Task 6: CoinGecko evidence adapter

**Files:**
- Create: `src/providers/coingecko.ts`, `fixtures/coingecko/.gitkeep`
- Test: `tests/providers/coingecko.test.ts`

**Interfaces:**
- Consumes: `config/policy.json` arrives in Task 16 — this task carries its own limits constants (moved into the policy file when Task 16 lands is **not** done; the client takes them via constructor options).
- Produces: `class CoinGeckoClient { constructor(opts: { apiKey: string; baseUrl?: string /* default https://pro-api.coingecko.com/api/v3 */; fixtureDir?: string; maxRunCalls?: number })`; `get<T>(path: string, params?: Record<string, string>): Promise<T>`; `startRunBudget(maxCalls: number): void` + automatic enforcement (a run exceeding its per-run call/page ceiling — ≤25 typical / ≤100 history — gets a typed budget error, not another HTTP call); `quota(): Promise<{ plan: string; rateLimitPerMinute: number; monthlyCallCredit: number; remainingCalls: number }>`. Behavior per SPEC-BE §7.2: token bucket 400 RPM, ≤4 concurrent, in-flight dedup by full endpoint + normalized params, TTL table (dexes 24h, completed candles 24h, current reference/composition 15s, trades 10s), retry only transient/408/429/5xx honoring `Retry-After` else capped exponential backoff with jitter, **never 400/401/403**, key sent only in the `x-cg-pro-api-key` header; cursor integrity — pagination resumes from the returned cursor, an expired cursor restarts the page set, an unusable cursor throws `CursorFailureError` (the pipeline maps it to `CURSOR_FAILURE`); fixture mode: when `LPVERDICT_FIXTURE_DIR` is set, `get` returns `fixtures/coingecko/<path with / → _>.json` and makes no network call. This task owns `fixtures/coingecko/`.

- [ ] **Step 1 (RED): `tests/providers/coingecko.test.ts`** with a stubbed `fetch`: (a) TTL — two identical `get("networks/solana/dexes")` calls within TTL cause exactly one HTTP call; (b) concurrency — 10 parallel `get` calls against a delayed fetch show peak in-flight ≤ 4 (counter); (c) retry — a 429 with `Retry-After: 1` is retried once after ≥1s and succeeds; a 400 is never retried (exactly one call); (d) header discipline — the request URL contains no key material and the header name is `x-cg-pro-api-key`; (e) fixture mode — with `LPVERDICT_FIXTURE_DIR` pointing at a fixture dir containing a recorded-shaped response, `get` returns it with zero fetch calls; (f) cursor — a paginated fixture whose second page has a malformed cursor throws `CursorFailureError`; (g) budget — `startRunBudget(2)` + a third `get` throws the typed budget error. Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/providers/coingecko.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/providers fixtures tests/providers && git commit -m "feat: CoinGecko adapter with token bucket, TTL cache, cursors and fixture mode"`

### Task 7: Gate G2 — OHLCV coverage, lag, retention and the thresholds module

**Files:**
- Create: `scripts/gates/g2-ohlcv-coverage.ts`, `src/econ/thresholds.ts`, `config/day1-caps.json` (output), `fixtures/coingecko/g2-*.json` (synthesized shapes for the unit test)
- Test: `tests/gates/g2-caps.test.ts`

**Interfaces:**
- Consumes: `CoinGeckoClient` (Task 6), `runGate` (Task 2), `dotenv` loading (Task 2).
- Produces: `src/econ/thresholds.ts` — `type Day1Caps` + `loadCaps(): Day1Caps` (typed reader of `config/day1-caps.json`); `toleranceTau(r1mP95Bps: number, lagCapSeconds: number): Dec` = `max(2 × r1mP95Bps, (lagCapSeconds/60) × 1bp)` (bps string); `oneMinuteP95Bps(bars: { close: Dec }[]): number` (p95 of absolute close-to-close log returns × 10⁴, ≥30 bars required else throws) — **the per-run τ input for Task 27**, keeping the caps value as gate evidence only; `checkThresholds(input)` and `GateFailure` stay in Task 20 and consume these. The gate writes `config/day1-caps.json` per the Plan decisions schema and evidence via `runGate`. Measurement pool endpoint (verified 2026-12-04 against the public docs): `GET /onchain/networks/solana/dexes/orca/pools?page=1`, fallback `GET /onchain/networks/solana/pools?dex=orca`; the confirmed path is recorded in the evidence.

- [ ] **Step 1 (RED): `tests/gates/g2-caps.test.ts`** — τ composition per §6.15: with `r1mP95Bps = 30` and `lagCapSeconds = 101`, `toleranceTau` = `max(60, 1.68)` = `"60"`; with `r1mP95Bps = 5`, `lagCapSeconds = 300` → `max(10, 5) = "10"`; `oneMinuteP95Bps` on 30 synthesized bars returns the p95 of the injected return series (assert the exact value for a known series); <30 bars throws; `lagCapSeconds` from measured p95 caps at 300 (41s p95 → 101). Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/econ/thresholds.ts`. Run — Expected: PASS.

- [ ] **Step 3: implement `scripts/gates/g2-ohlcv-coverage.ts`** — (1) resolve the measurement pool via the verified endpoint (fallback recorded); (2) lag: 30 samples ≥20s apart (~10 min wall clock), each fetching the pool's minute OHLCV latest completed candle and computing `now − close`; (3) coverage: last 7 days of minute bars with `include_empty_intervals=true`, paginating back via `before_timestamp − 1`, returned and swap coverage computed; (4) retention: page back until empty or 28 days, record `retentionDays` and, if <28, `largestCompleteHorizonDays`; (5) compute `r1mP95Bps` from the same bars (gate evidence); (6) write `config/day1-caps.json` and run through `runGate`.

- [ ] **Step 4: run it once** — `env -u LPVERDICT_FIXTURE_DIR pnpm tsx scripts/gates/g2-ohlcv-coverage.ts`. Pass criterion (SPEC-BE §9.2, verbatim): "Minute-OHLCV p95 lag (≥30 one-minute samples) within cap (measured p95 + 60s, capped 300s); swap-minute coverage ≥50%; ≥28-day retention, or the largest complete horizon is measured and disclosed." Fail action: degrade (fallback horizon disclosed in caps + evidence) or re-target before Day 7 — surface to RECTOR, never silently proceed. Expected output: exit 0 and `config/day1-caps.json` committed.

- [ ] **Step 5: Commit** — `git add scripts/gates src/econ/thresholds.ts config evidence fixtures/coingecko tests/gates && git commit -m "feat: gate G2 OHLCV coverage measurement and thresholds module"`

---

## Phase 1 — Economics kernel (offline, fixture-driven)

All kernel modules are pure functions over `Dec` (fixed-precision decimal strings) and raw bigints — no I/O, no SDK calls except through the `RangeQuoter` seam (Task 18). Every §10.1 known-answer row maps to exactly one test named here; the four trickiest fixtures were independently recomputed for this plan (tick index, censoring counts, constant-product IL, slot-lag bounds).

### Task 8: Unit conventions — the verified decimal path

**Files:**
- Create: `src/econ/units.ts`
- Test: `tests/econ/units.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `type Dec = string`; `addDec(a: Dec, b: Dec): Dec`; `subDec`; `mulDec`; `divDec(n: Dec, d: Dec, scale?: number /* default 18 */): Dec`; `cmpDec(a: Dec, b: Dec): number`; `adjustDecimals(raw: bigint, decimals: number): Dec` (human units, decimal-string, never float); `q6464ToHuman(x64: bigint, decimals: number): Dec`; `sqrtPriceX64ToPrice(sqrtPriceX64: bigint, decimalsA: number, decimalsB: number): Dec` (= `(sqrtPrice/2^64)^2 × 10^(decimalsA − decimalsB)`); `priceToSqrtPriceX64(P: Dec, decimalsA: number, decimalsB: number): bigint`; `priceToTickIndex(P: Dec): number` (= `ln(P)/ln(1.0001)`, floor); `tickIndexToPrice(tick: number): Dec`. All arithmetic uses a decimal implementation over bigint scaled integers (no floats in any kernel value).

- [ ] **Step 1 (RED): `tests/econ/units.test.ts`** — the §10.1 "Decimal normalization" row: a 6-, an 8- and a 9-decimal fixture of the same economic amount (`1234.5` human) produce `adjustDecimals` values `1234500000`, `123450000000`, `1234500000000` raw whose human `Dec` is identical `"1234.5"`; "Tick/sqrt-price conversion": for `P = "100"`, `sqrtPriceX64ToPrice(priceToSqrtPriceX64("100", 6, 6), 6, 6)` round-trips to `"100"`; `priceToTickIndex("100")` = `46054` (ln 100 / ln 1.0001 = 46054.0044, floor); cross-check `tickIndexToPrice(priceToTickIndex(P))` within 1bp of `P`; `sqrtPriceX64ToPrice` matches the value computed by `@orca-so/whirlpools-core` price utilities for the same input (import the core package in the test — pinned since Task 3); `divDec("1","3")` = `"0.333333333333333333"` (18-scale). Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/econ/units.ts` (bigint-scaled decimal helpers; document scale constant `DEC_SCALE = 18`). Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/econ/units.ts tests/econ/units.test.ts && git commit -m "feat: verified decimal path and price/tick conversions"`

### Task 9: CLMM position token amounts and principal value

**Files:**
- Create: `src/econ/position.ts`
- Test: `tests/econ/position.test.ts`

**Interfaces:**
- Consumes: `Dec`, `mulDec`, `addDec`, `subDec`, `divDec`, `adjustDecimals` (Task 8).
- Produces: `positionAmounts(L: bigint, s: bigint, sL: bigint, sU: bigint, decimalsA: number, decimalsB: number): { amountARaw: bigint; amountBRaw: bigint; vLpB: Dec }` — `x = L×(1/s_c − 1/sU)`, `y = L×(s_c − sL)` in raw units with `s_c = clamp(s, sL, sU)`; `vLpB = xP + y` human B units.

- [ ] **Step 1 (RED): `tests/econ/position.test.ts`** — the §10.1 "CLMM center/boundary amounts" and "Liquidity scaling" rows with this fixture: `L = 10^12` raw, 6/6 decimals, `P0 = "100"` (s = `10×2^64`), bounds 50/200 (sL, sU). Assertions: at center, `vLpB` ≈ `"5857864.376269"` (rel tol 1e-12) and `mulDec(xHuman, "100") == yHuman` at rel tol 1e-12 (symmetry at the geometric center; controller ruling 2026-12-05: exact identity exists only in unrounded rationals — independent fixed-point roundings of irrational-derived quotients never commute with ×100); at `P = 50` (lower bound) `amountBRaw === 0n`; at `P = 200` (upper) `amountARaw === 0n`; below 50 stays all-A, above 200 stays all-B; doubling `L` doubles both raw amounts within one raw granule (`|2a − a2| ≤ 1`), doubles `vLpB` exactly at rel tol 1e-12 (computed at internal 18-digit precision from unrounded quotients per §6.1 display-rounding-occurs-last), and leaves `sqrtPriceX64ToPrice` and every IL percentage unchanged (§6.2 boundary identity; controller ruling 2026-12-05: rounding never commutes with ×2). Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/econ/position.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/econ/position.ts tests/econ/position.test.ts && git commit -m "feat: CLMM position amounts and principal valuation"`

### Task 10: Protocol fees — LP fee fraction and fee revaluation

**Files:**
- Create: `src/econ/fees.ts`
- Test: `tests/econ/fees.test.ts`

**Interfaces:**
- Consumes: `Dec` helpers (Task 8).
- Produces: `lpFeeFraction(feeRateHundredthsBp: number, protocolFeeRateBp: number): Dec` (= `(feeRate/1_000_000) × (1 − protocolFeeRate/10_000)`); `feesOwedAtPrice(feeOwedA: Dec, feeOwedB: Dec, P: Dec): Dec` (= `F_A×P + F_B`, human units); `currentFeeEqualsOwedAtCurrent(feeOwedA, feeOwedB, P0): boolean` (display rule `F_current = F_owed(P0)`); `solToB(solLamports: bigint, solPriceUsd: Dec, bPriceUsd: Dec): Dec` — the SOL→B conversion `N_a`/`Pr_a` need (§6.1/§6.11: USD is a display conversion, never silently USDC).

- [ ] **Step 1 (RED): `tests/econ/fees.test.ts`** — §10.1 "Fee distribution": `lpFeeFraction(300, 1300)` = `"0.000261"` exactly (0.03% pool fee, 13% protocol share → documented 87% to LPs); a second row with `protocolFeeRate = 0` gives the full pool rate. §10.1 "Fee-token exposure": `feesOwedAtPrice("10", "500", "100")` = `"1500"`; at `P0 = "100"` `F_current` equals `F_owed(P0)`, at `P = "50"` it equals `"1000"` — base-denominated fees revalue at every scenario price, never only at current. `solToB(5_000_000n, "150", "1")` = `"0.75"` (0.005 SOL × $150; 5000 lamports would be `"0.00075"`). Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/econ/fees.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/econ/fees.ts tests/econ/fees.test.ts && git commit -m "feat: LP fee fraction, fee revaluation and SOL conversion"`

### Task 11: Interval-censored time-in-range

**Files:**
- Create: `src/econ/tir.ts`
- Test: `tests/econ/tir.test.ts`

**Interfaces:**
- Consumes: `Dec`, `cmpDec` (Task 8).
- Produces: `type Bar = { intervalStartUtc: number; open: Dec; high: Dec; low: Dec; close: Dec; volumeB: Dec; empty: boolean; missing: boolean }` (missing bars are synthesized by the loader with `missing: true`, `volumeB: "0"`); `classifyIntervals(bars: Bar[], expectedMinutes: number, pLower: Dec, pUpper: Dec): { tirMin: Dec; tirMax: Dec; returnedCoverage: Dec; swapCoverage: Dec; missingCount: number }` — inside `1`, outside `0`, straddling `[0,1]` per §6.6; `TIR_min = count(definitely inside)/n`, `TIR_max = count(not definitely outside)/n`; empty bars classify normally with zero volume; missing bars widen (count toward `TIR_max`, not `TIR_min`) and count toward the `returnedCoverage` shortfall.

- [ ] **Step 1 (RED): `tests/econ/tir.test.ts`** — §10.1 "Time-in-range censoring" + "Empty versus missing intervals" rows with a 10-expected-minute fixture (bounds 50/200): 4 inside bars, 2 outside bars, 1 straddling bar, 1 empty bar (OHLC = previous close, inside range, `volumeB: "0"`, `empty: true`), 2 missing bars. Exact assertions in a test named `"straddling and missing minutes stay censored"`: `tirMin == "0.5"` (5/10), `tirMax == "0.8"` (8/10 — inside 4 + empty-inside 1 + straddling 1 + missing 2 are all not-definitely-outside), `returnedCoverage == "0.8"`, `swapCoverage == "0.7"`, `missingCount == 2`; the straddling bar never yields a point estimate (its contribution is `[0,1]`, reflected only in the min/max gap); a second test `"candidate range intervals reclassify"` re-runs classification with proposed bounds `[70.710678, 141.4213561]` and asserts the same bars classify against the new bounds, not the old result. Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/econ/tir.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/econ/tir.ts tests/econ/tir.test.ts && git commit -m "feat: interval-censored time-in-range with empty/missing distinction"`

### Task 12: Volume windows, quantiles and fee income

**Files:**
- Create: `src/econ/volume.ts`
- Test: `tests/econ/volume.test.ts`

**Interfaces:**
- Consumes: `Bar` (Task 11), `lpFeeFraction` (Task 10).
- Produces: `type Window = { startUtc: number; bars: Bar[] }`; `completeWindows(bars: Bar[], windowDays: number = 7): Window[]` — **returns only complete windows**: nonoverlapping 7-day UTC windows where every expected minute exists (any missing bar makes its window incomplete, and incomplete windows never appear in the result); `volumeQuantiles(windows: Window[]): { q25: Dec; q50: Dec; q75: Dec } | null` (null when fewer than `completeWindowsMin` = 4 inputs; linear interpolation on sorted window volumes); `feeIncomeAt(volumeB: Dec, fLp: Dec, share: Dec, tir: Dec, coverage: Dec, endpointEligible: boolean): Dec` (= `I_a × V^q × f_LP × s_a × t × c`).

- [ ] **Step 1 (RED): `tests/econ/volume.test.ts`** — 4 complete windows of volumes `[100, 200, 300, 400]` + 1 window containing a missing bar: `completeWindows` returns exactly the 4 complete ones (`length === 4`), quantiles are `"175"`, `"250"`, `"325"`; with only 3 complete windows the result is `null`. §10.1 "Out-of-range fees": `feeIncomeAt("1000000", "0.000261", "0.02", "0.75", "1", false)` = `"0"` while eligible `true` gives `"3.915"`. Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/econ/volume.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/econ/volume.ts tests/econ/volume.test.ts && git commit -m "feat: complete windows, volume quantiles, endpoint-gated fee income"`

### Task 13: Bounded anomaly sampling

**Files:**
- Create: `src/econ/anomaly.ts`
- Test: `tests/econ/anomaly.test.ts`

**Interfaces:**
- Consumes: `Dec`, `cmpDec` (Task 8).
- Produces: `export type AnomalyResult = { fraction: Dec | null; tradesValidated: number; notionalMismatchPct: Dec; supported: boolean; reasons: string[] }`; `type Trade = { tradeId: string; inputMint: string; amountInRaw: bigint; amountOutRaw: bigint; blockTimeUtc: number; anomalous: boolean }`; `analyzeAnomalySample(trades: Trade[], candleByMinute: Map<number, { low: Dec; high: Dec }>, priceBperA: (t: Trade) => Dec, ohlcvVolumeB: Dec, sampledWindowVolumeB: Dec): AnomalyResult` — ≥99% of sampled trades within candle low/high ±0.1%, sampled notional within 2% of OHLCV volume **for the actual sampled sub-window**, anomaly adjustment only as the sensitivity range `[V_ohlc × (1 − fraction), V_ohlc]`; caps or failed checks → `supported: false` (caller maps to `ANOMALY_UNSUPPORTED`).

- [ ] **Step 1 (RED): `tests/econ/anomaly.test.ts`** — §10.1 "Live anomaly handling" (fixture-mode values): 100 trades, 99 within their candle ±0.1%, 1 outside; anomalous notional 5000 of 990000 total → `fraction ≈ "0.00505"`; notional 990000 vs sub-window OHLCV 1000000 → `notionalMismatchPct == "1"` (≤2% so supported); 5 trades outside → `supported: false` with reason listing the <99% validity; a 25,000-trade input is capped at 3000 (`reasons` includes `"page_cap"`). Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/econ/anomaly.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/econ/anomaly.ts tests/econ/anomaly.test.ts && git commit -m "feat: bounded anomaly sampling with sub-window reconciliation"`

### Task 14: Emissions reward modeling

**Files:**
- Create: `src/econ/rewards.ts`
- Test: `tests/econ/rewards.test.ts`

**Interfaces:**
- Consumes: `Dec`, `q6464ToHuman` (Task 8), `RewardModelingStateSchema` (Task 5).
- Produces: `type RewardState = { mint: string; decimals: number; emissionsPerSecondX64: bigint; vaultBalanceRaw: bigint; priceUsd: Dec | null; programSupported: boolean; isQuoteToken: boolean }`; `rewardModelingStates(rewards: RewardState[], priceUsdB: Dec): { states: RewardModelingState[]; blocked: "REWARD_VALUATION_UNSUPPORTED" | null }` — uninitialized/zero-emission slots are normal state contributing 0, never failures; an active reward with `priceUsd === null` or unsupported program sets `blocked`; `rewardIncomeAt(states, share: Dec, tir: Dec, coverage: Dec, endpointEligible: boolean, horizonSeconds: number): { totalB: Dec; perRewardB: Dec[]; excludedReasons: string[] }` with `R_h = Σ I_a × s_a × t × c × min(r_emis × T_h, bal) × v_R`, `v_R = priceUSD(reward)/priceUSD(B)`, `v_R = 1` for a quote-token reward, runway cap before the LP share.

- [ ] **Step 1 (RED): `tests/econ/rewards.test.ts`** — §10.1 rows, fixture: one active reward, `emissionsPerSecondX64` encoding 1 human token/s (decimals 6), horizon 604800s, vault balance 300000000000 raw (=300000 human) → pool-level emission capped at 300000 < 604800; `share = "0.02"`, `tir = "0.75"`, `coverage = "1"`, `v_R = "0.5"` (reward $0.50, B $1) → `totalB == "2250"` exactly. Assertions: doubling share to `"0.04"` doubles income to `"4500"` (pro-rata); a zero-emission and an uninitialized (`mint` default) slot contribute `"0"` and carry `state: "modeled"` — never an error; runway truncation proven by the cap (uncapped pool emission would be 604800 tokens, worth 604800 × 0.015 × 0.5 = 4536 B at the same factors — the vault cap holds income at 2250 B); `priceUsd: null` on the active reward → `blocked === "REWARD_VALUATION_UNSUPPORTED"`; `programSupported: false` → disclosed exclusion in `excludedReasons`, never a fabricated APY; `endpointEligible: false` → `"0"` (§10.1 "Endpoint-outside fees": zero fees **and** zero rewards); quote-token reward gives `v_R = 1`. Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/econ/rewards.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/econ/rewards.ts tests/econ/rewards.test.ts && git commit -m "feat: emissions reward modeling with runway cap and fail-closed valuation"`

### Task 15: Baselines, divergence loss and the LVR diagnostic

**Files:**
- Create: `src/econ/baselines.ts`, `src/econ/lvr.ts`
- Modify: `src/econ/units.ts` (+`sqrtDec(a: Dec, scale?: number): Dec`)
- Test: `tests/econ/baselines.test.ts`, `tests/econ/lvr.test.ts`

**Interfaces:**
- Consumes: `Dec` helpers, `mulDec`, `divDec`, `sqrtDec` (Task 8).
- Produces: `hodlValue(x0: Dec, y0: Dec, P: Dec): Dec`; `ilAndPct(vLp: Dec, vHodl: Dec): { il: Dec; ilPct: Dec }`; `passiveValue(v0: Dec, P: Dec, P0: Dec): Dec` (= `V0 × √(P/P0)`); `hodlScope(openingTimeUtc: number | null): { depositHodlAllowed: boolean }` — consumed by Task 37's arms builder: `null` permits current-composition scenarios and blocks original-deposit HODL. LVR: `lvrCoverageGate(bars: Bar[]): { enabled: boolean; reason?: string }` — enabled iff swap coverage ≥ 80% over seven days **and** ≥3 distinct UTC days with data (§6.9, ADR-11 row 7); `realizedDailyVariance(logReturns: number[]): number | null`; `lvrRateBPerSecond(sigmaDay2: number, L: bigint, P: Dec): Dec` (= `σ² × L × √P / 4` — L as raw bigint, converted internally, never a float in a hashed value); `dVLpDp(L: bigint, s: bigint, sL: bigint, sU: bigint): Dec` (analytic derivative for the finite-difference check); `breakEvenVolume(lvrRate: Dec, fLp: Dec, s0: Dec, tir: Dec, coverage: Dec): Dec | null` (null when any denominator factor is 0 — labeled meaningless); `finalValue(pathValue: Dec, lvr: Dec | null): Dec` returns `pathValue` unchanged regardless of `lvr` (LVR never subtracted — the no-double-count guarantee).

- [ ] **Step 1 (RED): `tests/econ/baselines.test.ts`** — §10.1 "Constant-product IL": `ilAndPct` at `r = P/P0 ∈ {0.25, 0.5, 2, 4}` gives `ilPct` = `"-0.2"`, `"-0.057191"`, `"-0.057191"`, `"-0.2"` (2√r/(1+r) − 1, 6-decimal tolerance) and `0` at `r = 1`; "Passive baseline": `passiveValue("1000", "100", "100") == "1000"` and `passiveValue("1000", "400", "100") == "2000"`; opening-time boundary: `hodlScope(null)` → `depositHodlAllowed: false` while current-composition HODL remains evaluated (assert the boolean only — the exclusion note is carried by Task 37's `excludedComponents`). Run — Expected: FAIL.

- [ ] **Step 2 (RED): `tests/econ/lvr.test.ts`** — §10.1 rows: constant-product special case — on an in-range constant-product position (L in raw, P, bounds from the Task 9 fixture scaled to full-range) `lvrRateBPerSecond(sigmaDay2, L, P)` matches `sigmaDay2 × V / 8` within 1e-12 rel; zero volatility → 0; out-of-range (`dx/dP = 0`) → 0; finite-difference check — numeric `(positionAmounts(L, s+δ, …).vLpB − positionAmounts(L, s−δ, …).vLpB)/2δ` vs `dVLpDp` agree within 1e-6 rel; `finalValue("5857.86", "123.45") == "5857.86"`; `lvrCoverageGate` — 7 days at 85% swap coverage across 5 UTC days → `{ enabled: true }`; 75% coverage → `{ enabled: false, reason }`. Run — Expected: FAIL.

- [ ] **Step 3 (GREEN): implement** both modules + `sqrtDec`. Run — Expected: PASS.

- [ ] **Step 4: Commit** — `git add src/econ tests/econ && git commit -m "feat: HODL/passive baselines, divergence loss, LVR diagnostic and coverage gate"`

### Task 16: Liquidity share, exposure policy and policy config

**Files:**
- Create: `src/econ/policy.ts`, `src/econ/share.ts`, `config/policy.json`
- Test: `tests/econ/policy.test.ts`, `tests/econ/share.test.ts`

**Interfaces:**
- Consumes: `Dec`, `cmpDec` (Task 8).
- Produces: `config/policy.json` with the exact §6.15/§6.10 defaults: `maxActiveLiquidityShareWarn: 0.10`, `maxActiveLiquidityShareBlock: 0.25`, `singleTokenRangeExposure: 0.995`, `residualCapOfPrincipal: 0.50`, `liquidityGrowthEpsilon: 0.05`, `slotLagMax: 2`, `sourceAgeSeconds: 90`, `snapshotMaxAttempts: 3`, `snapshotWindowSeconds: 90`, `materialityDeltaLnP: 0.001`, `materialityLOtherRel: 0.02`, `materialityFeeGrowthRel: 0.01`, `ohlcvLagCapMaxSeconds: 300`, `ohlcvLagSlackSeconds: 60`, `returnedCoverageMin: 0.90`, `swapCoverageMin: 0.50`, `swapCoverageLvrMin: 0.80`, `completeWindowsMin: 4`, `lvrMinUtcDays: 3`, `slippageToleranceBps: 50`, `reduceFractions: [0.25, 0.5, 0.75]`, `centerGridStep: 0.005`, `centerGridJ: [-4,-3,-2,-1,0,1,2,3,4]`, `minDiscoveryActiveShare: 0.001`; `loadPolicy(): Policy` (typed, parsed once, cached); `exposureShares(amountAHuman: Dec, amountBHuman: Dec, vLp: Dec, priceB: Dec): { aPct: Dec | "UNKNOWN"; bPct: Dec | "UNKNOWN" }` (zero denominator → `"UNKNOWN"`, never `"0"`); `evaluatePolicy(state: { s0: Dec; exposure: { aPct: Dec | "UNKNOWN"; bPct: Dec | "UNKNOWN" }; vLp: Dec }): { warnings: ReceiptWarning[]; rebalanceBlocked: boolean }`. Share module (§6.5): `otherLiquidity(poolActiveL: bigint, positionLIfActive: bigint): bigint` (= `L_pool − L_if_active`); `postActionShare(activeLAfter: bigint, otherL: bigint, inRange: boolean): Dec` (= `activeLAfter / (otherL + activeLAfter)`, `"0"` when out of range) — consumed by Task 18 (search), Task 19 (arm shares) and Task 37 (arms builder).

- [ ] **Step 1 (RED): `tests/econ/policy.test.ts`** — §10.1 "Exposure-policy reduction" with all four boundary rows: `s0 = "0.10"` → no warning (warn is strictly above 10%); `s0 = "0.11"` → `ACTIVE_SHARE_WARNING`, `rebalanceBlocked: false`; `s0 = "0.25"` → `ACTIVE_SHARE_WARNING` only (block is strictly above 25%); `s0 = "0.26"` → `ACTIVE_SHARE_UNSUPPORTED`, `rebalanceBlocked: true`; exposure 0.994 in token A → no single-token warning; 0.995 → `SINGLE_TOKEN_RANGE_EXPOSURE` warning-only (no action cap — REDUCE cannot cure it); zero `vLp` → both shares `"UNKNOWN"`. Run — Expected: FAIL.

- [ ] **Step 2 (RED): `tests/econ/share.test.ts`** — the §10.1 "Post-action liquidity share" row, named `"post-action share updates numerator and denominator"`: pool active liquidity 1000, position 100 in range → `otherLiquidity` = `900n`, share = `"0.1"`; after rebalance to `L' = 105` → `postActionShare(105n, 900n, true)` = `"0.104478"`; after a 25% reduce (`L = 75`) → `postActionShare(75n, 900n, true)` = `"0.076923"`; out of range → `"0"` regardless of magnitudes. Run — Expected: FAIL.

- [ ] **Step 3 (GREEN): implement** both modules + config. Run — Expected: PASS.

- [ ] **Step 4: Commit** — `git add config src/econ tests/econ && git commit -m "feat: liquidity share rules, exposure policy and policy config"`

### Task 17: Action costs

**Files:**
- Create: `src/econ/costs.ts`
- Test: `tests/econ/costs.test.ts`

**Interfaces:**
- Consumes: `Dec` helpers (Task 8), `loadPolicy` (Task 16), `solToB` (Task 10).
- Produces: `type CostInputs = { action: Action; networkFeeLamports: bigint; solPriceUsd: Dec; bPriceUsd: Dec; priorityFeeP50B: Dec; priorityFeeP95B: Dec; rentNonrefundableB: Dec; principalAffectedB: Dec; rStale: Dec | null; projectedFeeRatePerSecondB: Dec; measuredSlotSeconds: Dec }`; `actionCosts(inputs: CostInputs, level: "low" | "base" | "high"): { networkB: Dec; priorityB: Dec; rentNonrefundableB: Dec; executionAllowanceB: Dec; downtimeB: Dec; totalB: Dec; allowanceRange: [Dec, Dec] | null; slotGapSlots: 1 | 2 }` — the three cost levels are pinned (Plan decisions): **low** = p50 + allowance 0 + one-slot gap; **base** = p50 + allowance E + one-slot; **high** = p95 + allowance 2E + two-slot; `E = V_a × max(r_stale, 50bps)` with range `[0, 2E]` for REBALANCE only; REDUCE/EXIT always `executionAllowanceB = "0"`, `allowanceRange = null`; WAIT all-zero; `networkB = solToB(networkFeeLamports, …)`.

- [ ] **Step 1 (RED): `tests/econ/costs.test.ts`** — §10.1 "Cost overlap and zero allowances": REBALANCE with `principalAffectedB = "100000"`, `rStale = "0.002"` → base level `E == "500"` (50bps floor wins over 20bps), `allowanceRange == ["0","1000"]`; `rStale = "0.02"` → `E == "2000"` (market move wins — `max()` avoids double-count); REDUCE and EXIT at every level always `executionAllowanceB == "0"` and `allowanceRange === null`; WAIT totals all `"0"`; downtime: rate `"0.00005"` B/s × `"0.4"` s × 1 slot = `"0.00002"` (base) and × 2 slots = `"0.00004"` (high); high level uses p95 (assert `priorityB` equals the p95 input). Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/econ/costs.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/econ/costs.ts tests/econ/costs.test.ts && git commit -m "feat: all-in action costs with pinned cost levels"`

### Task 18: Inventory-constrained REBALANCE search

**Files:**
- Create: `src/econ/rebalance.ts`
- Test: `tests/econ/rebalance.test.ts`

**Interfaces:**
- Consumes: `loadPolicy` (Task 16), `postActionShare` (Task 16), `Dec` helpers, `priceToTickIndex`/`tickIndexToPrice` (Task 8).
- Produces: `type RangeQuote = { liquidity: bigint; deployedARaw: bigint; deployedBRaw: bigint; residualARaw: bigint; residualBRaw: bigint; rentLamports: bigint }`; `type RangeQuoter = (lowerTick: number, upperTick: number, inventoryARaw: bigint, inventoryBRaw: bigint) => RangeQuote` — **the adapter seam**: unit tests inject a deterministic proportional fake quoter; the production quoter is `orcaRangeQuoter` in `src/providers/orca-quotes.ts` (Task 37) and must satisfy this exact interface; `searchRebalance(input: { inventoryARaw: bigint; inventoryBRaw: bigint; currentLiquidityL: bigint; otherL: bigint; P0: Dec; currentLowerTick: number; currentUpperTick: number; tickSpacing: number; principalValueB: Dec; quote: RangeQuoter }): { feasible: true; j: number; lowerTick: number; upperTick: number; quote: RangeQuote; deployedValueB: Dec; shareAfter: Dec } | { feasible: false; reason: "REBALANCE_INFEASIBLE_RESIDUAL"; bestAttempt: { j: number; residualValueB: Dec; reason: string } }` — center grid `P0×(1+0.005j)`, j ∈ −4…4, width preserved, lower tick floor / upper tick ceil to `tickSpacing`, feasibility `0 < L' ≤ 1.05L` and `residualValue ≤ 50% × principalValueB`, maximize deployed value, ties by smallest `|j|` then lower tick; `shareAfter = postActionShare(L', otherL, inRange)` using the §6.5 denominator rule with the caller-supplied `otherL`.

- [ ] **Step 1 (RED): `tests/econ/rebalance.test.ts`** — §10.1 "Inventory-constrained range search" with the fake quoter (deploys all inventory proportionally, keeps 2% residual as tokens at price): a feasible in-range inventory finds `j = 0`, `0 < L' ≤ 1.05L`, `residualValue ≤ 50%`, and `shareAfter` reflects the new numerator **and** denominator (not the pre-action share); principal-only discipline — the inventory arguments are close-quote outputs by construction, asserted by a test that a larger `inventoryARaw` only widens feasibility, never changes `P0`, bounds or verdict inputs; tie-break fixture — fake quoter crafted so `j = −1` and `j = +1` produce equal deployed value → search returns `j = −1` (smaller `|j|` wins first, then lower tick); an out-of-range all-A inventory at `P0` yields `feasible: false`, reason `REBALANCE_INFEASIBLE_RESIDUAL`, with `bestAttempt` reporting the best (smallest) residual value attempted across the grid. Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/econ/rebalance.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/econ/rebalance.ts tests/econ/rebalance.test.ts && git commit -m "feat: mix-and-match rebalance search with residual cap and tie-breaks"`

### Task 19: Paired scenario cells and action net values

**Files:**
- Create: `src/econ/netvalues.ts`, `src/econ/scenarios.ts`
- Test: `tests/econ/conservation.test.ts`, `tests/econ/cells.test.ts`

**Interfaces:**
- Consumes: Tasks 8–18 modules (all signatures above), `hashScope` (Task 4), `ArmEconomicsSchema`/`ScenarioCellSchema` (Task 5).
- Produces: `type ArmEconomics = z.infer<typeof ArmEconomicsSchema>` (per-arm inputs: bounds, liquidity, shareAfter, tir triple, withdrawn/residual, candidate, costsByLevel, reasons, warnings); `corePriceSet(P0: Dec, pLower: Dec, pUpper: Dec, low7: Dec, high7: Dec): Dec[]` (= deduplicated sorted `{P0, pLower, pUpper, 0.95P0, 1.05P0, 0.85P0, 1.15P0, 0.70P0, 1.30P0, low7, high7}`); `stressPriceSet(core: Dec[], candidateBounds: [Dec, Dec], currentBounds: [Dec, Dec]): Dec[]` (adds candidate bounds, just-outside-current = bounds×(1±0.001), just-outside-candidate; 30-day extremes appended by the caller when available); `type CellContext = { price: Dec; volumeQ: "0.25" | "0.50" | "0.75"; tirLevel: "min" | "mid" | "max"; coverage: Dec; costLevel: "low" | "base" | "high"; anomalyLevel: "observed" | "adjusted" }`; `buildPairedCells(input: { arms: Record<Action, ArmEconomics>; corePrices: Dec[]; stressPrices: Dec[]; feesOwed: { a: Dec; b: Dec }; topUp: { A: Dec; B: Dec } | null; horizonDays: number; seriesCounts: { inside: number; outside: number; straddling: number; missing: number } }): ScenarioCell[]` — `feesOwed` is the raw pair so each cell revalues `F_owed(P_h) = feesOwedAtPrice(a, b, cell.price)` per §6.3; the receipt-level `priceSeries`/`seriesCounts`/`coverageDays`/`anomaly`/`tokenRisk`/`horizonDays`/`horizonDisclosure` are stamped onto the receipt by Task 37 from `MarketData` — cells paired by name and level across arms (same price, q, TIR **level**, coverage, cost level, anomaly level; per-arm TIR *values* may differ); core cells use `q = "0.50"`, coverage `"1"`, TIR mid, base cost, `anomalyLevel: "observed"` only; stress cells additionally cross `anomalyLevel ∈ {"observed", "adjusted"}` (§10.3: the anomaly range `[V×(1−fraction), V]` enters as the adjusted level's volume scenario); `netValue(arm: Action, ctx: CellContext, e: ArmEconomics, carry: { feesOwedAtPrice: Dec; topUpValue: Dec }): Dec` per §6.13 formulas (`NV_exit` has no `V_LP` term; `F_owed(P_h)` exactly once per arm; `U` identical in every arm; `NV_rebalance` adds residual value and subtracts `C_rebalance`; REDUCE subtracts `C_reduce` and adds withdrawn value; EXIT subtracts `C_exit` and adds withdrawn value).

- [ ] **Step 1 (RED): `tests/econ/conservation.test.ts`** — §10.1 "Rebalance inventory conservation" in a test named `"rebalance vs wait conserved at P0"`: at `P0`, zero fee/reward/cost inputs, the fake quoter of Task 18 (2% residual): `subDec(netValue("REBALANCE", …), netValue("WAIT", …)) == "0"`; `F_owed` appears exactly once — flip `feesOwed` from `{ a: "0", b: "0" }` to `{ a: "5", b: "500" }` — worth exactly 1000 at `P0 = 100` — and both net values shift by exactly `+1000` (delta unchanged); top-up cancellation — set `topUp = { A: "5", B: "500" }`: every arm's `netValue` shifts by the identical `U` and **every Δ is unchanged bit-for-bit**. Run — Expected: FAIL.

- [ ] **Step 2 (RED): `tests/econ/cells.test.ts`** — §10.1 "Scenario pairing": `buildPairedCells` output has, for each `(price, q, tirLevel, coverage, costLevel, anomalyLevel)` tuple, one cell per arm with identical `ctx` fields and per-arm incomes; core cells (`core: true`) exist only at `q = "0.50"`, coverage `"1"`, TIR mid, base cost, `anomalyLevel: "observed"`; proposed bounds and just-outside points never appear in `corePriceSet` output; adjusted-anomaly cells exist only in the stress set; EXIT cells have `feeIncome == "0"` and `rewardIncome == "0"`; every cell carries the `series` counts. Run — Expected: FAIL.

- [ ] **Step 3 (GREEN): implement** both modules. Run — Expected: PASS.

- [ ] **Step 4: Commit** — `git add src/econ tests/econ && git commit -m "feat: paired scenario cells and net values with conservation discipline"`

### Task 20: Verdict rule, precedence and inspection selection

**Files:**
- Create: `src/econ/verdict.ts`
- Test: `tests/econ/verdict.test.ts`, `tests/econ/property.test.ts`

**Interfaces:**
- Consumes: `ScenarioCell[]` (Task 19), `loadPolicy`/`evaluatePolicy` (Task 16), `loadCaps`/`toleranceTau`/`oneMinuteP95Bps` (Task 7).
- Produces: `decideVerdict(input: { cells: ScenarioCell[]; perArmReasons: Partial<Record<Action, PerArmReason[]>>; policy: { warnings: ReceiptWarning[]; rebalanceBlocked: boolean }; policyExitAllowed: boolean }): { outcome: VerdictOutcome; confidence: ConfidenceCategory; selectedAction: Action; inspectTarget: Action; failingCells: string[] }` — §6.14 rules and precedence; `type GateFailure = { code: TerminalFailureCode; measured?: string; threshold?: string }`; `evaluateGateFailures(checks: GateFailure[]): GateFailure | null` (first failure wins, mapped to typed failure **never a verdict**); `failureWithNext(code: TerminalFailureCode, measured?: string, threshold?: string): TypedFailure` — fills the §5.2 `next` sentence per code (e.g. `DATA_COVERAGE_INSUFFICIENT` → "Re-run when fresher data is available; if the measured cap still fails before Day 7, this is a re-target decision."); `checkThresholds(input: { returnedCoverage: Dec; swapCoverage: Dec; completeWindows: number; lagSeconds: number; caps: Day1Caps; priceGapBps: Dec; tauBps: Dec }): GateFailure[]` implementing the §6.15 rows (`INSUFFICIENT_HISTORY`, `DATA_COVERAGE_INSUFFICIENT`, window minimum, `POOL_PRICE_MISMATCH`); `inspectionSelection(verdict: { outcome; selectedAction }): Action` (best eligible non-WAIT arm by precedence; none → `"EXIT"` = `INSPECT_EXIT`); `evaluationScope(inputs, cells, baselines): Record<string, JsonValue>` and `verdictScope(receipt): Record<string, JsonValue>` — the frozen §4 hash scopes; `verdictScope` excludes inspect/exit fields by construction.

- [ ] **Step 1 (RED): `tests/econ/verdict.test.ts`** — §10.1 "Verdict dominance": synthetic Δ grids give exactly `REBALANCE` + `"robust"` (all core positive, no negative stress), `REBALANCE` + `"conditional"` (one negative stress cell, `failingCells` names it), `UNCERTAIN` (mixed core), `WAIT` (all core nonpositive, no policy override); policy-driven EXIT/REDUCE outranks a positive REBALANCE (precedence test); **a test named `"gate failure yields typed failure, never WAIT"`** — `evaluateGateFailures([{ code: "SNAPSHOT_UNSTABLE" }])` returns the failure and the pipeline helper `outcomeOrFailure(cells, gateFailure)` returns `{ class: "typed_failure" }` with `next` filled by `failureWithNext`; "Exit at unchanged price" — with zero future fees/costs `netValue("EXIT", ctx@P0)` equals current total value, no phantom improvement; "Risk-driven reduction" — a share breach yields REDUCE at the smallest sufficient tested fraction, recorded as policy-driven, never a profit claim; a test named `"replay reproduces hashes bit-identically"` — `verdictScope` over the same receipt scope twice is bit-identical via `hashScope`, adding an inspect field to the receipt object does not change `hashScope(verdictScope(receipt))` because the scope builder excludes it. Run — Expected: FAIL.

- [ ] **Step 2 (RED): `tests/econ/property.test.ts`** — fast-check: conservation under random inventories (residual-free fake quoters, assert `Δ_rebalance == 0` at P0); verdict dominance under randomized cell grids (label monotonicity); pairing discipline (no cell tuple mixes TIR levels or anomaly levels); hash stability under key reordering (via `canonicalJson`); single-token boundary behavior (at/below lower `y == 0`, at/above upper `x == 0` for random L/bounds). Run — Expected: FAIL.

- [ ] **Step 3 (GREEN): implement** `src/econ/verdict.ts`. Run both suites — Expected: PASS.

- [ ] **Step 4: Commit** — `git add src/econ tests/econ && git commit -m "feat: verdict rule, precedence, thresholds and property invariants"`

### Task 21: **BATCH-BOUNDARY:** batch 1 close — economics kernel

**BATCH-BOUNDARY:** batch 1 close — economics kernel (controller-run; implementers never push)

- [ ] **Step 1:** In the worktree: `pnpm test && pnpm lint && pnpm typecheck && pnpm build` — all green.
- [ ] **Step 2:** `git push -u origin feat/lpverdict-build`; verify the newest `READY` deployment (`vercel ls lpverdict --scope rectors-primary-workspace --format json`, first entry whose ref is the branch) with `vercel inspect <url>`; record two facts in the ledger: whether the Vercel Framework Preset is no longer "Other" (if still "Other", add the dashboard change to the next RECTOR ask) and the deployment's runtime Node version (expected 26.x; mismatch → RECTOR-gated dashboard change).
- [ ] **Step 3:** Preview checks: `vercel curl https://<preview-url>/` returns HTML 200.
- [ ] **Step 4:** `gh pr create --repo RECTOR-LABS/lpverdict --base main --head feat/lpverdict-build --title "lpverdict: batch 1 — economics kernel" --body-file <WS>/pr-body-batch-1.md` then `gh pr merge <n> --repo RECTOR-LABS/lpverdict --merge` (never squash, branch kept).
- [ ] **Step 5:** `vercel inspect https://lpverdict.vercel.app --scope rectors-primary-workspace` → `Ready`; `vercel curl https://lpverdict.vercel.app/` returns HTML.
- [ ] **Step 6:** Record the free-tier baseline in the ledger: `GET /key` quota delta since lane start (expected ≈ the G2 gate's live spend from Task 7 — roughly 40–60 calls: 30 lag samples plus coverage/retention pagination; the ≤25-typical-run budget applies to verdict runs, not gates), note Turso not yet provisioned.
- [ ] **Step 7:** `git -C <primary checkout> pull --ff-only`, then `L.markTaskDone('lpverdict', 21, 'batch 1 merged: <PR #>')`.

---

## Phase 2 — RPC, storage and pipeline (fixture-tested; live work follows the gates)

### Task 22: Solana RPC adapter with allowlist, snapshot consistency and fixture mode

**Files:**
- Create: `src/providers/rpc.ts`, `fixtures/rpc/.gitkeep`
- Test: `tests/providers/rpc.test.ts`

**Interfaces:**
- Consumes: `loadPolicy` (Task 16), `dotenv` (Task 2).
- Produces: `class RpcClient { constructor(endpoint: string, allowlistOrigins: string[]) }` with a static factory `RpcClient.fromEnv(): RpcClient` — reads `SOLANA_RPC_URL` + `SOLANA_RPC_ALLOWLIST`, and when `LPVERDICT_FIXTURE_DIR` is set returns a fixture-backed client that serves account data from `fixtures/rpc/<name>.json` files (synthesized blobs, Task 24's set) with a scripted slot sequence, making no network call. The constructor throws `Error("rpc endpoint not allowlisted")` unless the endpoint's origin matches `SOLANA_RPC_ALLOWLIST` (comma-separated; an empty-string entry counts as unset). Methods: `getMultipleAccountsSameSlot(addresses: string[]): Promise<{ slot: number; accounts: ({ data: Uint8Array; owner: string } | null)[] }>` (chunks of 100, **all chunks must report the same context.slot**, else the internal `STALE_RPC_RETRY` loop retries up to `policy.snapshotMaxAttempts` within `policy.snapshotWindowSeconds` and then throws `SnapshotUnstableError`); `getSlotFinalized(): Promise<number>`; `getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint } | null>` (null/invalid = failed lifetime estimate, never a fabricated one); `assertSlotFresh(finalizedSlot: number, accountContextSlot: number): void` (throws `StaleRpcError` when `finalized − context > policy.slotLagMax`); `getBalance(owner: string): Promise<bigint>`; `getFeeForMessage(messageBase64: string): Promise<{ lamports: bigint; slotContext: number } | null>` (null/invalid blockhash = failed estimate, never zero); `getRecentPrioritizationFees(): Promise<{ microLamportsPerCu: number }[]>`; `getTokenAccountsByOwner(owner: string, mint: string): Promise<{ amount: bigint }[]>`; `getPositionMintsByWhirlpool(whirlpool: string): Promise<string[]>` (`getProgramAccounts`, memcmp filter `whirlpool` at offset 8 in the official position layout); `simulateTransaction(txBase64: string): Promise<{ logs: string[]; unitsConsumed: number; err: unknown | null }>` with `sigVerify: false`, `replaceRecentBlockhash: true`, commitment `finalized`. This task owns `fixtures/rpc/`.

- [ ] **Step 1 (RED): `tests/providers/rpc.test.ts`** with a fake JSON-RPC transport: (a) allowlist — endpoint `https://evil.example` throws; allowlisted `https://api.mainnet.example` passes; an allowlist entry of `""` is treated as unset; (b) chunk consistency — two chunks returning context slots 100 and 101 trigger retries and, after 3 attempts, throw `SnapshotUnstableError`; identical slots succeed with merged accounts; (c) slot lag — `assertSlotFresh(103, 100)` throws (lag 3 > slotLagMax 2); `assertSlotFresh(102, 100)` passes (lag 2 is the bound); `assertSlotFresh(100, 102)` passes (negative lag); (d) `getFeeForMessage` null blockhash → `null` result, never `{ lamports: 0n }`; (e) `getLatestBlockhash` null → `null`; (f) fixture mode — with `LPVERDICT_FIXTURE_DIR` set, a scripted fixture serves the account sequence with zero network calls. Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/providers/rpc.ts` over JSON-RPC 2.0 POST bodies (the SDK is used for decode/quotes, this adapter is raw RPC). Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/providers fixtures tests/providers && git commit -m "feat: RPC adapter with allowlist, chunked consistency, blockhash and fixture mode"`

### Task 23: Storage layer — libSQL stores and migrations

**Files:**
- Create: `src/storage/store.ts`, `src/storage/migrate.ts`, `scripts/storage/migrate.ts`
- Modify: `package.json` (+`@libsql/client@0.18.0`)
- Test: `tests/storage/store.test.ts`

**Interfaces:**
- Consumes: nothing provider-side.
- Produces: `export const MIGRATIONS: string[]` (embedded, idempotent `CREATE TABLE IF NOT EXISTS` for `snapshots`, `receipts`, `gate_evidence` per the Plan decisions schema); `runMigrations(client): Promise<void>`; `interface SnapshotStore { putSnapshot(s: StoredSnapshot): Promise<void>; getSnapshot(id: string): Promise<StoredSnapshot | null>; putReceipt(id: string, kind: ReceiptKind, hash: string, payload: string): Promise<void>; hasReceipt(id: string, kind: ReceiptKind): Promise<boolean>; getReceipt(id: string, kind: ReceiptKind): Promise<StoredReceipt | null>; putGateEvidence(e: StoredGateEvidence): Promise<void> }`; `createStore(url?: string): SnapshotStore` — `url` wins, else `TURSO_DATABASE_URL` (+ `TURSO_AUTH_TOKEN`, empty string = unset), else `LOCAL_LIBSQL_FILE` or `file:./local/dev.db`; payloads are canonical JSON text; `StoredSnapshot = { snapshotId; computedAt; chainSlot; payload }`.

- [ ] **Step 1: install** — `pnpm add @libsql/client@0.18.0`.

- [ ] **Step 2 (RED): `tests/storage/store.test.ts`** against `:memory:`: migrations run twice without error and create all three tables; put/get round-trips a snapshot and a receipt preserving the payload byte-for-byte; `hasReceipt` is false before and true after `putReceipt`; `getReceipt` on a missing id returns `null`. Run — Expected: FAIL.

- [ ] **Step 3 (GREEN): implement** `src/storage/*` with `@libsql/client` (`createClient`); `scripts/storage/migrate.ts` runs migrations against whatever `createStore()` resolves (Turso bootstrap) with `dotenv/config` loaded (Task 2). Run — Expected: PASS.

- [ ] **Step 4: Commit** — `git add package.json pnpm-lock.yaml src/storage scripts/storage tests/storage && git commit -m "feat: libSQL snapshot/receipt/gate-evidence stores with embedded migrations"`

### Task 24: Position import and inventory preflight

**Files:**
- Create: `src/pipeline/import.ts`, `src/pipeline/classify.ts`, `fixtures/rpc/import-*.json` (synthesized blobs — SDK codecs encoding literal layout values)
- Test: `tests/pipeline/classify.test.ts`, `tests/pipeline/import.test.ts`

**Interfaces:**
- Consumes: `RpcClient` (Task 22), `@orca-so/whirlpools` decode/derive (Task 3 pins), `ImportRejectionReason` (Task 5). Owns the `fixtures/rpc/import-*.json` synthesized set.
- Produces: `classifyImportState(state: DecodedPositionState): ImportRejectionReason | null` — pure classifier per SPEC-BE §8.1 class (i): non-Orca program owner → `NON_ORCA_POSITION` / `NON_ORCA_PROTOCOL`; `fee_tier_index != tick_spacing` → `ADAPTIVE_FEE_POOL`; full-range ticks → `SPLASH_FULL_RANGE_POOL`; position NFT held by a program/vault address → `VAULT_OWNED_POSITION`; PositionBundle layout → `POSITION_BUNDLE`; non-transferable NFT extension → `NON_TRANSFERABLE_POSITION`; unsupported Token-2022 extension on A/B/reward mints → `UNSUPPORTED_TOKEN_EXTENSION`; owner mismatch vs supplied wallet → `OWNER_MISMATCH`; `DecodedPositionState` = `{ programOwner: string; feeTierIndex: number; tickSpacing: number; lowerTick: number; upperTick: number; nftOwner: string; nftOwnerIsUser: boolean; bundleLayout: boolean; transferable: boolean; unsupportedExtensions: string[]; mints: { a: MintState; b: MintState } }`; `importPosition(mint: string, deps): Promise<{ ok: true; position: NormalizedPosition } | { ok: false; reason: ImportRejectionReason }>` — derives the position account + Whirlpool with the SDK, reads a consistent same-slot snapshot via `RpcClient`, verifies token account/owner/mint/ordering, computes the fee-payer preflight `feePayerPreflight(owner, requiredLamports)` with `required = (network + priority + rent) × 1.1` (the §3 10% lamport buffer multiplies the whole requirement); `NormalizedPosition` carries the decoded `PositionState`/`PoolState` and the owner's recorded balance — **no close-quote here**: close/inventory quotes come from `orca-quotes` (Task 37) so the quote surface has exactly one implementation.

- [ ] **Step 1 (RED): `tests/pipeline/classify.test.ts`** — one fixture `DecodedPositionState` per rejection reason plus the valid case; assert `classifyImportState` returns exactly the listed reason and `null` only for the valid state; adaptive detection cross-check row: `feeTierIndex === tickSpacing` is fixed-fee (valid), any inequality is adaptive (§10.2 detection rule). Run — Expected: FAIL.

- [ ] **Step 2 (RED): `tests/pipeline/import.test.ts`** — fixture mode: **synthesized** account blobs under `fixtures/rpc/import-*.json` (encoded with the SDK codecs from literal layout values — never raw chain recordings) decoded with the real SDK; a valid in-range position returns `ok` with the normalized position (accounts, decimals, owner, recorded balance) and a preflight result; a vault-owned fixture returns `{ ok: false, reason: "VAULT_OWNED_POSITION" }`; the preflight arithmetic `(network + priority + rent) × 1.1` is asserted on a numeric case. Run — Expected: FAIL.

- [ ] **Step 3 (GREEN): implement** both modules. Run — Expected: PASS.

- [ ] **Step 4: Commit** — `git add src/pipeline tests/pipeline fixtures && git commit -m "feat: typed position import with inventory and fee-payer preflight"`

### Task 25: Deterministic discovery and ranking

**Files:**
- Create: `src/pipeline/discovery.ts`
- Modify: `config/policy.json` is owned by Task 16 — this task reads `minDiscoveryActiveShare` from it (no config change here)
- Test: `tests/pipeline/discovery.test.ts`

**Interfaces:**
- Consumes: `CoinGeckoClient` (Task 6), `RpcClient.getPositionMintsByWhirlpool` (Task 22), `classifyImportState` (Task 24), `minDiscoveryActiveShare` from `config/policy.json` (Task 16).
- Produces: `type DiscoveredPosition = { positionMint: string; positionAccount: string; liquidityL: bigint; activeShare: Dec; inRange: boolean; vaultOwned: boolean; transferable: boolean }`; `type PoolRanking = { poolAddress: string; volume7dB: Dec; feeTierIndex: number; tickSpacing: number; cgTracked: boolean; rejectedReason?: ImportRejectionReason }`; `type CandidateSelection = { ok: true; candidate: { pool: PoolRanking; position: DiscoveredPosition }; rejections: { poolAddress: string; reason: string }[] } | { ok: false; failure: GateFailure }` — `rejections` records every rejected pool/rank so the demo's first screen (storyboard beat 0:00–0:20) and the receipt's `DiscoveryRecord` can show the honest rejection trail; `rankPools(pools: PoolRanking[]): PoolRanking[]` (pure: 7-day volume descending, ties by pool address lexicographic; adaptive-fee/non-tracked pools carry `rejectedReason` and sort last); `selectPosition(positions: DiscoveredPosition[]): DiscoveredPosition | null` (pure: in-range, non-vault, transferable, active share > 0.10%, **largest liquidity**, tie by lexicographic position mint; vault-owned excluded before ranking); `deterministicCandidate(deps): Promise<CandidateSelection>` — first candidate passing all objective gates; on rejection fall back to the **next pool in ranked order** recording the reason; never a different position within the failed pool; no candidate → `DISCOVERY_UNSUPPORTED` typed failure.

- [ ] **Step 1 (RED): `tests/pipeline/discovery.test.ts`** — pure-fn fixtures: three pools with volumes 900/900/1000 and addresses `B…`, `A…`, `C…` → order `C, A, B` (volume desc, address tie-break); an adaptive-fee pool sorts last with `rejectedReason: "ADAPTIVE_FEE_POOL"`; position selection — two in-range positions with liquidity 100/100 and mints `Mz…`/`Ma…` → picks `Ma…`; a vault-owned position with the largest liquidity is excluded entirely; active share 0.09% excluded, 0.11% included; fallback — candidate list where pool 1's position is rejected (`vault_owned`) and pool 2 passes → result is pool 2's position with `rejections` containing `{ poolAddress: pool1, reason: "vault_owned" }`; all rejected → `{ ok: false, failure: { code: "DISCOVERY_UNSUPPORTED" } }` with the full rejection trail. Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/pipeline/discovery.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/pipeline tests/pipeline && git commit -m "feat: deterministic pool ranking and position selection with rejection trail"`

### Task 26: Snapshot pipeline with consistency loop

**Files:**
- Create: `src/pipeline/snapshot.ts`, `src/pipeline/consistency.ts`, `fixtures/scenarios/.gitkeep` (pipeline fixture root — populated by Tasks 24/26/27, consumed by fixture-mode `buildDeps()`)
- Test: `tests/pipeline/consistency.test.ts`, `tests/pipeline/snapshot.test.ts`

**Interfaces:**
- Consumes: `RpcClient` (Task 22), `classifyImportState` (Task 24), `loadPolicy` (Task 16), `hashScope`/`sha256Hex` (Task 4).
- Produces: `snapshotConsistent(before: RawSnapshot, after: RawSnapshot): { ok: boolean; code: "STALE_RPC_RETRY" | "SNAPSHOT_CHANGED"; reason: string }` — pure: position bytes identical, `|Δln P| ≤ materialityDeltaLnP`, `|ΔL_other|/L_other ≤ materialityLOtherRel`, fee-growth globals ≤1% with position checkpoints byte-identical and zero→nonzero (or reverse) material unless both zero; `takeSnapshot(deps, target): Promise<{ ok: true; snapshot: NormalizedSnapshot } | { ok: false; failure: GateFailure }>` — §5 loop (≤3 attempts / 90s, `finalized` commitment, `assertSlotFresh` at every read), reward mint + vault accounts joined in the same consistent snapshot when `reward_infos` slots are initialized, `NormalizedSnapshot` carrying `snapshotId = sha256Hex(canonicalJson({ positionMint, chainSlot, dataAsOfUtc }))` — the id changes when and only when one of those three fields changes (a new `chainSlot` or a new `dataAsOfUtc` yields a new id; that is the honest "fresh run is a new snapshot"), plus `computedAt`, `dataAsOf`, `usdAsOf`, decoded pool/position/mints/ticks/rewards; uninitialized tick state that cannot be established consistently → `{ ok: false, failure: { code: "SNAPSHOT_UNSTABLE" } }` with reason `tick_state_unsupported` — never a zero-liquidity substitution.

- [ ] **Step 1 (RED): `tests/pipeline/consistency.test.ts`** — boundary rows: price drift 9.99bps ok / 10.01bps → `SNAPSHOT_CHANGED`; `L_other` drift 1.9% ok / 2.1% → changed; fee-growth 0.9% ok / 1.1% → changed; position checkpoint byte difference → changed regardless; both fee-growth values zero → ok. Run — Expected: FAIL.

- [ ] **Step 2 (RED): `tests/pipeline/snapshot.test.ts`** — fake RPC: attempt 1 and 2 drift materially → `SNAPSHOT_CHANGED` internal, attempt 3 still drifts → `{ ok: false, failure: SNAPSHOT_UNSTABLE }`; attempts 1–2 drift, attempt 3 clean → ok with 3 recorded reads; slot lag violation at any read → immediate `STALE_RPC_RETRY` consumed; a pool with two active reward infos returns the reward mint + vault accounts in the same slot read (fake asserts all reads share one slot); `snapshotId` differs when `chainSlot` differs, is stable when nothing changes (assert on the three id inputs, not on `computedAt`). Run — Expected: FAIL.

- [ ] **Step 3 (GREEN): implement** both modules. Run — Expected: PASS.

- [ ] **Step 4: Commit** — `git add src/pipeline fixtures tests/pipeline && git commit -m "feat: bounded snapshot consistency loop with reward account join"`

### Task 27: Market-data ingestion, data-quality controls, orientation and price tolerance

**Files:**
- Create: `src/pipeline/market.ts`
- Test: `tests/pipeline/market.test.ts`

**Interfaces:**
- Consumes: `CoinGeckoClient` (Task 6), `Bar`/`classifyIntervals` (Task 11), `AnomalyResult`/`analyzeAnomalySample` (Task 13), `lvrCoverageGate` (Task 15), `loadCaps`/`oneMinuteP95Bps` (Task 7), `checkThresholds` (Task 20), `DecSchema` (Task 5).
- Produces: `type MarketData = { bars: Bar[]; completeWindows: Window[]; quantiles: { q25: Dec; q50: Dec; q75: Dec } | null; low7: Dec; high7: Dec; anomaly: AnomalyResult; coverageDays: { dayUtc: string; returnedCoverage: Dec; swapCoverage: Dec; lagSeconds: number }[]; orientation: { baseMint: string; quoteMint: string; decimalsA: number; decimalsB: number }; horizonDays: number; horizonDisclosure: string | null; tauBps: Dec; usdPrices: { solUsd: Dec; aUsd: Dec; bUsd: Dec; rewardUsds: Record<string, Dec> }; tokenRisk: { address: string; holderContext: string } | null; lvrGate: { enabled: boolean; reason?: string }; priceBperA: (t: Trade) => Dec }`; `loadMarketData(deps, pool, currentSqrtPriceX64): Promise<{ ok: true; data: MarketData } | { ok: false; failure: GateFailure }>` — OHLCV with `currency=token`, `aggregate=1`, `include_empty_intervals=true`, paginated back via `before_timestamp − 1` (≤1000 points/call, within the §7.2 run budget), missing intervals synthesized as `missing: true` bars; §7.1 orientation: map `meta.base/quote` to Orca A/B **by mint address and decimals**, never symbol — a mapping that cannot be verified blocks the affected scenarios and surfaces as UNCERTAIN-worthy typed failure (code `POOL_PRICE_MISMATCH` for the candle check, orientation failures return `{ ok: false, failure }` with `code: "POOL_PRICE_MISMATCH"` and reason `orientation_unverified`); candle-versus-now: latest completed close vs current `sqrt_price` within **τ computed from this pool's own bars** (`tauBps = toleranceTau(oneMinuteP95Bps(bars), caps.lagCapSeconds)`); per-trade check `priceBperA` = input A ? `(toRawB/fromRawA) × 10^(decimalsA−decimalsB)` : `(fromRawB/toRawA) × 10^(decimalsA−decimalsB)`, ≥99% within candle ±0.1%, notional ≤2% for the sampled sub-window; §7.3 data-quality controls as named, unit-tested functions: `validateTradeStream(trades)` (duplicate trade IDs, nonmonotonic block times, repeated timestamps), `validateCandles(bars)` (overlapping candles, repeated timestamps, missing expected bars), `assertBase58(addresses)`; token metadata sanitized as untrusted text (never rendered executable — Task 48 renders only text fields); USD prices via `GET /onchain/simple/networks/solana/token_price/<sol,a,b>` (+ reward mints) at `usdAsOf`; `GET /onchain/networks/solana/tokens/<address>/info` for holder/risk context (beta data — unknown stays unknown, never a fabricated safety grade); anomaly sample cached per UTC day in-process (module-level `Map<cacheKey, AnomalyResult>`).

- [ ] **Step 1 (RED): `tests/pipeline/market.test.ts`** — fixture mode with synthesized CoinGecko-shaped JSON under `fixtures/coingecko/`: §10.1 "Live OHLCV price vs Orca sqrt_price" — close within τ → ok, a crafted 5× τ gap → `POOL_PRICE_MISMATCH`; τ provenance — the same bars fed through `oneMinuteP95Bps` drive `data.tauBps` (assert `data.tauBps == toleranceTau(oneMinuteP95Bps(bars), caps.lagCapSeconds)`, not the caps' `r1mP95Bps`); §10.1 "Live meta.base/quote vs Orca A/B" — CG base/quote matching Orca mints maps directly; a swapped-symbol fixture (symbols reversed, mints matching Orca) still maps **by mint** and passes; a decimals-mismatched fixture fails orientation; §10.1 "Live trade volume vs OHLCV volume" + "Live anomaly handling" — the Task 13 fixture expectations re-verified through `loadMarketData`'s wiring; missing intervals produce `missing: true` bars and reduce `returnedCoverage` below 0.90 in a crafted fixture → `checkThresholds` returns `INSUFFICIENT_HISTORY`; `validateTradeStream` flags a duplicated trade ID and a nonmonotonic block; `validateCandles` flags an overlapping candle and a repeated timestamp; `assertBase58` rejects `"0x…"`; `usdPrices` and `tokenRisk` render-ready fields present. Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/pipeline/market.ts`. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/pipeline tests/pipeline && git commit -m "feat: market data with orientation, per-run tau, data-quality controls and price surfaces"`

### Task 28: Turso provisioning bootstrap (**RECTOR-GATED**, controller-carried)

**RECTOR-GATED:** Provision a Turso Cloud database through the Vercel Marketplace Free plan connected to project `lpverdict` for production, preview and development — click through the Marketplace install, or authorize the controller to run `vercel integration add tursocloud/database --name lpverdict-turso --billing-plan <free plan id> -e production -e preview -e development` in the primary checkout (claim a sandbox resource in your browser if the command asks). Controller then verifies `vercel integration list lpverdict --integration tursocloud/database --json --scope rectors-primary-workspace` (resource connected, no `claim_status: "sandbox"`) and `vercel integration resource inspect lpverdict-turso --scope rectors-primary-workspace` (Free billing plan), and records both in `$SLATE/rector-asks.md`.

**Files:**
- Create: `evidence/day-1/turso-provisioned-<date>.json`
- Modify: nothing else

**Interfaces:**
- Consumes: `runMigrations` (Task 23); env names `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` (integration-injected).
- Produces: evidence `{ verifiedAtUtc, plan: "free", connected: true, migrationsApplied: MIGRATIONS.length, smokeWriteRead: true }` — **no credential values anywhere in the file**.

- [ ] **Step 1: verify env presence without printing values** — `grep -c '^TURSO_DATABASE_URL=' ~/Documents/secret/lpverdict/.env` → `1`; same for `TURSO_AUTH_TOKEN`. Either missing (or an empty value) → report `NEEDS_CONTEXT` (RECTOR ask not yet answered).

- [ ] **Step 2: bootstrap schema on Turso** — `env -u LPVERDICT_FIXTURE_DIR pnpm tsx scripts/storage/migrate.ts` (resolves the Turso URL from env via the Task 2 dotenv loading). Expected: exits 0 printing `applied <N> migrations`.

- [ ] **Step 3: smoke write/read** — one-off `pnpm tsx -e` script: insert a `gate_evidence` row `gate: "turso-smoke"`, read it back, delete it. Expected: value identical. Never print connection details.

- [ ] **Step 4: write the evidence file and commit** — `git add evidence && git commit -m "chore: verify Turso free-tier provisioning and apply schema"`

### Task 29: **BATCH-BOUNDARY:** batch 2 close — data layer

**BATCH-BOUNDARY:** batch 2 close — data layer (controller-run; implementers never push)

- [ ] **Step 1:** In the worktree: `pnpm test && pnpm lint && pnpm typecheck && pnpm build` — all green.
- [ ] **Step 2:** `git push -u origin feat/lpverdict-build`; verify the newest `READY` branch deployment with `vercel inspect`; `vercel curl https://<preview-url>/` returns HTML 200.
- [ ] **Step 3:** `gh pr create --repo RECTOR-LABS/lpverdict --base main --head feat/lpverdict-build --title "lpverdict: batch 2 — data layer" --body-file <WS>/pr-body-batch-2.md`; `gh pr merge <n> --repo RECTOR-LABS/lpverdict --merge`.
- [ ] **Step 4:** `vercel inspect https://lpverdict.vercel.app --scope rectors-primary-workspace` → `Ready`; `vercel curl` returns HTML; `git -C <primary> pull --ff-only`; `L.markTaskDone('lpverdict', 29, 'batch 2 merged: <PR #>')`.

---

## Phase 3 — Day-1 live gates (SPEC-BE §9; every gate is one task; failures go to RECTOR, never worked around)

### Task 30: Gate G1 — deterministic candidate exists and is discoverable

**RECTOR-GATED:** Supply `SOLANA_RPC_URL` (mainnet-beta HTTPS endpoint) and `SOLANA_RPC_ALLOWLIST` into `~/Documents/secret/lpverdict/.env`; the controller syncs both to Vercel production/preview as sensitive variables (asked once, covers Tasks 30–34).

**Files:**
- Create: `scripts/gates/g1-candidate.ts`, `evidence/day-1/g1-candidate-<date>.json`
**Interfaces:** Consumes `deterministicCandidate` (Task 25), `runGate` (Task 2). Produces evidence `{ candidate: { poolAddress, positionMint, activeShare }, ranking: PoolRanking[] (top 10), rejections: [{ poolAddress, reason }] }` — sanitized (addresses only, no keys).
- [ ] **Step 1:** implement `scripts/gates/g1-candidate.ts` — runs `deterministicCandidate` against live chain + CoinGecko, prints the candidate and full ranked list with the recorded rejection trail.
- [ ] **Step 2: run** — `env -u LPVERDICT_FIXTURE_DIR pnpm tsx scripts/gates/g1-candidate.ts`. Pass criterion (SPEC-BE §9.1): "Candidate fixed-fee Orca pool with CoinGecko tracking and a transferable non-vault NFT position above `minDiscoveryActiveShare = 0.10%` exists and is discoverable." Fail action: re-target (pre-Day-7 hard stop) — the gate script sets `process.exitCode = 1` on the `"fail"` result (`runGate` itself returns and never exits, per Task 2), the lane holds and the controller surfaces the re-target decision to RECTOR.
- [ ] **Step 3: Commit** — `git add scripts/gates evidence && git commit -m "test: gate G1 candidate existence evidence"`

### Task 31: Gate G3 — orientation and reconciliation on the candidate pool

**RECTOR-GATED:** Same RPC inputs as Task 30.

**Files:** Create: `scripts/gates/g3-orientation.ts`, `evidence/day-1/g3-orientation-<date>.json`; Test: `tests/gates/g3-mapping.test.ts`
**Interfaces:** Consumes `loadMarketData` (Task 27), `analyzeAnomalySample` (Task 13), `importPosition` (Task 24), `runGate` (Task 2). Produces evidence `{ orientation: "pass", mintDecimalsMap, tradeValidityPct, notionalMismatchPct, sampledWindow }`.
- [ ] **Step 1 (RED):** `tests/gates/g3-mapping.test.ts` — `priceBperA` (Task 27's exported helper) both input directions on a fixture trade pair: input A `(toRawB/fromRawA) × 10^(decimalsA−decimalsB)` and input B `(fromRawB/toRawA) × 10^(decimalsA−decimalsB)` return the same value for a mid-candle trade. Run — Expected: FAIL, then GREEN with Task 27's helper, PASS.
- [ ] **Step 2: implement + run** — `env -u LPVERDICT_FIXTURE_DIR pnpm tsx scripts/gates/g3-orientation.ts`: mint/decimals mapping (§7.1), ≥99% sampled trades within candle ±0.1%, ≤2% notional mismatch on the actual sampled sub-window (§9.3). Fail action: re-target before Day 7.
- [ ] **Step 3: Commit** — `git add scripts/gates tests/gates evidence && git commit -m "test: gate G3 orientation and reconciliation evidence"`

### Task 32: Gate G4 — discovery capability (memcmp filter / discovery API)

**RECTOR-GATED:** Same RPC inputs as Task 30. A discovery-**provider** change additionally requires RECTOR approval before switching.

**Files:** Create: `scripts/gates/g4-discovery.ts`, `evidence/day-1/g4-discovery-<date>.json`
**Interfaces:** Consumes `RpcClient.getPositionMintsByWhirlpool` (Task 22), `runGate` (Task 2). Produces evidence `{ mechanism: "getProgramAccounts memcmp offset 8" | "discovery API", providerSupportsFilter: true, vaultExclusionVerified: true, sampleCount }`.
- [ ] **Step 1: implement** — run the memcmp-filtered `getProgramAccounts` against the candidate pool's whirlpool address; verify returned position accounts decode with the official layout and that vault-owned positions can be excluded by owner class.
- [ ] **Step 2: run** — `env -u LPVERDICT_FIXTURE_DIR pnpm tsx scripts/gates/g4-discovery.ts`. Pass criterion (§9.4): provider-supported filter or verified Orca discovery API. Fail action: `DISCOVERY_UNSUPPORTED`; re-target before Day 7.
- [ ] **Step 3: Commit** — `git add scripts/gates evidence && git commit -m "test: gate G4 discovery capability evidence"`

### Task 33: Gate G5 — RPC tolerances

**RECTOR-GATED:** Same RPC inputs as Task 30.

**Files:** Create: `scripts/gates/g5-rpc-tolerances.ts`, `scripts/gates/lib-g5.ts`, `evidence/day-1/g5-rpc-tolerances-<date>.json`; Test: `tests/gates/g5-checks.test.ts`
**Interfaces:** Consumes `RpcClient` (Task 22), `runGate` (Task 2). Produces evidence per §9.5 check: `getMultipleAccounts` snapshot consistency, two-slot lag bound, `getFeeForMessage`, `getRecentPrioritizationFees`, `simulateTransaction` flags (`sigVerify=false`, `replaceRecentBlockhash=true`).
- [ ] **Step 1 (RED):** `tests/gates/g5-checks.test.ts` — pure check helpers in `scripts/gates/lib-g5.ts`: a simulate result with `err != null` fails the gate row; a fee estimate of `null` fails; priority fee samples with zero entries fail. Run → GREEN (helpers implemented in this task).
- [ ] **Step 2: run** — `env -u LPVERDICT_FIXTURE_DIR pnpm tsx scripts/gates/g5-rpc-tolerances.ts` against live RPC. Fail action: re-target before Day 7.
- [ ] **Step 3: Commit** — `git add scripts/gates tests/gates evidence && git commit -m "test: gate G5 RPC tolerance evidence"`

### Task 34: Gate G6 — reward-state decode and emission sanity

**RECTOR-GATED:** Same RPC inputs as Task 30.

**Files:** Create: `scripts/gates/g6-rewards.ts`, `evidence/day-1/g6-rewards-<date>.json`
**Interfaces:** Consumes the Task 26 snapshot (reward join), `rewardModelingStates` (Task 14), `CoinGeckoClient` (Task 6), `runGate` (Task 2). Produces evidence per §9.6: `{ activeRewards: [{ mint, emissionsPerSecond, vaultBalance, priceAvailable: true }], emissionSanity: { sevenDayRewardValueB, poolPrincipalValueB, ratio, flagged: boolean } }` — flagged when grossly out of line, **never clamped**.
- [ ] **Step 1: run** — `env -u LPVERDICT_FIXTURE_DIR pnpm tsx scripts/gates/g6-rewards.ts` on the G1 candidate (a zero-active-reward result is a clean pass recorded as such, not a failure). Pass criterion (§9.6): decode succeeds; **initialized active rewards** are enumerated and for each one the reward mint account (decimals, extensions), the reward vault token account (balance) and a CoinGecko price are fetched, and the measured emission sanity (`emissions_per_second_x64 / 2^64 × price × seven-day horizon` nonzero and not grossly out of line with pool principal value — flagged for review, never clamped) holds; **a reward-free pool (all slots uninitialized or zero-emission) passes this gate cleanly** — uninitialized/zero slots are expected pool state, never failures. An unsupported reward program or an unpriceable *active* reward is recorded as a typed failure candidate and the gate fails closed. Fail action: `REWARD_VALUATION_UNSUPPORTED` typed; re-target before Day 7.
- [ ] **Step 2: Commit** — `git add scripts/gates evidence && git commit -m "test: gate G6 reward decode evidence"`

### Task 35: Gates G8 + G9 — quota, wallet mode, thresholds, fixture terms, LVR, devnet

**RECTOR-GATED:** Rulings bundle (asked once with Tasks 30–34): (a) **G8/DR-1 wallet mode** — read-only third-party demo position, owner as presumed fee payer (docs default, ADR-7) vs RECTOR-owned funded position wallet only if it wins the same ranking; (b) ratify §6.15 thresholds in `config/policy.json` as specified; (c) **G9/ADR-9 fixture terms** — fixture unpublished with keyless-replay limitation disclosed (docs default) vs published after terms verification with CoinGecko support; (d) confirm Analyst quota live; (e) **ADR-11 row 7 LVR** — enabled-with-coverage (docs default) vs disabled; (f) **DR-2 devnet stretch** — out of scope (docs default) vs pulled in as a plan amendment only if Days 11–14 run ahead.

**Files:** Create: `scripts/gates/g8-quota.ts`, `scripts/gates/g9-fixture-terms.ts`, `evidence/day-1/g8-quota-<date>.json`, `evidence/day-1/g9-fixture-terms-<date>.json`, `config/wallet-mode.json`, `config/fixture-terms.json`, `config/lvr-mode.json`
**Interfaces:** Consumes `CoinGeckoClient.quota()` (Task 6), `runGate` (Task 2). Produces `config/wallet-mode.json` = `{ mode: "third_party_owner_as_fee_payer" | "rector_funded_wallet", ratifiedAtUtc, ruledBy: "rector" }`; `config/fixture-terms.json` = `{ fixturePublished: false, keylessReplayClaimed: false, limitationDisclosed: true }` (amended only if RECTOR rules publication after verified terms); `config/lvr-mode.json` = `{ enabled: true }` (row 7 default) — consumed by Task 37's arms builder (which combines it with Task 15's `lvrCoverageGate` to set the receipt's `lvr` state) and Task 62's README claims.
- [ ] **Step 1:** `env -u LPVERDICT_FIXTURE_DIR pnpm tsx scripts/gates/g8-quota.ts` — the script runs `GET /key`, records `{ plan, rateLimitPerMinute, monthlyCallCredit, remainingCalls }` (values sanitized to magnitudes), verifies quota live.
- [ ] **Step 2:** `g9-fixture-terms.ts` writes `config/fixture-terms.json` from the ruling carried in the dispatch note (default: unpublished + disclosed).
- [ ] **Step 3:** write `config/wallet-mode.json` from the DR-1 answer and `config/lvr-mode.json` from ruling (e); if RECTOR changed any threshold, commit the amended `config/policy.json` values in this task (one line each in the report); ruling (f) is recorded in the report only (devnet work, if ever pulled in, is a plan amendment — not this lane).
- [ ] **Step 4: Commit** — `git add scripts/gates evidence config && git commit -m "test: gates G8/G9 quota, wallet mode, fixture terms, LVR and devnet rulings recorded"`

### Task 36: **BATCH-BOUNDARY:** batch 3 close — Day-1 gates

**BATCH-BOUNDARY:** batch 3 close — Day-1 gates (controller-run)

- [ ] **Step 1:** `pnpm test && pnpm lint && pnpm typecheck && pnpm build` in the worktree — all green.
- [ ] **Step 2:** Push branch; verify newest `READY` branch deployment + `vercel curl` preview check.
- [ ] **Step 3:** `gh pr create … --title "lpverdict: batch 3 — day-1 gates"`; `gh pr merge --merge`.
- [ ] **Step 4:** Production `Ready` + `vercel curl` on https://lpverdict.vercel.app/; `git pull --ff-only`.
- [ ] **Step 5:** Re-target check: if any of G1–G6 failed **before 2026-12-10 (Day 7)**, surface the re-target decision to RECTOR in the next ask with the SPEC's fail action quoted; a gate failure **on or after Day 7** is surfaced to RECTOR as a no-go / proceed-degraded decision on the already-invested work — never worked around. A passing gate set records `G1–G9: pass` in the ledger. `L.markTaskDone('lpverdict', 36, 'gates evidence merged: <PR #>')`.

---

## Phase 4 — Verdict engine assembly, API and security invariants

### Task 37: Orca quote adapter, arms builder, and the verdict engine

**Files:**
- Create: `src/providers/orca-quotes.ts`, `src/pipeline/arms.ts`, `src/pipeline/engine.ts`, `src/pipeline/deps.ts`, `fixtures/sdk-comparison/position-fixture.json` (the synthesized SDK-comparison blob — encoded with the SDK codecs from literal layout values; owned here so Task 41 can consume it)
- Test: `tests/providers/orca-quotes.test.ts`, `tests/pipeline/arms.test.ts`, `tests/pipeline/engine.test.ts`

**Interfaces:**
- Consumes: Tasks 24–27 pipeline modules, kernel Tasks 8–20, `createStore` (Task 23), `RangeQuoter` (Task 18), `config/wallet-mode.json` + `config/lvr-mode.json` (Task 35), `SourceManifestSchema` + the receipt schemas (Task 5), `CoinGeckoClient` (Task 6), `RpcClient.fromEnv` (Task 22).
- Produces:
  - `src/providers/orca-quotes.ts` — the single SDK-quote surface: `closeQuote(deps, position): { quoteA: bigint; quoteB: bigint }` (principal-only close quote, §6.12 step 1); `orcaRangeQuoter(deps): RangeQuoter` (the production `RangeQuoter` Task 18 defines the interface for); `decreaseLiquidityQuote(deps, position, fraction): { withdrawnA: bigint; withdrawnB: bigint; rentRefundLamports: bigint }` (REDUCE/EXIT `withdrawn_*`); `collectFeesQuote(deps, position): { feeOwedA: bigint; feeOwedB: bigint }` (§6.3's SDK-refreshed current fees). All quotes are protocol-derived (no instruction from untrusted bytes); unit tests run against the same synthesized fixture the Task 41 harness reads.
  - `src/pipeline/arms.ts` — `buildArmEconomics(snapshot, market, walletMode, lvrMode, feeEstimates): Record<Action, ArmEconomics>` plus `perArmReasons(arms, preflight): Partial<Record<Action, PerArmReason[]>>`: REDUCE evaluates `r ∈ {0.25, 0.5, 0.75}` via `decreaseLiquidityQuote`; EXIT via a 100% decrease; REBALANCE via `searchRebalance` fed `closeQuote` inventory; WAIT carried as-is; `REBALANCE_INFEASIBLE_FUNDS` is assembled here from Task 24's preflight result (owner SOL < required → the arm is removed, never simulated as funded); the default `excludedComponents` (MEV not captured by LVR, historical active-liquidity changes, taxes, protocol exploits) and the LVR state (`config/lvr-mode.json` × `lvrCoverageGate`) are set here; `hodlScope(openingTimeUtc)` gates deposit HODL.
  - `src/pipeline/deps.ts` — `interface Deps { cg: CoinGeckoClient; rpc: RpcClient; store: SnapshotStore; fixtureScenario: string | null }` and `buildDeps(scenarioParam?: string | null): Deps` — when `LPVERDICT_FIXTURE_DIR` is set, every provider is fixture-backed and `scenarioParam` (the `scenario` query parameter, honored **only** in fixture mode) selects `fixtures/scenarios/<name>/`; without fixture mode `scenarioParam` is ignored and providers go live.
  - `src/pipeline/engine.ts` — `computeVerdict(input: { positionMint?: string; demo?: boolean; overrides?: { volumeQ?: "0.25" | "0.50" | "0.75"; costLevel?: "low" | "base" | "high" } }, deps: Deps): Promise<VerdictResponse>` — full §2→§8 pipeline (the receipt stamps `inspectTarget` from `decideVerdict`, and `priceSeries`/`seriesCounts`/`coverageDays`/`anomaly`/`tokenRisk`/`horizonDays`/`horizonDisclosure` from `MarketData`): discovery (demo) or import (mint), snapshot, market data, `buildArmEconomics`, `buildPairedCells` (with `overrides` narrowing the stress cross-product and recorded in `inputs.overrides` so they enter the hash scope — a changed assumption yields a new hash, storyboard beat 2:25–2:50), `decideVerdict`, receipt assembly with `evaluationHash = hashScope(evaluationScope(...))` and `verdictHash = hashScope(verdictScope(receipt))` (inspect/exit fields excluded), persistence via `SnapshotStore`, response discriminated per `VerdictResponseSchema`; `GET /key` quota telemetry recorded at run start and end into the manifest (§7.2); `recomputeHashes(snapshotPayload): { evaluationHash; verdictHash } | null` — **re-derives** both hashes from the stored normalized snapshot payload by recomputing the receipt from it (not by echoing the stored row); `replayVerdict(snapshotId, deps)` returns the stored receipt and validates `recomputeHashes` against the stored hashes; `buildSourceManifest(reads)` — endpoints with timestamps/cursors, RPC context slots, quota start/end, attribution metadata, no secrets.

- [ ] **Step 1 (RED): `tests/providers/orca-quotes.test.ts`** — fixture-mode quotes against the synthesized `fixtures/sdk-comparison/` blob: `closeQuote` returns the principal-only amounts; `decreaseLiquidityQuote(0.25)` withdraws ~25% of liquidity with the SDK's rounding; `orcaRangeQuoter` satisfies the `RangeQuoter` interface (assert structural typing) and its quotes match `@orca-so/whirlpools` utilities within one raw base-unit. Run — Expected: FAIL.

- [ ] **Step 2 (RED): `tests/pipeline/arms.test.ts`** — fixture snapshot + market data: four arms built with `costsByLevel` for all three levels; an underfunded-owner fixture removes the REBALANCE arm into `perArmReasons` with `REBALANCE_INFEASIBLE_FUNDS` + the preflight reason; `excludedComponents` carries the four defaults; `lvr` state is `"suppressed"` with reason when `lvrCoverageGate` fails or `config/lvr-mode.json` disables it; deposit HODL blocked when `openingTimeUtc` is null (current-composition still evaluated). Run — Expected: FAIL.

- [ ] **Step 3 (RED): `tests/pipeline/engine.test.ts`** — fixture-mode end-to-end via `buildDeps("robust-rebalance")`: a scenario whose receipt outcome is REBALANCE/robust produces a `VerdictReceipt`; a scenario below 90% returned coverage produces `{ class: "typed_failure", failure: { code: "INSUFFICIENT_HISTORY", next } }`; a test named `"recompute from stored snapshot matches stored hashes"` — compute once, then `recomputeHashes(storedSnapshotPayload)` reproduces the stored `evaluationHash` and `verdictHash` bit-identically; a fresh second `computeVerdict` on identical fixture data yields a new `snapshotId` (new `chainSlot`/`dataAsOfUtc`) with the same `outcome`, per ADR-9; demo mode runs discovery first (fixture discovery returns the ranked candidate + rejection trail into `inputs.discovery`); `overrides: { volumeQ: "0.75" }` changes `verdictHash` and is recorded in `inputs.overrides`; import rejections surface as `{ class: "rejection" }`; quota start/end recorded in the manifest. Run — Expected: FAIL.

- [ ] **Step 4 (GREEN): implement** all four modules. Run — Expected: PASS.

- [ ] **Step 5: Commit** — `git add src/providers src/pipeline fixtures tests && git commit -m "feat: orca quotes, arms builder and verdict engine with re-derived replay hashes"`

### Task 38: Inspection simulation — the single `simulateTransaction`

**Files:**
- Create: `src/pipeline/inspect.ts`
- Test: `tests/pipeline/inspect.test.ts`

**Interfaces:**
- Consumes: `RpcClient.simulateTransaction` + `getFeeForMessage` (Task 22), `@orca-so/whirlpools` instruction construction (Task 3 pins), `SnapshotStore` (Task 23), `InspectReceiptSchema`/`InspectRejectedSchema` (Task 5), the stored verdict's `inspectTarget` (Task 37).
- Produces: `runInspection(snapshotId: string, requestedAction: Action | null, deps): Promise<InspectReceipt | TypedFailure | InspectRejected>` — returns `InspectRejected` (`{ code: "INSPECT_ALREADY_RUN", snapshotId }`) when `hasReceipt(snapshotId, "inspect")`; **the server selects the target**: the body's `requestedAction` is advisory and must match the stored verdict's `inspectTarget` or the request is rejected with `InspectRejected`-shaped `{ code: "INSPECT_TARGET_MISMATCH", snapshotId, expected: inspectTarget }` (extend `InspectRejectedSchema` with the optional `expected` field in this task); pre-checks: stored verdict exists; re-reads the position and requires **exact byte equality** (§5), pool/tick drift within §6.15 tolerances else the bounded re-snapshot loop; builds the action's instructions with the SDK (fee payer per `config/wallet-mode.json`), simulates with `sigVerify: false`, `replaceRecentBlockhash: true`, base64, `finalized`; `parseSimulateLogs(logs): { feeLamports: string; tokenDeltas: { mint; deltaRaw }[] }` — the log parser that turns the simulation output into the receipt fields (unit-tested against synthesized log fixtures); fee also cross-checked via `getFeeForMessage` (null = failed estimate, recorded, never zero); on simulated-delta vs quote mismatch discards the candidate receipt and re-snapshots (bounded); persists the inspect receipt with `inspectReceiptHash = hashScope(inspectScope)`; **nothing is ever sent** — no `sendTransaction` exists in this module (Task 40's checker pins it).

- [ ] **Step 1 (RED): `tests/pipeline/inspect.test.ts`** — fixture mode: a valid run returns an `InspectReceipt` with `logs`, `unitsConsumed`, `feeLamports` (from `parseSimulateLogs` + `getFeeForMessage`), `tokenDeltas`, `slot`; a second call on the same snapshot returns the `INSPECT_ALREADY_RUN` rejected shape; a `requestedAction` different from the stored `inspectTarget` returns the `INSPECT_TARGET_MISMATCH` shape; a position byte-mismatch fixture returns `SNAPSHOT_UNSTABLE` after the bounded loop; the receipt's `inspectReceiptHash` differs from the verdict's `verdictHash`, and the stored verdict is unchanged after inspection (read it back and compare); `parseSimulateLogs` on a synthesized log fixture yields the expected deltas. Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** `src/pipeline/inspect.ts` + the `InspectRejectedSchema` extension. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/pipeline src/schema tests/pipeline && git commit -m "feat: single inspection simulation with server-selected target and one-per-run enforcement"`

### Task 39: API route handlers

**Files:**
- Create: `src/app/api/verdict/route.ts`, `src/app/api/inspect/route.ts`, `src/app/api/verdict/[snapshotId]/route.ts`, `src/app/api/evidence/[snapshotId]/route.ts`, `src/app/api/request-exit/route.ts`
- Test: `tests/api/routes.test.ts`

**Interfaces:**
- Consumes: `computeVerdict`, `replayVerdict`, `runInspection`, `buildSourceManifest`, `buildDeps` (Tasks 37–38), `VerdictResponseSchema`/`parseInspectReceipt`/`parseInspectRejected` (Task 5).
- Produces: `POST /api/verdict` — body `{ positionMint?, demo?, overrides? }` zod-validated; `200` + the `VerdictResponse` union (receipt / rejection / typed_failure); transport problems 4xx/5xx; `export const runtime = "nodejs"` and `export const maxDuration = 60` (Plan decisions). `POST /api/inspect` — body `{ snapshotId, action? }`; `200` + `InspectReceipt`; the spent and mismatch cases return `409` + the `InspectRejected` shape; never mutates the stored verdict. `GET /api/verdict/{snapshotId}` — stored receipt or 404. `GET /api/evidence/{snapshotId}` — `SourceManifest`, no secrets. `GET /api/demo-candidate` — runs discovery only (`deterministicCandidate`, Task 25) and returns `{ ok: true, candidate: { poolAddress, positionMint, activeShare }, rejections }` or `{ ok: false, failure }`; cheap (CG+RPC reads only, no verdict) and lets the landing print the demo position mint without hard-coding it. `POST /api/request-exit` — body `{ snapshotId }`; `200` + `RequestExitReceipt` with its own `requestExitReceiptHash`; changes no stored verdict. All handlers construct deps via `buildDeps()` so the `scenario` query parameter works in fixture mode only.

- [ ] **Step 1 (RED): `tests/api/routes.test.ts`** — route handlers invoked directly (Next route-handler signature) in fixture mode: verdict happy path returns the receipt class; `GET /api/demo-candidate` returns the fixture discovery candidate with its rejection trail; malformed body → 400 zod failure; inspect-twice → 409 `INSPECT_ALREADY_RUN`; inspect with a mismatched action → 409 `INSPECT_TARGET_MISMATCH`; replay returns the identical stored payload; evidence contains the `attribution` block and a secret-scan assertion (serialized response contains neither `COINGECKO_API_KEY` nor `TURSO_AUTH_TOKEN` substrings). Run — Expected: FAIL.

- [ ] **Step 2 (GREEN): implement** the five route handlers. Run — Expected: PASS.

- [ ] **Step 3: Commit** — `git add src/app/api tests/api && git commit -m "feat: API route handlers and demo-candidate endpoint over the verdict pipeline"`

### Task 40: Security invariants — inspection-only, secrets, receipt retention

**Files:**
- Create: `scripts/check-no-broadcast.mts`, `tests/security/invariants.test.ts`
- Modify: `package.json` (`"test": "node scripts/check-no-broadcast.mts && vitest run"` — one wiring)
**Interfaces:** Consumes: SPEC-BE §11 rules. Produces: `scripts/check-no-broadcast.mts` — greps `src/` for `sendTransaction|sendRawTransaction|signTransaction|Keypair.fromSeed|Keypair.fromSecretKey|PRIVATE_KEY` and exits 1 on any hit; vitest security suite asserting: no `private key`/`signer` input exists in the runtime module graph (import scan), the `.env` var names used by server code are exactly the `.env.example` set plus integration-injected Turso names, and receipt payloads contain no owner PII beyond public addresses.
- [ ] **Step 1 (RED): `tests/security/invariants.test.ts`** — assert the checker exits 0 on the current tree; add a temp fixture file containing `sendTransaction` under `src/__fixtures__/bait.ts.txt` (not compiled) and assert the checker *would* flag it (checker runs on an injected path list). Run — Expected: FAIL (checker missing).
- [ ] **Step 2 (GREEN): implement** the checker; set the single wiring in the `test` script. Run — Expected: PASS.
- [ ] **Step 3: Commit** — `git add scripts tests/security package.json && git commit -m "test: inspection-only and secret-hygiene security gates"`

### Task 41: Independent Orca SDK comparison harness (§10.2)

**Files:**
- Create: `scripts/sdk-comparison/run.ts`
- Consume: `fixtures/sdk-comparison/position-fixture.json` (created by Task 37)
- Test: `tests/integration/sdk-comparison.test.ts`

**Interfaces:**
- Consumes: kernel `positionAmounts`/units, `orca-quotes` (Task 37), `@orca-so/whirlpools` + `@orca-so/whirlpools-core` (Task 3 pins), the synthesized fixture blob.
- Produces: per §10.2, comparisons run on the synthesized fixture (CI) and, when a live snapshot is supplied by RECTOR-gated tasks, on the demo position — the harness prints the live result into `evidence/submission/sdk-comparison-<date>.json` when run with `--live`: (1) position token amounts at center, both bounds, both out-of-range states vs SDK utilities — within **one raw base-unit**; (2) tick/√price conversions + liquidity quotes vs `@orca-so/whirlpools-core`; (3) current fee checkpoints/quotes vs `harvestPosition`/fee quote — **exact** at the protocol boundary; (4) decrease/rebalance/exit token deltas + fee quotes vs SDK and inspection logs; (5) program ID + deployment verified against the pinned SDK/IDL (Task 3's assertion re-run); (6) no instruction built from untrusted bytes (assert instruction construction takes only SDK-derived accounts); (7) adaptive detection cross-check `fee_tier_index != tick_spacing`.

- [ ] **Step 1 (RED): `tests/integration/sdk-comparison.test.ts`** — run the harness against `fixtures/sdk-comparison/position-fixture.json`: each comparison row asserts its tolerance (one raw base-unit; exact fees); program ID assertion present. Run — Expected: FAIL (harness missing).
- [ ] **Step 2 (GREEN): implement** `scripts/sdk-comparison/run.ts` as the harness the test imports, with the `--live` flag writing the evidence file. Run — Expected: PASS.
- [ ] **Step 3: Commit** — `git add scripts/sdk-comparison tests/integration && git commit -m "test: independent Orca SDK comparison harness (submission requirement)"`

### Task 42: **BATCH-BOUNDARY:** batch 4 close — verdict engine and API

**BATCH-BOUNDARY:** batch 4 close — verdict engine and API (controller-run)

- [ ] **Step 1:** `pnpm test && pnpm lint && pnpm typecheck && pnpm build` — all green (this is the first build where the full pipeline compiles into the deployed app).
- [ ] **Step 2:** Push; verify newest `READY` branch deployment; `vercel curl https://<preview-url>/api/verdict` (GET on POST-only route should 405 — proves route handlers deployed); preview `vercel curl /` HTML 200.
- [ ] **Step 3:** PR `lpverdict: batch 4 — verdict engine and API`, merge with `--merge`; production `Ready` + curl; `git pull --ff-only`; record CG quota delta since batch 1 in the ledger (expected ≤ 200 calls: gates + synthesis-free fixture checks). `L.markTaskDone('lpverdict', 42, 'batch 4 merged: <PR #>')`.

---

## Phase 5 — Frontend shell, pipeline and failure screens (SPEC-FE; genre `atmospheric`)

### Task 43: Design tokens, app shell, formatters and vendored component stock

**Files:**
- Create: `components.json`, `src/app/globals.css` (rewrite), `src/app/layout.tsx` (rewrite), `src/lib/utils.ts`, `src/lib/format.ts`, `src/components/tremor/*` (Tracker, CategoryBar, Badge, KPI card), `src/components/attribution.tsx`
- Test: `tests/ui/tokens.test.ts`

**Interfaces:**
- Consumes: nothing FE-side.
- Produces: the token spine every later UI task consumes — the full value table from Plan decisions (dark + light semantic pairs, `--chart-1…5` with the §1b hues, radius, text tiers, status tints, `border-subtle`/`border-emphasis`) declared in `:root`/`.dark` and exposed via `@theme inline`; `.dark` as the **default** on `<html>` with `--background: oklch(0 0 0)`; `@custom-variant dark (&:is(.dark *))`; `tw-animate-css`; `--ease-out-expo: cubic-bezier(0.16, 1, 0.3, 1)`; named keyframes (`scale-in`, `fade-in`, `fade-in-blur`, `slide-*-fade`, `spinner`) with `prefers-reduced-motion` static fallbacks; Inter via `next/font` + system mono `font-mono`; `cn()`; `src/lib/format.ts` — `formatValue(v: string, unit?: string): string` and `formatDelta(v: string): { text: string; direction: "success" | "error" | "warning" | "neutral" }`, the single formatting pair for every numeric value and delta badge on every surface; shadcn components added: `button card badge table alert skeleton tooltip tabs separator sonner command chart` (Radix base); Tremor Raw files copied under `src/components/tremor/` **with Apache-2.0 attribution headers retained**; `<CgAttribution />` rendering "On-chain data provided by [CoinGecko API](https://www.coingecko.com/en/api/)" with official brand styling (no altered logos). Register traits this task expresses: pure-black default, token-only color, one easing, tabular-nums law.

- [ ] **Step 1: init shadcn non-interactively** — `pnpm dlx shadcn@latest init -y -b radix` (no style choice exists on Tailwind v4 — new-york is fixed; `-b radix` selects the Radix base; any base-colour prompt is settled by `-y` and fully overwritten in Step 3). Then `pnpm dlx shadcn@latest add button card badge table alert skeleton tooltip tabs separator sonner command chart`. Verify: `grep -m1 "@radix-ui" src/components/ui/*.tsx` hits.
- [ ] **Step 2 (RED): `tests/ui/tokens.test.ts`** — read `globals.css` and `layout.tsx`: `<html>` carries `className="dark"`; `--background` in `.dark` is `oklch(0 0 0)`; `--chart-1` is `oklch(0.70 0.17 245)` and `--chart-2` is `oklch(0.75 0.15 165)` (SPEC-UIUX §1b hues); the light-theme block declares `--background: oklch(0.985 0 0)`; the four status-tint values, the three text-tier utilities and `--border-subtle`/`--border-emphasis` are all declared with the Plan-decision values; the file contains no raw hex colors; the easing variable equals `cubic-bezier(0.16, 1, 0.3, 1)`; a `prefers-reduced-motion` block exists; `formatValue("5857864.376269", "B")` renders grouped digits with the unit and `formatDelta("-0.031")` yields `direction: "error"`. Run — Expected: FAIL.
- [ ] **Step 3 (GREEN): write the tokens + shell + formatters** (layout renders only the Toaster + children; no fabricated landing content — Task 44 owns it). Run — Expected: PASS.
- [ ] **Step 4: anti-slop gate** — `node /Users/rector/.agents/skills/hallmark/scripts/sloplint.mjs src/app/globals.css src/app/layout.tsx src/lib/format.ts --scope app --genre atmospheric` → zero `FAIL`.
- [ ] **Step 5: Commit** — `git add -A && git commit -m "feat: pure-black terminal token spine, formatters, app shell, vendored Tremor components"`

### Task 44: Landing screen, plain-language legend page and the testing harness

**Files:**
- Create: `src/app/page.tsx`, `src/components/landing/mint-input.tsx`, `src/components/landing/rejection-legend-link.tsx`, `src/app/legend/page.tsx`, `src/components/layout/disclaimer-footer.tsx` (persistent footer)
- Modify: `package.json` (+`@testing-library/react@16.3.3`, `@testing-library/jest-dom@8.0.0`, `jsdom@31.0.1`)
- Test: `tests/ui/landing.test.tsx`

**Interfaces:**
- Consumes: token spine + formatters (Task 43), `ImportRejectionReason` (Task 5), `POST /api/verdict` (Task 39).
- Produces: the landing composition per SPEC-UIUX §4 screen 1 — one-line product statement, the "not a planner, not a screener" line, the mint input (`Input` + primary `Button`), the "load the deterministic demo candidate" button that **navigates to `/run?demo=1`** (the run view, Task 45, performs the POST), the typed-rejection legend link to the new **`/legend` page**, and the **demo position mint line**: a muted `Demo candidate: <mint>` chip beneath the demo button, filled from `GET /api/demo-candidate` (Task 39) so the README's "demo position mint printed on the landing screen" claim is literally true without hard-coding a mint (a typed failure renders the chip as "demo candidate unavailable") rendering the full SPEC-UIUX §5 plain-language table (UNCERTAIN, robust, conditional, not supportable, REBALANCE_INFEASIBLE_*, ACTIVE_SHARE_*, SINGLE_TOKEN_RANGE_EXPOSURE, rewards-line, REWARD_VALUATION_UNSUPPORTED); the persistent footer disclaimer: "Analytical tool, not investment advice. No funds are moved. Inspection is not execution."; single-column mobile-first composition. Register traits expressed: mono-forward headline, 6px radii, one primary button style, no consumer chrome.

- [ ] **Step 1: install test deps** — `pnpm add -D @testing-library/react@16.3.3 @testing-library/jest-dom@8.0.0 jsdom@31.0.1` (the vitest `environmentMatchGlobs` from Task 1 routes `tests/ui/**` to jsdom).
- [ ] **Step 2 (RED): `tests/ui/landing.test.tsx`** (Testing Library): renders the product statement text; the "not a planner, not a screener" line exists; the demo button is a link to `/run?demo=1` and the mint input + buttons are keyboard-reachable; the legend link points to `/legend`; `/legend` renders all ten §5 legend rows; the demo-candidate chip renders the fixture mint and falls back to "demo candidate unavailable" on failure; footer disclaimer present. Run — Expected: FAIL.
- [ ] **Step 3 (GREEN): implement.** Run — Expected: PASS.
- [ ] **Step 4: anti-slop gate** — sloplint over the new files, `--scope app --genre atmospheric` → zero `FAIL`.
- [ ] **Step 5: Commit** — `git add src tests/ui package.json pnpm-lock.yaml && git commit -m "feat: landing screen, plain-language legend page, testing harness"`

### Task 45: Pipeline state machine, the run view and transport handling

**Files:**
- Create: `src/lib/state-machine.ts`, `src/app/run/[[...snapshotId]]/page.tsx`, `src/components/pipeline/run-view.tsx`, `src/components/pipeline/pipeline-view.tsx`, `src/components/pipeline/stage-skeleton.tsx`, `src/components/pipeline/transport-error-panel.tsx`
- Test: `tests/ui/state-machine.test.ts`, `tests/ui/run-view.test.tsx`

**Interfaces:**
- Consumes: `VerdictResponse` union (Task 5), `POST /api/verdict` (Task 39), stage order `input → preflight → snapshot → gates → economics → verdict → inspect` (SPEC-FE §3), landing's `/run?demo=1` entry (Task 44).
- Produces: `reducer(state: PipelineState, event: PipelineEvent): PipelineState` — transitions **only** on taxonomy state (never timers); events: `{ type: "response", payload: VerdictResponse }`, `{ type: "transport-error", retryAfter?: number }`, `{ type: "reset" }`; a new run resets cleanly; no path renders a verdict from class (i)/(ii) states. `RunView` (the `"use client"` component mounted by `src/app/run/[[...snapshotId]]/page.tsx` — the optional catch-all so SPEC-UIUX §2's `/run/{snapshotId}` resolves: with a snapshotId segment the view fetches `GET /api/verdict/{snapshotId}` and renders the stored pipeline; without it it reads `?demo=1` / `?positionMint=…` / `?scenario=…`): performs the single blocking `POST /api/verdict`, dispatches the response; while in flight renders an **indeterminate stage skeleton with elapsed time against the bounded 90s deadline** — server-side stage breadcrumbs are not observable over the frozen §8 contract, so per SPEC-FE §2/§3 they render **after** the receipt from `manifest.rpcReads`/`endpoints` (slots, fetch ages, measured lag) as the transparency record; routing per SPEC-FE §2–§5: `{ class: "receipt" }` → economics + comparison + inspect sections — until those components land (Tasks 47–55), each branch renders a labeled neutral placeholder Card with the stage name (a designed empty state, no fabricated data); every producer task below carries an explicit `Modify: run-view.tsx` step to mount its component into this table; `{ class: "typed_failure" }` → the matching terminal-failure screen (Task 47); `{ class: "rejection" }` → the import-rejection screen (Task 47); transport error → `TransportErrorPanel` with a retry control honoring the server's `Retry-After` (the client retries only 429/5xx/network per that header — never re-posts a verdict to "fix" a typed failure); a **re-run control** that posts the same input with a chosen `overrides` (`volumeQ`, `costLevel`) — the storyboard beat "change one volume or cost assumption: new hash"; layout single-column mobile-default with the desktop evidence sidebar link to `/evidence/{snapshotId}`.

- [ ] **Step 1 (RED): `tests/ui/state-machine.test.ts`** — reducer rows: `response` with `{ class: "receipt" }` advances to `verdict`; `{ class: "typed_failure" }` routes to the failure stage and **no** verdict state is reachable; `{ class: "rejection" }` routes to input-stage rejection; `transport-error` enters the error state carrying `retryAfter`; `reset` clears to `input`; dispatching `response` twice does not double-transition. Run — Expected: FAIL.
- [ ] **Step 2 (RED): `tests/ui/run-view.test.tsx`** — with a stubbed fetch: a receipt response renders the manifest breadcrumbs (slot numbers visible after the response); a 500 response renders the transport panel with a retry control; the re-run control issues a second POST carrying `overrides`; `?demo=1` triggers the `{ demo: true }` body. Run — Expected: FAIL.
- [ ] **Step 3 (GREEN): implement.** Run — Expected: PASS.
- [ ] **Step 4: sloplint** the new files → zero `FAIL`. **Commit** — `git add src tests/ui && git commit -m "feat: pipeline state machine, run view, transport handling and overrides re-run"`

### Task 46: FE contract fixture set and Playwright/a11y harness

**Files:**
- Create: `fixtures/receipts/*` (one JSON per SPEC-FE §8 case), `fixtures/scenarios/<name>/` (UI scenario dirs binding receipt fixtures to `/run?scenario=<name>`), `tests/ui/contracts.test.ts`, `tests/e2e/a11y-helpers.ts`, `tests/e2e/walkthrough.spec.ts` (skeleton, completed in Task 57)
**Interfaces:** Consumes `parseVerdictReceipt`/`parseTypedFailure`/`parseInspectReceipt` (Task 5). Produces the fixture set every later UI test imports by name — `import-rejections/*.json` (9), `typed-failures/*.json` (9), `uncertain-receipt.json`, `robust-rebalance-receipt.json`, `conditional-rebalance-receipt.json`, `per-arm-infeasible-receipt.json`, `active-share-warnings-receipt.json`, `income-split-receipt.json`, `excluded-reward-receipt.json`, `reward-valuation-unsupported.json` (typed failure), `replay-receipt.json`, `inspect-exit-receipt.json` — all **synthesized** per the Plan-decisions rule (hand-authored in the API's shape, never provider recordings). UI scenario dirs: `robust-rebalance`, `uncertain`, `per-arm-infeasible`, `insufficient-history`, each a dir of fixture files the fixture-mode deps serve when `?scenario=<name>` is set, **plus one scenario slug per import rejection** (`rejection-non-orca-position`, …, all nine, each binding the matching `fixtures/receipts/import-rejections/<reason>.json`) **and one per terminal failure** (`failure-snapshot-unstable`, …, all nine) — Task 37's `buildDeps` serves a `rejection-*`/`failure-*` slug directly as the corresponding response, so Task 57's axe sweep reaches every screen.
- [ ] **Step 1:** author the fixtures with the exact §8.2 field set from Task 5's schema (sanitized synthetic values; `So11111111111111111111111111111111111111112` for wrapped SOL is fine); write one scenario dir per listed name.
- [ ] **Step 2 (RED→GREEN): `tests/ui/contracts.test.ts`** — every fixture parses with the shared zod schema; deliberately corrupting one fixture in a temp copy fails parsing (schema change that breaks a fixture fails CI). Run once expecting PASS after authoring (RED first: assert against a not-yet-existing fixture file to watch it fail, then author it).
- [ ] **Step 3: Commit** — `git add fixtures tests && git commit -m "test: FE contract fixtures, UI scenario dirs and Playwright/a11y scaffolding"`

### Task 47: Failure screens — import rejections and terminal gate failures

**Files:**
- Create: `src/components/failures/import-rejection-screen.tsx`, `src/components/failures/terminal-failure-screen.tsx`
- Modify: `src/components/pipeline/run-view.tsx` (mount both screens into the routing table)
- Test: `tests/ui/failure-screens.test.tsx`

**Interfaces:**
- Consumes: `ImportRejectionReason`, `TypedFailureSchema` (Task 5); SPEC-UIUX §4 screens 2 and 4.
- Produces: one screen per class-(i) reason (what was rejected, the protocol rule violated, what a valid input looks like, a link back to input) and one per class-(ii) code (gate name, measured value vs threshold, the `next` step from the receipt) — `Alert` with `warning`/`destructive` accents reserved for this class; `UNCERTAIN` never renders here (it lives on the verdict screen); `STALE_RPC_RETRY`/`SNAPSHOT_CHANGED` have no screens (internal loop states — the pipeline view shows loop progress instead). Register traits expressed: warning/destructive accents reserved for this class, neutral ink elsewhere.

- [ ] **Step 1 (RED): `tests/ui/failure-screens.test.tsx`** — render each of the 9 rejection reasons and each of the 9 failure codes from fixtures; assert the measured-vs-threshold line renders for failures carrying `measured`/`threshold` and the `next` sentence renders; assert no screen renders the strings `STALE_RPC_RETRY` or `SNAPSHOT_CHANGED`. Run — Expected: FAIL.
- [ ] **Step 2 (GREEN): implement.** Run — Expected: PASS.
- [ ] **Step 3: mount into the run view** — Modify `src/components/pipeline/run-view.tsx`: replace the rejection and terminal-failure placeholder branches with these screens.
- [ ] **Step 4: sloplint** → zero `FAIL`. **Commit** — `git add src/components/failures src/components/pipeline tests/ui && git commit -m "feat: typed failure screens for taxonomy classes i and ii"`

### Task 48: Current-economics screen (screen 5)

**Files:**
- Create: `src/components/economics/current-economics.tsx`
- Modify: `src/components/pipeline/run-view.tsx` (mount the screen)
- Test: `tests/ui/current-economics.test.tsx`

**Interfaces:**
- Consumes: `VerdictReceipt["current"]` fields (Task 5's `CurrentEconomicsSchema`), token spine + formatters (Task 43), `CgAttribution` (Task 43).
- Produces: the observed-state screen — token A/B amounts and %, pool price and range bounds, in-range/out-of-range state, protocol-confirmed fees owed, principal and total value in quote units, active-liquidity share, position-derived inventory, optional declared top-up, policy flags, per-reward modeling states, and the sanitized token-risk context block (from `tokenRisk`) with `<CgAttribution />` beside it and beside the pool-identity block; every value unit-labeled and source-labeled through `formatValue` (`tabular-nums`, labels left / numbers right); **no projected fee ever appears in an observed field**; `UNKNOWN` exposure renders as `UNKNOWN`, never `0%`. Register traits expressed: tabular-nums everywhere, text + icon in-range state, attribution beside CG data.

- [ ] **Step 1 (RED): `tests/ui/current-economics.test.tsx`** — render `income-split-receipt.json`'s current block: fee value renders in B with unit label; exposure `UNKNOWN` case renders the literal `UNKNOWN`; in-range state carries text + icon (never color-only); `CgAttribution` renders beside the pool-identity and token-risk blocks; reward states render `modeled`/`excluded` with reasons. Run — Expected: FAIL.
- [ ] **Step 2 (GREEN): implement.** Run — Expected: PASS.
- [ ] **Step 3: mount into the run view** — Modify `src/components/pipeline/run-view.tsx`: replace the current-economics placeholder branch with this screen.
- [ ] **Step 4: sloplint** → zero `FAIL`. **Commit** — `git add src/components/economics src/components/pipeline tests/ui && git commit -m "feat: current-economics screen with unit and source labels"`

### Task 49: Scenario-economics screen — price/TIR chart, evidence drawer, coverage Tracker (screen 6)

**Files:**
- Create: `src/components/economics/scenario-economics.tsx`, `src/components/charts/price-tir-chart.tsx`, `src/components/charts/evidence-drawer.tsx`, `src/components/charts/coverage-tracker.tsx`
- Modify: `src/components/pipeline/run-view.tsx` (mount the screen)
- Test: `tests/ui/scenario-economics.test.tsx`, `tests/ui/price-tir-chart.test.tsx`

**Interfaces:**
- Consumes: receipt `priceSeries` (per-minute close + inside/outside/straddling/missing status), `cells[].seriesCounts`, `coverageDays`, `anomaly`, `horizonDays`/`horizonDisclosure` (Task 5), shadcn `chart.tsx` + `ChartContainer` (Task 43), Tremor `Tracker` (Task 43), `CgAttribution` (Task 43).
- Produces: horizon line ("Seven-day horizon" or the disclosed fallback from `horizonDays`/`horizonDisclosure`), volume scenario chips (q25/q50/q75 labeled **observations, not probabilities**), per-cell income split into fees/rewards, the price/TIR chart — range band overlay, per-minute TIR interval-censored band with **distinct rendering for inside / outside / straddling / missing** (missing = visible gaps, never interpolated), driven by the receipt's `series` counts — plus a complete text alternative (range bounds, inside/outside/straddling/missing counts, cell values); the evidence drawer per cell showing price, volume q, TIR level, coverage c, cost level, anomaly level, endpoint eligibility, **and a link to the cell's governing formula in `docs/SPEC-BE.md` §6** (SPEC-FE §7 formula links — fee cells anchor §6.7, cost cells §6.11, net-value cells §6.13); the coverage Tracker strip (one block per day-window, tooltip = window + coverage + lag); "LVR not included" when `lvr.state === "suppressed"`; anomaly sample provenance line with `<CgAttribution />` beside the OHLCV chart and scenario cells. Register traits expressed: electric-blue/emerald series via token vars, censored-band honesty, token-only chart colors.

- [ ] **Step 1 (RED): `tests/ui/scenario-economics.test.tsx`** — render `income-split-receipt.json`: fees and rewards lines render separately with the sum; the excluded-reward fixture renders "rewards excluded — <typed reason>" on the rewards line; `CgAttribution` present beside the OHLCV chart and the anomaly provenance; the suppressed-LVR fixture renders "LVR not included"; `tests/ui/price-tir-chart.test.tsx`: the chart's text alternative lists inside/outside/straddling/missing counts matching `cells[0].seriesCounts`, and the plotted series is `priceSeries` (a missing minute renders a gap, not an interpolated segment); missing minutes produce a gap class, never an interpolated segment. Run — Expected: FAIL.
- [ ] **Step 2 (GREEN): implement.** Run — Expected: PASS.
- [ ] **Step 3: mount into the run view** — Modify `src/components/pipeline/run-view.tsx`: replace the scenario-economics placeholder branch with this screen.
- [ ] **Step 4: sloplint** → zero `FAIL`. **Commit** — `git add src/components src/components/pipeline tests/ui && git commit -m "feat: scenario economics with censored TIR chart, evidence drawer and coverage tracker"`

### Task 50: **BATCH-BOUNDARY:** batch 5 close — first UI batch (landing shot + cross-lane divergence)

**BATCH-BOUNDARY:** batch 5 close — first UI batch (controller-run)

- [ ] **Step 1:** `pnpm test && pnpm lint && pnpm typecheck && pnpm build` — all green.
- [ ] **Step 2:** `pnpm build && pnpm start` locally, then capture the landing screen at 1280×800 with Playwright in **both themes** — `docs/design/shots/landing-1280x800.png` (dark default) and `docs/design/shots/landing-light-1280x800.png` (light mode, toggled via the `.dark` class) — and commit both (the controller's cross-lane register-divergence review reads the dark shot; the light shot evidences the WCAG-AA light theme).
- [ ] **Step 3:** Push branch; verify newest `READY` branch deployment; `vercel curl https://<preview-url>/` returns the landing HTML.
- [ ] **Step 4:** PR `lpverdict: batch 5 — frontend shell and pipeline screens`, merge `--merge`; production `Ready` + curl; `git pull --ff-only`; `L.markTaskDone('lpverdict', 50, 'batch 5 merged: <PR #>')`.

---

## Phase 6 — Verdict surface: hero, comparison, charts, evidence, inspection

### Task 51: Verdict hero — outcome, confidence, provenance line

**Files:**
- Create: `src/components/verdict/verdict-hero.tsx`, `src/components/verdict/provenance-line.tsx`, `src/components/verdict/income-category-bar.tsx`
- Modify: `src/components/pipeline/run-view.tsx` (mount the hero)
- Test: `tests/ui/verdict-hero.test.tsx`

**Interfaces:**
- Consumes: `VerdictReceipt` (outcome, confidence, hashes, current + baselines blocks), Tremor `CategoryBar` (Task 43), token spine + formatters (Task 43).
- Produces: the signature-moment hero — outcome label + confidence as **text + icon** (never color-only), `UNCERTAIN` occupying the verdict slot with its inline legend "We can't prove the numbers — no recommendation." and `conditional` with "Right in normal cases, fails under stress — failing cells shown."; the large `text-4xl font-mono tabular-nums` net number with a `formatDelta` badge; the arithmetic provenance line (protocol-confirmed fees → modeled rewards → execution costs → HODL → passive-LP baseline) each citing its source; the fees/rewards `CategoryBar` split with legends; `verdictHash` + `evaluationHash` displayed prominently. Register traits expressed: pure-black hero, mono-forward numerals, blur-in reveal honoring reduced-motion.

- [ ] **Step 1 (RED): `tests/ui/verdict-hero.test.tsx`** — render `robust-rebalance-receipt.json`: outcome + confidence text and icon present; `verdictHash`/`evaluationHash` visible; provenance lines render with source labels; the UNCERTAIN fixture renders the legend sentence inline at full verdict prominence (not a warning below a recommendation). Run — Expected: FAIL.
- [ ] **Step 2 (GREEN): implement.** Run — Expected: PASS.
- [ ] **Step 3: mount into the run view** — Modify `src/components/pipeline/run-view.tsx`: replace the verdict-hero placeholder branch with this component.
- [ ] **Step 4: sloplint** → zero `FAIL`. **Commit** — `git add src/components/verdict src/components/pipeline tests/ui && git commit -m "feat: verdict hero with provenance trace and income category bar"`

### Task 52: Action comparison table, stress heat strip, per-arm states

**Files:**
- Create: `src/components/verdict/comparison-table.tsx`, `src/components/verdict/heat-strip.tsx`, `src/components/verdict/arm-states.tsx`
- Modify: `src/components/pipeline/run-view.tsx` (mount the comparison section)
- Test: `tests/ui/comparison.test.tsx`

**Interfaces:**
- Consumes: `cells`, `arms`, `perArmReasons`, `warnings`, `baselines` from the receipt (Task 5); shadcn `Table`/`Badge`; `formatValue`/`formatDelta` (Task 43).
- Produces: arms × paired core cells Δ table (each arm vs WAIT at the same paired cell; WAIT always present as a row); **each arm row renders its projected horizon income as separate fees and rewards lines with their sum shown** (SPEC-FE §6.2 income split on the comparison table — the rewards line renders "rewards excluded — <typed reason>" for the excluded case); per-arm reasons and warnings render **inside the arm's row** as receipt fields (`REBALANCE_INFEASIBLE_*` with the preflight/best-attempt reason, `ACTIVE_SHARE_*`, `SINGLE_TOKEN_RANGE_EXPOSURE`) — never app-level error screens; stress cells as a compact signed heat strip with sign glyphs + full text table behind it; failing cells of a conditional REBALANCE listed by name; HODL and passive-LP baselines beside the arms, passive labeled "before fees, rewards and costs". Register traits expressed: warning-keyed delta badges (never whole-row red), tabular-nums table.

- [ ] **Step 1 (RED): `tests/ui/comparison.test.tsx`** — `per-arm-infeasible-receipt.json`: the REBALANCE row carries its `REBALANCE_INFEASIBLE_RESIDUAL` badge with the best-attempt reason, its fees/rewards lines render with the sum, and the recommendation row is still derived from the remaining arms (assert the outcome row renders); `active-share-warnings-receipt.json`: warnings render as named badges in the arm row; heat strip: every cell carries a sign glyph (assert glyphs exist in the text table too); the excluded-reward fixture renders the typed reason on the rewards line. Run — Expected: FAIL.
- [ ] **Step 2 (GREEN): implement.** Run — Expected: PASS.
- [ ] **Step 3: mount into the run view** — Modify `src/components/pipeline/run-view.tsx`: replace the comparison placeholder branch with these components.
- [ ] **Step 4: sloplint** → zero `FAIL`. **Commit** — `git add src/components/verdict src/components/pipeline tests/ui && git commit -m "feat: comparison table with income split, heat strip and per-arm state badges"`

### Task 53: Per-arm small multiples sharing one ChartConfig

**Files:**
- Create: `src/components/charts/arm-small-multiples.tsx`, `src/lib/chart-config.ts`
- Modify: `src/components/pipeline/run-view.tsx` (render inside the comparison section)
- Test: `tests/ui/small-multiples.test.tsx`

**Interfaces:**
- Consumes: shadcn `chart.tsx`, the arm→`chart-1…4` mapping from `src/lib/chart-config.ts` (one shared `ChartConfig`; baselines `chart-5`); receipt cell series (Task 19).
- Produces: one `AreaChart` card per arm sharing the single `ChartConfig` and per-instance scoped `--color-*` series vars; `startEndOnly` axes; legend `onValueChange` toggles arms; keyboard shortcuts `1`–`4` toggle arms (registered in the shortcut registry — Task 55 owns the registry; this task asserts the mapping constant only). Register traits expressed: chromatically locked arms across every surface, token-only series colors.

- [ ] **Step 1 (RED): `tests/ui/small-multiples.test.tsx`** — `src/lib/chart-config.ts` maps `WAIT→chart-1, REBALANCE→chart-2, REDUCE→chart-3, EXIT→chart-4`, baselines `chart-5`, identical on every import; rendering the small multiples with `robust-rebalance-receipt.json` produces four cards, each consuming only `--color-<seriesKey>` vars (assert no hex in the component source). Run — Expected: FAIL.
- [ ] **Step 2 (GREEN): implement.** Run — Expected: PASS.
- [ ] **Step 3: mount into the run view** — Modify `src/components/pipeline/run-view.tsx`: render the small multiples inside the comparison section.
- [ ] **Step 4: sloplint** → zero `FAIL`. **Commit** — `git add src/components/charts src/lib/chart-config.ts src/components/pipeline tests/ui && git commit -m "feat: chromatically locked per-arm small multiples"`

### Task 54: Replay and evidence pages (screens 9–10)

**Files:**
- Create: `src/app/replay/[snapshotId]/page.tsx`, `src/app/evidence/[snapshotId]/page.tsx`
- Test: `tests/ui/replay-evidence.test.tsx`

**Interfaces:**
- Consumes: `GET /api/verdict/{snapshotId}`, `GET /api/evidence/{snapshotId}` (Task 39); verdict hero + comparison components (Tasks 51–52) in replay mode.
- Produces: `/replay/{snapshotId}` — stored receipt with the "replay" banner and unchanged hashes displayed verbatim, model version, and the **verdict-expired honesty pattern** (ADR-12.3): a replayed receipt whose `freshUntilUtc` (`computedAt` + 90s) is already **in the past** — i.e. `now > freshUntilUtc` — renders "verdict expired — re-verify" with a re-run control and disables follow-on actions (inspect); fresh receipts (now ≤ freshUntilUtc) never show it; `/evidence/{snapshotId}` — source manifest: endpoints with timestamps/cursors, RPC context slots, quota start/end, `excludedComponents`, attribution metadata; **no secrets anywhere**; both pages server-rendered fetches with the typed `RECEIPT_INVALID` render state when parsing fails. Register traits expressed: reserved-slot confirm-disable honesty, unchanged-hash framing.

- [ ] **Step 1 (RED): `tests/ui/replay-evidence.test.tsx`** — `replay-receipt.json` renders with the banner and both hashes; a fixture with `freshUntilUtc` in the past renders the expired state and disables the inspect follow-on (a fresh fixture renders normal replay); a corrupted payload renders `RECEIPT_INVALID` (typed state, never a partial page); evidence page renders the endpoint ledger rows and attribution block; a secrets scan of the rendered output finds no `TURSO_`/`COINGECKO_` substrings. Run — Expected: FAIL.
- [ ] **Step 2 (GREEN): implement.** Run — Expected: PASS.
- [ ] **Step 3: sloplint** → zero `FAIL`. **Commit** — `git add src/app tests/ui && git commit -m "feat: replay and evidence pages with hash-stability and expiry honesty"`

### Task 55: Inspection panel, keyboard shortcuts, toasts and demo-build invariants

**Files:**
- Create: `src/components/inspect/inspect-panel.tsx`, `src/components/layout/command-palette.tsx`, `src/lib/shortcuts.ts`, `src/components/verdict/request-exit.tsx` (non-demo flow)
- Modify: `src/components/pipeline/run-view.tsx` (mount the inspect panel)
- Test: `tests/ui/inspect-panel.test.tsx`, `tests/ui/demo-invariants.test.tsx`

**Interfaces:**
- Consumes: `POST /api/inspect` (Task 39), `InspectReceiptSchema`/`InspectRejectedSchema` (Task 5), `freshUntilUtc` (Task 5), sonner Toaster (Task 43), `CgAttribution` (Task 43).
- Produces: the **command palette** — `src/components/layout/command-palette.tsx`, a cmdk `Command` inside a `Dialog`, opened by `/` through the shortcut registry (the registry's `/` binding finally has its component), listing the run's actions (toggle arms 1–4, reveal inspect, open legend, open evidence) — plus the physically separate inspect card — header "Inspection (simulation only)", result table (logs, units, fees, token deltas, slot) with the verbatim disclaimer "Simulated only. Nothing was sent on-chain. Inspection does not prove execution, landing, or profitability."; `INSPECT_EXIT` labeled "inspection only — not a recommendation"; the button fires **exactly once per run** (spent state after the receipt returns; the server's `INSPECT_ALREADY_RUN`/`INSPECT_TARGET_MISMATCH` 409 renders as typed inline state, never toast-only); inspect is disabled with the "verdict expired — re-verify" note when the receipt is stale (Task 54's rule); shortcut registry (one provider, highest-priority match, typing-in-input ignored): `1`–`4` arms, `i` inspect, `/` command palette (the `CommandPalette` dialog component this task creates); buttons owning a shortcut render a `<kbd>` chip (hidden on mobile); every async mutation framed via sonner (bottom-center) loading/success/error; the non-demo request-EXIT flow (renders only when `NEXT_PUBLIC_ENABLE_REQUEST_EXIT === "1"`) wraps its action in a sonner undo-toast with an explicit Undo button + document-level `Cmd/Ctrl+Z` — in every deployed environment the flag is unset so the control does not exist. The demo-invariant suite also pins **attribution beside every CoinGecko-derived dataset** (SPEC-FE §9.3): pool identity, OHLCV chart, scenario cells, anomaly diagnostics, token risk context (assert `CgAttribution` present in each rendered region). Register traits expressed: inspection visually fenced from the verdict, kbd chips, no request-EXIT in the deployed bundle.

- [ ] **Step 1 (RED): `tests/ui/inspect-panel.test.tsx`** — `inspect-exit-receipt.json` renders the INSPECT_EXIT label; after one fire the button is spent and re-firing dispatches nothing (assert on POST-call count with a stubbed fetch); the 409 typed state renders inline; a stale receipt disables the inspect control; pressing `/` opens the command palette dialog and its action rows fire the registered bindings. Run — Expected: FAIL.
- [ ] **Step 2 (RED): `tests/ui/demo-invariants.test.tsx`** (SPEC-FE §9 as tests): with no `NEXT_PUBLIC_ENABLE_REQUEST_EXIT`, no request-EXIT control exists in the rendered verdict view (not disabled — absent from the tree); with the flag set, the control exists and carries the undo-toast wiring; attribution assertions per region above. Run — Expected: FAIL.
- [ ] **Step 3 (GREEN): implement** including the command palette (mounted in the app shell from Task 43's layout — the palette renders on `/` regardless of route). Run — Expected: PASS.
- [ ] **Step 4: mount into the run view** — Modify `src/components/pipeline/run-view.tsx`: replace the inspect placeholder branch with the inspect panel.
- [ ] **Step 5: sloplint** → zero `FAIL`. **Commit** — `git add src src/components/pipeline tests/ui && git commit -m "feat: inspection panel, shortcut registry, attribution invariant and demo-build invariants"`

### Task 56: Production CSP middleware, bundle security and the render-only invariant

**Files:**
- Create: `src/middleware.ts`, `scripts/check-render-only.mts`, `tests/e2e/csp.test.ts`, `tests/e2e/render-only.test.ts`
- Modify: `tests/security/invariants.test.ts` (extend with bundle greps)

**Interfaces:**
- Consumes: SPEC-FE §10 CSP matrix; the `"use client"` sources; the built `.next/static` output (for the secret-pattern grep only — never for kernel detection).
- Produces: middleware generating a per-request nonce, forwarding it to Next's SSR output, and setting the exact §10 policy (`default-src 'self'; script-src 'self' 'nonce-{generated}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`) on **every** route including route handlers and error boundaries; `scripts/check-render-only.mts` — a **source-level import-graph walk**: from every file whose first token is `"use client"`, resolve relative/alias imports transitively and fail if any path resolves into `src/econ/**`; plus the SPEC-FE §8 symbol grep over the client sources for hash-assembly/scenario-math markers (`createHash|sha256|canonicalJson|netValue|decideVerdict|hashScope`). Tests: a test named `"client bundle imports no kernel code"` runs the walker (and would fail on a bait fixture that imports `@/econ/units` from a `"use client"` file); nonce rotation (two consecutive requests → different nonces); CSP header present on `/`, `/replay/x`, and route handlers; no source ships an inline event handler (`onclick=|onerror=|onload=` grep); built `.next/static` contains no `process.env.`/`COINGECKO_`/`HELIUS_`/`RPC_URL` patterns (secret grep stays bundle-level; kernel detection stays source-level).

- [ ] **Step 1 (RED): `tests/e2e/csp.test.ts`** (Playwright against `pnpm start`): response headers on `/`, `/replay/x`, `/api/verdict` all carry the CSP header with a nonce; consecutive nonces differ. `tests/e2e/render-only.test.ts`: run `scripts/check-render-only.mts` on the real tree → passes; on a bait fixture (a `"use client"` file importing `@/econ/units`, in a temp dir) → fails. Run — Expected: FAIL.
- [ ] **Step 2 (GREEN): implement** middleware + walker; fix any violation they surface. Run — Expected: PASS.
- [ ] **Step 3: extend the security invariants** — Modify `tests/security/invariants.test.ts`: add the inline-event-handler grep (no `onclick=`/`onerror=`/`onload=` anywhere in `src/`) and the built-output secret-pattern grep (`.next/static` contains no `process.env.`/`COINGECKO_`/`HELIUS_`/`RPC_URL` patterns) as named tests; wire the walker into the same suite so CI runs one gate.
- [ ] **Step 4: Commit** — `git add src/middleware.ts scripts/check-render-only.mts tests/e2e tests/security && git commit -m "feat: nonce CSP middleware with source-level render-only and secret-hygiene gates"`

### Task 57: Accessibility sweep — axe and the full keyboard path

**Files:**
- Modify: `tests/e2e/walkthrough.spec.ts` (complete the skeleton from Task 46)
- Test: same

**Interfaces:**
- Consumes: the fixture-mode app (`LPVERDICT_FIXTURE_DIR` + `scenario` env in the Playwright `webServer`, so every screen renders from synthesized scenarios — landing, each import rejection, each terminal failure, economics, verdict incl. UNCERTAIN, replay, evidence, inspect), `@axe-core/playwright` (Task 1).
- Produces: axe checks on every screen in the fixture set; the scripted full-keyboard walkthrough of input → receipt on the happy path and the UNCERTAIN path (mint entry → run start → every disclosure → evidence drawers → inspect action reachable and operable; focus order follows pipeline order; no traps); assertions: no color-only state (outcomes carry icons + text, heat strip carries glyphs), contrast ≥ 4.5:1, reduced-motion honored.

- [ ] **Step 1 (RED): run `pnpm test:e2e`** — the walkthrough fails on the first unreachable disclosure (RED by absence).
- [ ] **Step 2 (GREEN): fix every axe violation and keyboard gap** until `pnpm test:e2e` passes.
- [ ] **Step 3: Commit** — `git add tests/e2e src && git commit -m "test: WCAG AA accessibility sweep with full keyboard walkthrough"`

### Task 58: **BATCH-BOUNDARY:** batch 6 close — verdict surface

**BATCH-BOUNDARY:** batch 6 close — verdict surface (controller-run)

- [ ] **Step 1:** `pnpm test && pnpm test:e2e && pnpm lint && pnpm typecheck && pnpm build` — all green.
- [ ] **Step 2:** Push; verify newest `READY` branch deployment; `vercel curl https://<preview-url>/` HTML 200; spot-check the CSP header on the preview via `vercel curl -I https://<preview-url>/` (nonce present).
- [ ] **Step 3:** PR `lpverdict: batch 6 — verdict surface`, merge `--merge`; production `Ready` + curl; `git pull --ff-only`; `L.markTaskDone('lpverdict', 58, 'batch 6 merged: <PR #>')`.

---

## Phase 7 — Brand assets (demo-blocking; SPEC-UIUX §1b)

### Task 59: Primary logo — both candidate marks, wordmark, horizontal lockup

**Files:**
- Create: `public/brand/lpverdict-mark-range-bracket.svg`, `public/brand/lpverdict-mark-gavel-scale.svg`, `public/brand/lpverdict-wordmark.svg`, `public/brand/lpverdict-lockup.svg`, `docs/design/brand-notes.md`
- Test: `tests/ui/brand-svg.test.ts`

**Interfaces:**
- Consumes: SPEC-UIUX §1b rules. Produces: **both** candidate marks (range-bracket: two vertical bounds framing a filled in-range core; gavel-scale: straight-line strokes), the wordmark ("LPVerdict" blocky/condensed geometric, tight tracking, squared terminals, no gradients), and the horizontal lockup — marks chrome-neutral monochrome ink, `currentColor`-friendly; monogram legible at 16px; OKLCH token colors only; light variant ≥ 4.5:1 where text-bearing; no third-party logos, no gradients in the marks.

- [ ] **Step 1:** construct each SVG on a 24px grid; **both** marks are rendered so Task 60 is a real choice.
- [ ] **Step 2 (RED): `tests/ui/brand-svg.test.ts`** — every SVG parses as XML; each carries a `viewBox` with a 24-unit grid and `currentColor`-friendly paths (no fill literals besides token-conformant `oklch()`/`currentColor`); no `linearGradient`/`radialGradient` elements. Run — Expected: FAIL.
- [ ] **Step 3 (GREEN): author the SVGs.** `docs/design/brand-notes.md` records the grid and the token values used. Run — Expected: PASS.
- [ ] **Step 4: Commit** — `git add public/brand docs/design tests/ui && git commit -m "feat: candidate logo marks, wordmark and lockup"`

### Task 60: Brand-mark approval (**RECTOR-GATED**, no code)

**RECTOR-GATED:** Approve the brand mark: pick between the two rendered candidates committed by Task 59 (range-bracket vs gavel-scale) and approve the SVG set in `public/brand/` **before** any favicon/og-image derives from it.

**Files:** Modify: `docs/design/brand-notes.md` (approval line: approved-by, date, chosen direction); Modify: `public/brand/` (drop the unchosen mark; promote the chosen one to `lpverdict-mark.svg`)
- [ ] **Step 1:** record the approval; rename the chosen mark to `lpverdict-mark.svg` and delete the loser (no dead assets ship). If RECTOR requests changes, iterate within Task 59's rules first, then re-ask.
- [ ] **Step 2: Commit** — `git add public/brand docs/design && git commit -m "docs: record brand mark approval and pin the chosen mark"`

### Task 61: Favicon set, og-image, README badge, metadata

**Files:**
- Create: `public/brand/favicon.svg`, `public/favicon.ico` (16/32px), `public/apple-touch-icon.png` (180×180), `public/pwa-192.png`, `public/pwa-512.png` (maskable), `public/brand/og-image.png` (1200×630), `public/brand/readme-badge.svg`
- Modify: `src/app/layout.tsx` (metadata: icons + og tags)
- Test: `tests/ui/brand.test.ts`

**Interfaces:**
- Consumes: Task 60's approved mark; rasterizer `@resvg/resvg-js@2.6.2` (SVG → PNG, deterministic) and `png-to-ico@3.0.2` (PNG pair → ICO).
- Produces: the full §1b deliverable set derived from the approved mark — favicon SVG + `favicon.ico` 16/32, apple-touch 180×180, maskable PWA 192/512, og-image 1200×630 (verdict-hero motif over pure black, link-card ready), README badge variant; `layout.tsx` metadata wiring icons + `openGraph.images`.

- [ ] **Step 0: install rasterizers** — `pnpm add -D @resvg/resvg-js@2.6.2 png-to-ico@3.0.2` (exact via `save-exact`).
- [ ] **Step 1 (RED): `tests/ui/brand.test.ts`** — every deliverable file exists under the exact path; `favicon.ico` is a valid ICO containing 16 and 32px entries (size check via bytes); PWA PNGs are exactly 192 and 512 square; og-image is exactly 1200×630; `layout.tsx` metadata references the icons and og-image. Run — Expected: FAIL.
- [ ] **Step 2 (GREEN): produce assets from the approved mark** with the pinned tools (`@resvg/resvg-js` for PNGs, `png-to-ico` for the ICO — never a browser screenshot). Run — Expected: PASS.
- [ ] **Step 3: Commit** — `git add public src/app/layout.tsx tests/ui package.json pnpm-lock.yaml && git commit -m "feat: favicon set, og-image, README badge and metadata wiring"`

---

## Phase 8 — Submission rehearsal and checklist

### Task 62: Judge-path rehearsal, screenshots and final README

**Files:**
- Create: `docs/design/shots/verdict-1280x800.png`, `docs/design/shots/economics-1280x800.png`, `docs/design/shots/failure-1280x800.png` (2–4 shots total incl. Task 50's landing shot), `docs/demo/shot-list.md`
- Modify: `README.md` (rewrite Setup; add screenshots; keep all track-required sections; wire the `public/brand/readme-badge.svg` from Task 61 into the header)
**Interfaces:** Consumes: the preview deployment **running in fixture mode** (deterministic shots; the production deployment itself is only smoke-checked), `config/wallet-mode.json` + `config/fixture-terms.json` + `evidence/day-1/*` for honest README claims. Produces: README sections — Setup (clone, pnpm install, `.env.example` → `.env`, dev server, verification suites), "How CoinGecko API is used" (endpoint table), "How Solana is used" (lead with program-state verification + inspection simulation), 2–4 screenshots/GIFs, the from-1-Dec freshness statement carried verbatim, limitations, typed-failure legend link; `docs/demo/shot-list.md` — the timed ≤3-minute storyboard script (§9 beats 0:00–3:00) with the exact screens, the demo position mint slot, and what RECTOR records (RECTOR records the video; the lane delivers the shot list).

- [ ] **Step 1:** rehearse the judge path end to end against the preview deployment in fixture mode: landing → demo candidate → pipeline → economics → verdict → one inspect → replay → evidence; log any defect, fix on the branch, re-run.
- [ ] **Step 2:** capture 2–4 screenshots at 1280×800 — verdict (scenario `robust-rebalance`), economics, one designed failure state (scenario `insufficient-history` gives a deterministic trigger) — into `docs/design/shots/` and reference them from the README.
- [ ] **Step 3:** rewrite README sections listed above; the setup section must let a cold judge run the app from the README (hosted demo first: https://lpverdict.rectorspace.com with the demo position mint printed on the landing screen; local run second; the keyless-replay claim follows `config/fixture-terms.json` — the ADR-9 limitation is stated unless RECTOR ruled publication in Task 35).
- [ ] **Step 4: verify** — `pnpm test && pnpm lint && pnpm typecheck && pnpm build` green; every README relative link resolves: `grep -oE '\]\([^)]+\.md\)' README.md | sed 's/](\(.*\))/\1/' | while read -r p; do test -f "$p" || echo "BROKEN $p"; done` → no output.
- [ ] **Step 5: Commit** — `git add README.md docs && git commit -m "docs: final README, screenshots and demo shot list"`

### Task 63: Submission checklist and the flip (**RECTOR-GATED** at both steps)

**RECTOR-GATED:** (1) Attach `lpverdict.rectorspace.com` to the production deployment and create the CNAME at Cloudflare (RECTOR acts; the lane verifies with `dig +short lpverdict.rectorspace.com` and `vercel curl https://lpverdict.rectorspace.com/`). (2) Rule ADR-11 row 9 — public wallet/position addresses (docs default: public, operator ownership disclosed), video publication, license choice, and approve final submission content at the Day-12 freeze. (3) On explicit go: `gh repo edit RECTOR-LABS/lpverdict --visibility public --accept-visibility-change-consequences` and turn Vercel Authentication off.

**Files:** Create: `docs/submission/checklist.md`
**Interfaces:** Consumes: SPEC-UIUX §1b (canonical URL), README checklist table (submission requirements), Task 62 artifacts, the Task 35 rulings. Produces: `docs/submission/checklist.md` with one row per track requirement and its evidence (live demo link = production domain; brand assets committed; public repo; ≤3-min video (RECTOR-recorded, shot list at `docs/demo/shot-list.md`); README sections; attribution beside every CoinGecko dataset; `.env.example` names only; not-a-reskin statement; from-1-Dec statement; ADR-11 row-9 disclosures).
- [ ] **Step 1:** verify the domain — `dig +short lpverdict.rectorspace.com` returns the project CNAME target; `vercel curl https://lpverdict.rectorspace.com/` returns the app HTML. Confirm the landing screen prints the demo position mint.
- [ ] **Step 2:** final secret and provenance scan on the tree — `grep -rnE 'eyJ[A-Za-z0-9_-]{20,}|x-cg-pro-api-key: [A-Za-z0-9]' --exclude-dir=node_modules --exclude-dir=.next --exclude-dir=.git .` → no match; fixture provenance check — `grep -rlE '"(data|createdAt|createdAtIso|baseTokenPriceUsd)"' fixtures/coingecko/ | xargs grep -lE 'geckoTerminalId|createdAtIso' || true` plus a review that every `fixtures/**` file matches its declared synthesized shape (no raw provider recording markers: `firstToLastTradeTimestamps`, verbatim provider envelope keys) — ADR-9 holds of the public tree.
- [ ] **Step 3:** write `docs/submission/checklist.md`; execute the flip steps only on RECTOR's explicit go (controller executes; the lane never runs `gh repo edit` or touches Vercel protection itself).
- [ ] **Step 4: Commit** — `git add docs/submission && git commit -m "docs: submission checklist with verified evidence"`

### Task 64: **BATCH-BOUNDARY:** batch 7 close — final merge (lane end)

**BATCH-BOUNDARY:** batch 7 close — final merge (controller-run; last batch — after this merge the branch may be deleted)

- [ ] **Step 1:** `pnpm test && pnpm test:e2e && pnpm lint && pnpm typecheck && pnpm build` — all green.
- [ ] **Step 2:** Push; `gh pr create … --title "lpverdict: batch 7 — submission rehearsal"`; `gh pr merge --merge`; production `Ready`; `vercel curl https://lpverdict.rectorspace.com/` returns app HTML (if the domain is attached; otherwise the vercel.app production URL).
- [ ] **Step 3:** `git pull --ff-only`; `L.markTaskDone('lpverdict', 64, 'final batch merged: <PR #>')` — `nextTask` now returns `null`; the controller proceeds to the whole-branch final review (C.7), then removes the worktree, deletes `feat/lpverdict-build` locally and on origin, and deletes `WS`.
