# LPVerdict submission checklist — verified evidence

Verification date: **2026-12-07** (branch `feat/lpverdict-build`; scans and fixture review pinned to HEAD `e7373b1` as of verification time, re-scanned after the fix round at `6f80b24`; the demo-candidate resolution cites controller micro-fix `67f1603`). The flip itself was RECTOR-gated (ADR-11 row 9 + the brief) and was executed on 2026-12-07 on RECTOR's recorded go (see the flip section below); this checklist records the evidence each track requirement rests on. Canonical URL everywhere: **https://lpverdict.rectorspace.com** (SPEC-UIUX §1b).

## Track requirements

| Track requirement | Status | Evidence (verified 2026-12-07) |
|---|---|---|
| Live app or demo link | **Live** (chip resolved of record) | Production domain attached and resolving: `dig +short lpverdict.rectorspace.com` → `76.76.21.21` (Cloudflare A record, DNS-only, controller-run 2026-12-07). Anonymous GET → 200 (the app HTML; repo public and Vercel Authentication OFF since the 2026-12-07 flip, verified anonymous on production). Typed-failure legend lives at `/legend` on the same domain. **Demo-candidate chip — resolved of record:** `GET /api/demo-candidate` returned `500 {"error":"internal_error"}` on production (2/2 attempts 2026-12-07, see Pre-flip findings); controller micro-fix `67f1603` maps RPC transport failures to a typed 503 carrying `Retry-After`, live-verified through the real route handler — during Helius rate windows the landing renders its honest "demo candidate unavailable" state during transport windows (the typed 503 + `Retry-After` live at the API; the chip surfaces availability only), and the demo position mint renders whenever the transport has headroom. Mint re-verification is pending: the pre-freeze operational verification item. **Leg-11 update (2026-12-07, later):** `/` and `/legend` re-verified 200 on the public domain; the flip-day mint re-run + live-run chain (demo-candidate → verdict → `/replay/{id}` + `/evidence/{id}`) are quota-gated — the Helius free-tier key entered a sustained 429 throttle (~54 walk attempts failed over ~1.5 h, local and from Vercel alike); the same doctrine now covers the CoinGecko provider (transport-class 429/5xx → typed 503, `104b4a3`→`b94849b`, CI green), so provider windows surface the honest unavailable state instead of a 500 wall. Helius key upgrade is the armed RECTOR ask; the chain completes the moment quota (or the upgraded key) lands. |
| CoinGecko API as a core product input | Done | README "How CoinGecko API is used": endpoint-by-endpoint map (dexes, pool identity gate, token price, OHLCV minute, trades, trades/range, token info, `/key` quota) with the §7.2 controls honored per row; explicit non-use of `/liquidity_events`. |
| Meaningful Solana usage | Done | README "How Solana is used": 11-surface map over mainnet-beta protocol state; program ID `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc` asserted at boot; independent SDK comparison witness 22/22 rows at the Task 62 rehearsal (§10.2; harness `scripts/sdk-comparison/run.ts`, run of record at the task-62 rehearsal report, line 40 — rehearsal artifacts are gitignored under `local/`). |
| Brand assets (demo-blocking deliverable) | Committed on the branch | `public/brand/` tracked: mark, wordmark, lockup SVGs, `og-image.png` (1200×630), `readme-badge.svg` (embedded under the README header), `favicon.svg`; plus `favicon.ico` and `apple-touch-icon.png` (commit `247bbf0`). Spec: SPEC-UIUX §1b, decision ADR-13. Production carries the batch-7 assets since the T64 merge (`ff880dc`, 2026-12-07), live-verified: `/favicon.ico` and og-image return 200 on the public domain. |
| Public GitHub repository | **Done** (flipped 2026-12-07) | Repo PUBLIC since the 2026-12-07 flip, executed on RECTOR's recorded go: `gh repo edit RECTOR-LABS/lpverdict --visibility public --accept-visibility-change-consequences` verified, Vercel Authentication OFF (`ssoProtection` null), anonymous production 200. |
| Demo video up to 3 minutes | **Recording delegated to controller** | Script delivered: `docs/demo/shot-list.md` (timed 0:00–3:00 beats, canonical URLs, single-inspection and failure-screen discipline). Publication remains RECTOR's call (ADR-11 row 9). Recording was delegated to the controller at the Task 63 bundle answer ("drive the recording autonomously"); the pipeline is staged and proven (Playwright recordVideo 1280×800 tab-scoped, cursor-follow overlay, per-beat ElevenLabs TTS, ffmpeg edit ≤3:00, captions burned — locally timed pending Scribe permission, flagged). The take is quota-gated: beats 2–7 need live RPC headroom on the public domain, so the full live take waits on the Helius key/window; the stored-snapshot fallback (local live POST → production Turso → GET-path beats, honest inspect failure) is the disclosed plan B of record. |
| README sections | Done | Setup (5 steps, including the storage-migration step proven 500→200 at T62 r1), `.env.example` reference, "How CoinGecko API is used", "How Solana is used", Screenshots (4 embeds + the light-theme AA link — within the 2–4 bound), hackathon dates, submission checklist table, typed-failure legend. |
| CoinGecko attribution beside every dataset | Done | `src/components/attribution.tsx` rendered beside every CoinGecko-derived dataset (pool identity, OHLCV/scenario cells, anomaly diagnostics, token risk context) and inside the receipt; README attribution section follows the official CoinGecko attribution guide; shot list keeps attribution in frame. |
| No leaked API keys or fabricated results | Verified | `.env.example` carries **names only** (9 variables, empty values; both secrets server-side only — checked in this task). Secret scan results below. No fabricated numbers: known-answer tests + the independent SDK witness replace every invented claim. |
| Not a reskin / mock-up / ticker | Done | README "Not a planner, not a screener" section plus the anti-goals statement ("a generic fee/APR dashboard with the verdict label attached afterward" is an explicit anti-goal); onchain data is verified protocol state. |
| New work built from 1 December | Done | Freshness statement carried verbatim in README Status and in the submission table: "all LPVerdict code, documentation and demo assets are produced on or after 1 December 2026; no existing project is being entered." |

## ADR-11 row 9 disclosures (RECTOR-gated items)

| Row-9 item | State |
|---|---|
| Public demo domain | Attached to Production; DNS live (see above). |
| Public wallet/position addresses | Ruled: public, operator ownership disclosed. The demo position is a third-party owner's position read read-only, owner as presumed fee payer (`config/wallet-mode.json`: `third_party_owner_as_fee_payer`, ratified 2026-12-06, ruling (a) of the Task 35 bundle / ADR-7). |
| Video publication | RECTOR's call at the freeze; script ready (`docs/demo/shot-list.md`). |
| License | **Done** — MIT (`LICENSE` at the tree root, copyright RECTOR-LABS, added 2026-12-07 per RECTOR's ruled choice at the flip; repo flipped public the same day). |
| Final submission content | Approve at the Day-12 freeze (2026-12-12). |

## Pre-flip verification (this task, 2026-12-07; scans pinned to worktree HEAD `e7373b1` as of verification time, re-scanned at `6f80b24` after the fix round)

**Secret scan** — command from the brief, full tree:

```
grep -rnE 'eyJ[A-Za-z0-9_-]{20,}|x-cg-pro-api-key: [A-Za-z0-9]' \
  --exclude-dir=node_modules --exclude-dir=.next --exclude-dir=.git .
```

- Zero `eyJ…` (JWT/Turso-token-shaped) matches anywhere in the tree.
- `x-cg-pro-api-key: …` matches only: (a) the sanitizer's refusal test `tests/gates/lib.test.ts`, whose `cgk_live_4f9d2c8e` is a fabricated placeholder inside the test that proves the gate refuses value-bearing header forms — not a credential; (b) lane-internal review diffs and notes under `.superpowers/`, which are **untracked** (`git ls-files .superpowers` → empty; git-ignored) and never public.
- Public-tree scan (`git ls-files | xargs grep -l…`): exactly one file, `tests/gates/lib.test.ts`, for the reason above. **No real credential anywhere on the public tree.** Re-scanned after the fix-round edits at `6f80b24` — unchanged: the same single intentional match.

**Fixture provenance (ADR-9)** — command from the brief: no file under `fixtures/coingecko/` combines provider envelope keys (`"data"`, `"createdAt"`, `"createdAtIso"`, `"baseTokenPriceUsd"`) with `geckoTerminalId`/`createdAtIso` (empty result, `|| true`). Raw provider recording markers absent from every `fixtures/**` family: `firstToLastTradeTimestamps` zero hits in `fixtures/`; `createdAtIso`/`geckoTerminalId`/`baseTokenPriceUsd` zero hits in `fixtures/`.

**Fixture shape review** — every family matches its loader-declared synthesized shape (verified by key inspection plus the strict-schema parse the whole suite performs at this HEAD — 737/737 at T62): scenario `key.json` = quota-pair shape; `now-utc.json` = `{nowUtc}`; CoinGecko fixtures = the synthesized `data`/`meta`/`included` envelope only; RPC `world.json`/`simulations.json` = the by-endpoint maps of the Task 24 format contract; `fixtures/receipts/**` = the canonical receipt schema (or `{reason}` for import rejections); `fixtures/sdk-comparison/position-fixture.json` = addresses/blobs/literals/expectedQuotes/meta; `fixtures/coingecko/g2-*.json` = the Task 2 declared synthesized shapes. The offline G9 gate run confirms the ruling of record: `npx tsx scripts/gates/g9-fixture-terms.ts` → **pass** (`config/fixture-terms.json` = `fixturePublished:false, keylessReplayClaimed:false, limitationDisclosed:true`). **ADR-9 holds of the public tree.**

**Pre-flip findings to resolve or accept before the flip**

1. **Resolved of record (controller micro-fix `67f1603`).** Production `GET /api/demo-candidate` returned `500 {"error":"internal_error"}` (2/2 attempts 2026-12-07) — an unexpected throw mapped by `errorResponse`, where a typed no-candidate outcome would have been a 200. Route and discovery-seam code were identical between deployed `main` and this branch (no commits on those paths in `main..HEAD` at verification time); all provider env names exist on Production and Preview (`vercel env ls`: Secret-type rows render `Hidden`; Config-type rows render truncated value prefixes — no value reproduced in any file); runtime-log retention had rotated the requests, so the thrown cause was never pinned from this lane. `67f1603` maps RPC transport failures to a typed 503 carrying `Retry-After`, live-verified through the real route handler: during Helius rate windows the landing renders its honest "demo candidate unavailable" state (the typed 503 + `Retry-After` live at the API — no error wall), and the demo position mint renders whenever the transport has headroom. **Flip condition (now a re-verification):** the controller re-runs the landing chip and `/legend` on the flip day and confirms the mint renders.
2. ~~License file missing (row-9 item above)~~ — **RESOLVED 2026-12-07**: MIT `LICENSE` added per RECTOR's ruled choice before the batch-7 merge.
3. ~~Sequencing of record: production serves the batch-6 state until the T64 final merge; brand assets and final README reach production post-flip, per plan.~~ — **OBSOLETE 2026-12-07**: the T64 merge (`ff880dc`) landed and production carries the batch-7 state (see the Brand assets row above).

## The flip — executed 2026-12-07 on RECTOR's recorded go

Both steps execute from the controller side only; this lane never runs them.

1. Make the repository public: `gh repo edit RECTOR-LABS/lpverdict --visibility public --accept-visibility-change-consequences`
2. Turn Vercel Authentication off on the project.

Status: **EXECUTED 2026-12-07** (controller-run, on RECTOR's recorded GO plus green gates; ledger of record): repo PUBLIC verified, Vercel Authentication OFF, anonymous production 200, batch-7 (PR #7, `ff880dc`) live on the public domain. Remaining post-flip re-verification (landing chip mint, `/replay/{id}`, `/evidence/{id}`) is the pre-freeze operational verification item.

## Post-flip deploy step — Turso bootstrap for the candidate cache (739aed0, 2026-12-07)

The demo-candidate route's cross-instance cache reads the `candidate_cache` table. The table exists only after the storage bootstrap runs against Turso: `npx tsx scripts/storage/migrate.ts` with `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN` set (manual step per README's storage-bootstrap section; nothing in package.json or the Vercel build runs migrations). Until it runs, the L2 cache silently no-ops — the degrade path walks as before, so the landing stays correct but the cross-instance rate-limit relief is inert. **Run the bootstrap before the freeze.** The per-instance memo and the typed 503 are unaffected either way.

**Status (2026-12-07, leg 11): RAN.** `npx tsx scripts/storage/migrate.ts` against the pulled production env (mode-600 temp, subshell sourcing, temp deleted): `applied 4 migrations`, exit 0. Table set verified count-only via the same seam: `candidate_cache, gate_evidence, receipts, snapshots`. Row-level L2 proof (count ≥ 1 on `candidate_cache` + a timed warm second GET) lands with the first successful walk — currently quota-gated by the Helius throttle recorded in the Live-app row above; until then the cache layer is live but unwritten, and the route walks (or types 503) exactly as before.
