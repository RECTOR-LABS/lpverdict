# LPVerdict Reader-First Implementation Plan (two-layer reader)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restructure LPVerdict's reading order per the approved two-layer reader amendment — the landing and the verdict view lead with plain sentences derived from the typed receipt states, and machine-coded material (enum codes, hashes, raw fields) moves one click down — on a branch off `main`, branch-only until the demo take.

**Architecture:** No new data reads, no API/BE changes, no SPEC-BE changes. The client stays render-only; every layer-1 sentence is derived from the same zod-parsed typed state the components already render (a copy module keyed on the receipt enums — no new state, no new claim). Layer 2 is native `<details>/<summary>` disclosures: keyboard-reachable by construction, no client JS added to server-rendered surfaces, and styled within the existing token spine. The take-compatibility hooks of `docs/design-register-plan:design.md` §13 keep their shape; the four recorder adjustments this induces are named in Appendix A for the recorder's owner, never applied silently.

**Tech Stack:** Unchanged from the repo: Next.js 15 App Router, TypeScript strict, Tailwind v4 token spine, vitest + Testing Library (jsdom) for `tests/ui/**`, Playwright for the a11y sweep. **No new dependencies.**

**Spec:** Binding authority: `.long-tail-review/2026-12-09-two-layer-reader-design.md` (APPROVED 2026-12-09). Amended specs of record (committed 2026-12-09, `docs(spec): adopt two-layer reader hierarchy…`): `docs/SPEC-UIUX.md` §1c ("Reader-first hierarchy") and §4 screens 1/7; `docs/PRD.md` §2 and §9. Visual register (how things are drawn, never what a front door shows): `docs/design-register-plan` branch, `design.md` — its §13 recorder contract and §12 take-compatibility bindings govern hooks, not copy. Prior plan kept by reference: `docs/plans/2026-12-04-lpverdict-implementation-plan.md` (phases, boards, gates, toolchain decisions remain true; **its reader-order lines — enum-first presentation, hashes/code badges in the first view — are superseded by this plan**).

## Supersession map — retired spec lines and their test rewrites (exactly once)

| Retired line | Covering test rewritten in |
|---|---|
| SPEC-UIUX §4 screen 1 chip copy (`Demo candidate: <mint>` / `demo candidate unavailable` at layer 1) | Task 2 — `tests/ui/landing.test.tsx` chip describes |
| SPEC-UIUX §1.1/§9 receipt framing with hashes in the hero's first view (old screen 7) | Task 4 — `tests/ui/verdict-hero.test.tsx` "shows verdictHash and evaluationHash prominently" |
| Old screen-7 per-arm code badges at layer 1 (`REBALANCE_INFEASIBLE_*`, warnings as code badges) | Task 5 — `tests/ui/comparison.test.tsx` badge tests |

Not rewritten (they pin lines that stand): `tests/ui/replay-evidence.test.tsx` (replay/evidence are layer 2 by nature — unchanged), `tests/ui/demo-invariants.test.tsx`, `tests/e2e/walkthrough.spec.ts` (no retired-line pins; the axe sweep covers the new disclosures as-is).

## Cut line — prioritized stack, each priority ends shippable

- **P0 — front door (Tasks 1–3).** The landing answers, in text only and with no new data read: what this is (product statement + not-a-planner line, existing; new nothing-evaluated line); whether anything is evaluated (the chip's two honest plain states); why not (the typed reason one click down). Shippable alone: the front door reads plain; nothing half-edited ships.
- **P1 — verdict view (Tasks 4–7).** Verdict hero (plain sentence above the verbatim slot; plain receipt framing; hashes one click down), arm cards (plain sentence leads; codes to a per-arm disclosure), heat strip plain caption, and the layer-1 enum-code acceptance scan for the verdict view. Inspect card, evidence page, replay page: **layer 2 by nature — unchanged in content; no task touches them.** Pipeline screens, import-rejection screens, terminal-failure screens: **not in this plan's scope** (§4 screens 2–4 are the typed-failure grammar, untouched).
- **Post-freeze (Task 8).** The `.worktrees/**` ESLint ignore — explicitly gated on the take completing and `main` unfreezing.
- **P2 — video re-record: deliberately NOT planned.** The take never waits (TAKE-RUNBOOK governs; a prime window is ten minutes and is never held for a redesign). A re-take happens only if a later prime occurs naturally; no task may fire an extra walk for it.

If the day runs out, ship at the last complete priority; a half-edited surface never ships.

## Global Constraints

- **Branch-only until the take.** All work happens on `feat/two-layer-reader` off `main` @e3d8bd8 in the worktree `.worktrees/two-layer-reader`. No push, no merge, no deploy; production is frozen. Merge is a post-take, RECTOR-gated act outside this plan.
- **Walk-live execution rule (binding while `prime-walk` is live, rps=4):** NO `next dev`/`next start`/`next build` against the **main checkout** — builds and serves are worktree-only. Whole-checkout runs (`pnpm test`, `pnpm test:e2e`) wait for a post-take window; per-task verification is targeted: `pnpm exec vitest run tests/ui/<file>` inside the worktree. Default to worktree execution unconditionally — it is correct whether or not a walk is live.
- Exact copy below is normative — layer-1 sentences are derived from the typed state via the copy module; executors do not invent wording.
- Verdict vocabulary carve-out (SPEC-UIUX §1c rule 4): WAIT / REBALANCE / REDUCE / EXIT / `UNCERTAIN` are the reader-facing labels; they stay verbatim at the verdict slot and in arm labels, and are **not** enum codes for the scan tests.
- Honesty doctrine unchanged: no softened failure, synthetic labels visible, attribution stays wherever data shows (the chip keeps `CgAttribution` beside the demo candidate).
- Native `<details>` only; no new client components beyond what the tasks create; no card-in-card; token-only classes; `:focus-visible` and `prefers-reduced-motion` conventions stand (SPEC-FE §1).
- Client stays render-only: no component derives a verdict, a hash, or a scenario number; the chip's disclosure renders strings it already received, verbatim.
- Test commands come from `package.json`: `pnpm test` (`node scripts/check-no-broadcast.mts && vitest run`), `pnpm lint` (eslint), `pnpm typecheck` (tsc --noEmit), `pnpm exec vitest run <file>` for targeted runs. jsdom 31 toggles `<details>` on `<summary>` clicks — the tests may toggle with `fireEvent.click(summary)`.
- Conventional Commits, one commit per task, English, no AI attribution, no push.
- Deadline: hackathon freeze 2026-12-12; the whole plan is one day of executor time.

## Per-lane vocabulary table (rule 5 ratification)

| Internal (layer 2, verbatim) | Layer 1 |
|---|---|
| `verdictHash` / `evaluationHash` | "This verdict comes with a tamper-evident receipt you can open." |
| `Demo candidate: <mint>` | "A demo position is ready — one click gives its verdict" |
| `demo candidate unavailable` + typed reason (e.g. typed 503) | "No demo position is ready right now — paste a position mint to evaluate your own." |
| `REBALANCE_INFEASIBLE_FUNDS` | "Removed — fee payer lacks SOL" |
| `REBALANCE_INFEASIBLE_RESIDUAL` | "Removed — no range fits" |
| `ACTIVE_SHARE_WARNING` | "Large share of pool — projections less reliable" |
| `ACTIVE_SHARE_UNSUPPORTED` | "Share too large to project" |
| `SINGLE_TOKEN_RANGE_EXPOSURE` | "Nearly all value in one token" |

The §5 legend sentences stay the disclosure bodies (the vocabulary bridge at layer 2's first click); `/legend` is unchanged.

## Review Focus

1. **A transport failure must not become a raw error wall on the front door** — when the chip's GET 503s or dies mid-flight, a reasonable person expects the plain unavailable sentence at layer 1 and the structured reason verbatim one click down. Pinned by Task 2's typed-503 and network-failure tests.
2. **UNCERTAIN must not lose its receipt** — a verdict that recommends nothing still carries `verdictHash`; the hashes must remain reachable verbatim one click down, and the plain sentence must not claim a recommendation. Pinned by Task 4's uncertain-fixture tests.
3. **Mixed-state arms must not collapse** — a receipt with both an infeasibility reason and policy warnings on different arms keeps one plain badge and one disclosure line per code, never one merged badge. Pinned by Task 5's per-kind badge tests plus the union dedup behavior `armReasonsFor` already carries.
4. **Keyboard-only judges** — every new disclosure is a native `<details>/<summary>` (reachable without a pointer by construction); the layered rule is that no information moves hover-only. Pinned by the summary/structure assertions in Tasks 2/4/5 and covered live by the existing e2e axe sweep (no new e2e task).
5. **The scan's own blind spots are declared, not accidental** — the layer-1 scan reads `textContent` of layer-1 containers with `details` subtrees removed; `<title>`, tooltips (`title` attributes), `aria-label`s, and the honesty banners are outside its scope by design. Pinned by the positive+negative pairs in Tasks 3 and 7 (code absent while closed, verbatim once opened).

---

### Task 1: Branch, worktree, and the landing plain line

**Files:**
- Modify: `src/app/page.tsx:9-11`
- Test: `tests/ui/landing.test.tsx` (new assertions in the first describe)

**Interfaces:**
- Consumes: nothing (first task; sets up the execution worktree).
- Produces: the execution worktree `.worktrees/two-layer-reader` on branch `feat/two-layer-reader`; the landing's third header line, asserted by `landing.test.tsx`.

- [ ] **Step 1: Create the branch and worktree off `main` @e3d8bd8, install inside it**

```bash
cd /Users/rector/local-dev/RECTOR-LABS/lpverdict
git worktree add .worktrees/two-layer-reader -b feat/two-layer-reader main
cd .worktrees/two-layer-reader && pnpm install --frozen-lockfile
```
Expected: worktree created; install succeeds. All later commands run inside this worktree. Never run `next dev/start/build` in the main checkout (walk-live rule).

- [ ] **Step 2 (RED): add the landing copy test to `tests/ui/landing.test.tsx`**

Inside `describe("landing", …)`:

```ts
it("states in plain words that nothing is evaluated before a position is loaded", () => {
  render(<LandingPage />);
  expect(
    screen.getByText(
      "Nothing is evaluated until you load a position — the verdict is computed for the position you choose, with its evidence.",
    ),
  ).toBeInTheDocument();
});
```

- [ ] **Step 3: Run it — expected FAIL (line absent)**

Run: `pnpm exec vitest run tests/ui/landing.test.tsx`
Expected: 1 FAIL — "Unable to find an element with the given text".

- [ ] **Step 4: Add the line to `src/app/page.tsx`**

In the `<header>` block, after the not-a-planner `<p>`:

```tsx
<p className="text-sm text-subtle">
  Nothing is evaluated until you load a position — the verdict is computed for the position you
  choose, with its evidence.
</p>
```

- [ ] **Step 5: Run the file — expected PASS; then `pnpm typecheck` — clean**

- [ ] **Step 6: Commit**

```bash
git add src/app/page.tsx tests/ui/landing.test.tsx
git commit -m "feat(landing): plain nothing-evaluated line on the front door"
```

### Task 2: The chip's two honest plain states, typed reason one click down

**Files:**
- Modify: `src/components/landing/mint-input.tsx:18-33` (type + zod), `:38-55` (fetch effect), `:99-109` (chip render)
- Test: `tests/ui/landing.test.tsx` (rewrite lines 106–122 once; add new tests)

**Interfaces:**
- Consumes: GET `/api/demo-candidate` responses as they exist today — 200 `{ ok: true, candidate: { positionMint } }`, 200 `{ ok: false, failure: { code, detail } }`, typed 503 `{ error, method?, code? }` / `{ error, status? }`. No route change.
- Produces (exported from `mint-input.tsx`, consumed by Tasks 3 and the rewritten tests): `DEMO_CHIP_LOADING = "Checking for a demo position…"`, `DEMO_CHIP_AVAILABLE = "A demo position is ready — one click gives its verdict"`, `DEMO_CHIP_UNAVAILABLE = "No demo position is ready right now — paste a position mint to evaluate your own."`, `DEMO_CHIP_UNREACHABLE = "The demo walk could not be reached just now."`, `TECHNICAL_DETAIL_SUMMARY = "Technical detail"`. Component state: `{ status: "unavailable"; detail?: string[] }` where `detail` carries verbatim machine lines.

- [ ] **Step 1 (RED): rewrite the chip describes once — replace `tests/ui/landing.test.tsx:106-122` with:**

```ts
function demoCandidate503Response(): Response {
  return {
    ok: false,
    status: 503,
    json: async () => ({ error: "rpc transport failure", method: "getAccountInfo", code: -1 }),
  } as unknown as Response;
}

it("prints the plain available label and keeps the mint one click down", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(true)));
  render(<LandingPage />);
  expect(await screen.findByText(DEMO_CHIP_AVAILABLE)).toBeInTheDocument();
  const mintLine = screen.getByText(`Demo candidate: ${FIXTURE_MINT}`);
  expect(mintLine.closest("details")).not.toHaveAttribute("open");
});

it("prints the plain unavailable label with the typed reason one click down", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(false)));
  render(<LandingPage />);
  expect(await screen.findByText(DEMO_CHIP_UNAVAILABLE)).toBeInTheDocument();
  const disclosure = document.querySelector("[data-slot='demo-chip-detail']");
  expect(disclosure).not.toHaveAttribute("open");
  expect(disclosure?.textContent).toContain("DISCOVERY_UNSUPPORTED");
  expect(disclosure?.textContent).toContain("no candidate this hour");
});

it("carries the structured typed-503 reason one click down", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidate503Response()));
  render(<LandingPage />);
  expect(await screen.findByText(DEMO_CHIP_UNAVAILABLE)).toBeInTheDocument();
  const disclosure = document.querySelector("[data-slot='demo-chip-detail']");
  expect(disclosure?.textContent).toContain("rpc transport failure");
  expect(disclosure?.textContent).toContain("getAccountInfo");
});

it("stays honest-plain with an unreachable walk and no structured reason", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("network down")));
  render(<LandingPage />);
  expect(await screen.findByText(DEMO_CHIP_UNAVAILABLE)).toBeInTheDocument();
  const disclosure = document.querySelector("[data-slot='demo-chip-detail']");
  expect(disclosure?.textContent).toContain(DEMO_CHIP_UNREACHABLE);
});
```

Imports: add `DEMO_CHIP_AVAILABLE, DEMO_CHIP_UNAVAILABLE, DEMO_CHIP_UNREACHABLE, TECHNICAL_DETAIL_SUMMARY` from `@/components/landing/mint-input`. Keep the three href tests (`:79-98`) untouched — the demo control stays an `<a>` to `/run?positionMint=<mint>` or `/run?demo=1` (design register §12 binding).

- [ ] **Step 2: Run — expected FAIL (old copy renders)**

Run: `pnpm exec vitest run tests/ui/landing.test.tsx`
Expected: the four new tests FAIL; the href tests PASS.

- [ ] **Step 3: Implement in `src/components/landing/mint-input.tsx`**

- State: `type DemoCandidate = { status: "loading" } | { status: "available"; positionMint: string } | { status: "unavailable"; detail?: string[] }`.
- Zod, replacing `:27-33`:

```ts
const DemoCandidateResponse = z.union([
  z.object({ ok: z.literal(true), candidate: z.object({ positionMint: z.string().min(1) }) }),
  z.object({ ok: z.literal(false), failure: z.object({ code: z.string(), detail: z.string() }).optional() }),
]);
const TypedTransportBody = z.object({
  error: z.string().min(1),
  method: z.string().optional(),
  code: z.number().optional(),
  status: z.number().optional(),
});
```

- Fetch effect (`:38-55`): fetch, parse the body JSON inside its own try (a non-JSON body is `null`), then branch on `response.ok`: ok → the existing union parse (available / unavailable with `detail: [failure.code, failure.detail]` when `failure` parsed); non-ok → `TypedTransportBody.safeParse(body)`, `detail` lines in order: `error`, then `` `method ${method}` ``, `` `code ${code}` ``, `` `status ${status}` `` — omitting absent fields; unparseable body → unavailable with no `detail`.
- Render (`:99-109`): the plain line keeps `data-slot="demo-candidate"` + `aria-live="polite"`, drops `font-mono` (Inter speaks; mono proves): the three exported constants per state. Below it, one `<details data-slot="demo-chip-detail">` with `<summary className="text-xs text-subtle">{TECHNICAL_DETAIL_SUMMARY}</summary>` whose content is: available → `<p className="font-mono text-xs text-subtle">{`Demo candidate: ${demoCandidate.positionMint}`}</p>`; unavailable → `detail?.length` ? one mono `<p>` per line : `<p className="text-xs text-subtle">{DEMO_CHIP_UNREACHABLE}</p>`; loading → nothing. Keep the `Link` href logic and `CgAttribution` (`:78-98,110`) exactly as they are.

- [ ] **Step 4: Run the file — expected PASS; `pnpm typecheck` — clean**

- [ ] **Step 5: Commit**

```bash
git add src/components/landing/mint-input.tsx tests/ui/landing.test.tsx
git commit -m "feat(landing): chip speaks plain, typed reason one click down"
```

### Task 3: Front-door acceptance — no enum code in landing layer 1

**Files:**
- Test: `tests/ui/landing.test.tsx` (new describe)

**Interfaces:**
- Consumes: Task 2's disclosure (`[data-slot='demo-chip-detail']`) and exported chip constants; the schema enums.
- Produces: the amendment's REQUIRED front-door scan test.

- [ ] **Step 1 (RED): add the scan describe**

```ts
import { fireEvent } from "@testing-library/react";
import {
  ImportRejectionReason,
  PerArmReason,
  ReceiptWarning,
  TerminalFailureCode,
} from "@/schema/receipt";

const ENUM_CODES = [
  ...TerminalFailureCode.options,
  ...ImportRejectionReason.options,
  ...PerArmReason.options,
  ...ReceiptWarning.options,
];

describe("front-door layer 1 (SPEC-UIUX §1c)", () => {
  /** Layer-1 text = main's textContent with every disclosure subtree removed. */
  function layer1Text(): string {
    const main = document.querySelector("main")!.cloneNode(true) as HTMLElement;
    for (const d of Array.from(main.querySelectorAll("details"))) d.remove();
    return main.textContent ?? "";
  }

  it.each([true, false])("renders no enum code string in layer 1 (chip available=%s)", async (found) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(found)));
    render(<LandingPage />);
    await screen.findByText(found ? DEMO_CHIP_AVAILABLE : DEMO_CHIP_UNAVAILABLE);
    const layer1 = layer1Text();
    for (const code of ENUM_CODES) expect(layer1).not.toContain(code);
  });

  it("carries the typed reason verbatim once the disclosure opens", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(false)));
    render(<LandingPage />);
    await screen.findByText(DEMO_CHIP_UNAVAILABLE);
    fireEvent.click(screen.getByText(TECHNICAL_DETAIL_SUMMARY));
    expect(screen.getByText("DISCOVERY_UNSUPPORTED")).toBeInTheDocument();
  });

  it("keeps call budgets and counts off the front door", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(true)));
    render(<LandingPage />);
    await screen.findByText(DEMO_CHIP_AVAILABLE);
    expect(document.querySelector("main")!.textContent).not.toMatch(/quota|RPM|call budget/i);
  });
});
```

(The telemetry rule is asserted once here and holds for both states — the landing renders no telemetry today; the pin keeps it that way. Scope note for reviewers: `<title>`, `title` tooltips, `aria-label`s and honesty banners are outside the scan by design — see Review Focus 5.)

- [ ] **Step 2: Run — expected PASS immediately for the scan (Task 2 already moved the only code); if any code appears in layer 1, that is a Task 2 regression — fix there, not here**

Run: `pnpm exec vitest run tests/ui/landing.test.tsx`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add tests/ui/landing.test.tsx
git commit -m "test(landing): front-door layer 1 renders no enum code"
```

### Task 4: Verdict hero — plain sentence, plain receipt framing, hashes one click down

**Files:**
- Modify: `src/components/verdict/copy.ts` (add exports), `src/components/verdict/verdict-hero.tsx:181-200` (section order), `:122-139` unchanged in content (stays the hook's shape)
- Test: `tests/ui/verdict-hero.test.tsx` (rewrite `:67-73` once; add sentence pins)

**Interfaces:**
- Consumes: `VerdictOutcome` from `@/schema/receipt`.
- Produces (exported from `src/components/verdict/copy.ts`, consumed by Tasks 5 and the tests):
  - `RECEIPT_PLAIN_LINE = "This verdict comes with a tamper-evident receipt you can open."`
  - `verdictPlainSentence(outcome: VerdictOutcome): string` returning `${sentence} ${RECEIPT_PLAIN_LINE}` where sentence is: WAIT → "The evidence says keep the position as it is for now." · REBALANCE → "The evidence says moving this position's range beats holding it." · REDUCE → "The evidence says shrinking this position beats holding it in full." · EXIT → "The evidence says closing this position beats holding it." · UNCERTAIN → "The data could not be proven well enough to recommend any action."
- Preserved hook shapes (design register §13): `[data-slot='verdict-hero']` still the section; `[data-slot='verdict-outcome']` still `h2` (first span label, second span confidence) with its legend as the first inner `p`; `[data-slot='verdict-hashes']` still carries `aria-label="Receipt hashes"` — it now sits inside a closed disclosure; `[data-slot='net-value']` unchanged.

- [ ] **Step 1 (RED): in `tests/ui/verdict-hero.test.tsx`, replace the test at `:67-73` once with:**

```ts
it("moves the receipt hashes one click down, verbatim, behind a closed disclosure", () => {
  render(<VerdictHero receipt={uncertain} />);

  const hashes = screen.getByLabelText("Receipt hashes");
  const disclosure = hashes.closest("details");
  expect(disclosure).not.toBeNull();
  expect(disclosure).not.toHaveAttribute("open");
  expect(within(hashes).getByText(uncertain.verdictHash)).toBeInTheDocument();
  expect(within(hashes).getByText(uncertain.evaluationHash)).toBeInTheDocument();

  // No hash is layer-1 text: strip the disclosure from the hero and the hashes are gone.
  const hero = document.querySelector("[data-slot='verdict-hero']")!.cloneNode(true) as HTMLElement;
  for (const d of Array.from(hero.querySelectorAll("details"))) d.remove();
  expect(hero.textContent).not.toContain(uncertain.verdictHash);
});

it("leads with the plain sentence derived from the typed outcome, receipt framing included", () => {
  render(<VerdictHero receipt={uncertain} />);
  const sentence = screen.getByText(verdictPlainSentence("UNCERTAIN"));
  expect(sentence).toHaveAttribute("data-slot", "verdict-plain-sentence");
});
```

And add the outcome pins (import `verdictPlainSentence` from `@/components/verdict/copy`):

```ts
it.each([
  ["conditional-rebalance-receipt.json", "WAIT"],
  ["active-share-warnings-receipt.json", "REDUCE"],
] as const)("pins the plain sentence to %s's typed outcome", (fixture, outcome) => {
  render(<VerdictHero receipt={load(fixture)} />);
  expect(screen.getByText(verdictPlainSentence(outcome))).toBeInTheDocument();
});

it("pins the REBALANCE plain sentence to the stub's typed outcome", () => {
  // makeReceipt defaults to outcome REBALANCE / robust.
  render(<VerdictHero receipt={makeReceipt()} />);
  expect(screen.getByText(verdictPlainSentence("REBALANCE"))).toBeInTheDocument();
});

it("pins the EXIT plain sentence to its typed outcome", () => {
  render(<VerdictHero receipt={makeReceipt({ outcome: "EXIT", selectedAction: "EXIT" })} />);
  expect(screen.getByText(verdictPlainSentence("EXIT"))).toBeInTheDocument();
});
```

- [ ] **Step 2: Run — expected FAIL (hashes still prominent, sentence absent)**

Run: `pnpm exec vitest run tests/ui/verdict-hero.test.tsx`
Expected: the new/rewritten tests FAIL; all others PASS.

- [ ] **Step 3: Implement**

- `copy.ts`: add the constants and `verdictPlainSentence` per the Interfaces block (one wording source, keyed on the receipt's `outcome` — derived, never improvised).
- `verdict-hero.tsx`: in `VerdictHero` (`:181-200`) render, in order: first `<p data-slot="verdict-plain-sentence" className="text-sm">{verdictPlainSentence(receipt.outcome)}</p>`; then `<VerdictSlot receipt={receipt} />` untouched (its legend `p` stays — for UNCERTAIN both sentences appear, each mandated); then wrap the existing `<ReceiptHashes receipt={receipt} />` in

```tsx
<details data-slot="verdict-hashes-disclosure">
  <summary className="text-xs text-subtle">Technical detail</summary>
  <ReceiptHashes receipt={receipt} />
</details>
```

then the headline branch untouched. `ReceiptHashes` itself (`:122-139`) keeps its slots, labels, and mono rendering verbatim.

- [ ] **Step 4: Run the file — expected PASS; `pnpm typecheck` — clean**

- [ ] **Step 5: Commit**

```bash
git add src/components/verdict/copy.ts src/components/verdict/verdict-hero.tsx tests/ui/verdict-hero.test.tsx
git commit -m "feat(verdict): hero leads plain, hashes one click down"
```

### Task 5: Arm cards — plain sentence leads, codes one click down

**Files:**
- Modify: `src/components/verdict/copy.ts` (add exports), `src/components/verdict/arm-states.tsx:29-56`, `src/components/charts/arm-small-multiples.tsx:43-44`
- Test: `tests/ui/comparison.test.tsx` (rewrite `:118-149` once), `tests/ui/small-multiples.test.tsx` (add a test)

**Interfaces:**
- Consumes: `Action`, `PerArmReason`, `ReceiptWarning` from `@/schema/receipt`; the §5 legend sentences verbatim.
- Produces (exported from `copy.ts`):
  - `armPlainSentence(action: Action): string` — WAIT → "Keep the position as it is — the baseline every other option is measured against." · REBALANCE → "Move this position's range to re-center it, keeping the same width." · REDUCE → "Shrink this position to reduce what is at risk." · EXIT → "Close the position and hold the proceeds."
  - `armStatePlainLabel(code: PerArmReason | ReceiptWarning): string` — the vocabulary table's layer-1 column.
  - `armStateLegendLine(code: PerArmReason | ReceiptWarning): string` — the §5 sentence verbatim: FUNDS → "The fee payer lacks SOL for the move — the rebalance arm is removed, not faked." · RESIDUAL → "No same-width range fits this inventory without stranding too much value — best attempt shown." · ACTIVE_SHARE_WARNING and ACTIVE_SHARE_UNSUPPORTED → "This position is a large share of the pool's active liquidity, so fee-share projections are less reliable." · SINGLE_TOKEN_RANGE_EXPOSURE → "Nearly all value is in one token. Reducing liquidity does not change that; only exiting the range position does — and it leaves the tokens themselves."

- [ ] **Step 1 (RED): rewrite the badge tests once — replace `tests/ui/comparison.test.tsx:118-149` (the FUNDS, RESIDUAL, and warnings tests) with:**

```ts
it("renders the infeasible arm as a plain removed label with the code one click down", () => {
  render(<ComparisonTable receipt={withRebalanceReason(perArmInfeasible, "REBALANCE_INFEASIBLE_FUNDS")} />);

  const section = screen.getByLabelText("Action comparison");
  const rebalance = rowOf(section, "REBALANCE");
  expect(within(rebalance).getByText("Removed — fee payer lacks SOL")).toBeInTheDocument();
  const badge = within(rebalance).getByText("Removed — fee payer lacks SOL");
  expect(badge.closest('[data-slot="arm-state"]')?.getAttribute("data-kind")).toBe("reason");

  const disclosure = rebalance.querySelector("details");
  expect(disclosure).not.toHaveAttribute("open");
  expect(disclosure?.textContent).toContain("REBALANCE_INFEASIBLE_FUNDS");
  expect(disclosure?.textContent).toContain(
    "The fee payer lacks SOL for the move — the rebalance arm is removed, not faked.",
  );
  // The recommendation is still derived and displayed from the remaining arms.
  const outcome = section.querySelector('[data-slot="outcome-row"]')!;
  expect(within(outcome as HTMLElement).getByText(perArmInfeasible.outcome)).toBeInTheDocument();
});

it("renders the residual infeasibility with its best-attempt disclosure", () => {
  render(<ComparisonTable receipt={withRebalanceReason(perArmInfeasible, "REBALANCE_INFEASIBLE_RESIDUAL")} />);

  const rebalance = rowOf(screen.getByLabelText("Action comparison"), "REBALANCE");
  expect(within(rebalance).getByText("Removed — no range fits")).toBeInTheDocument();
  const disclosure = rebalance.querySelector("details");
  expect(disclosure?.textContent).toContain("REBALANCE_INFEASIBLE_RESIDUAL");
  expect(disclosure?.textContent).toContain(
    "No same-width range fits this inventory without stranding too much value — best attempt shown.",
  );
});

it("renders each policy warning as its own plain label with its own disclosure line", () => {
  render(<ComparisonTable receipt={activeShare} />);

  const rebalance = rowOf(screen.getByLabelText("Action comparison"), "REBALANCE");
  for (const [code, label] of [
    ["ACTIVE_SHARE_WARNING", "Large share of pool — projections less reliable"],
    ["ACTIVE_SHARE_UNSUPPORTED", "Share too large to project"],
    ["SINGLE_TOKEN_RANGE_EXPOSURE", "Nearly all value in one token"],
  ] as const) {
    if (within(rebalance).queryByText(label) === null) continue; // only the fixture's own codes
    const badge = within(rebalance).getByText(label);
    expect(badge.closest('[data-slot="arm-state"]')?.getAttribute("data-kind")).toBe("warning");
    expect(within(rebalance).getByText(code).closest("details")).not.toBeNull();
  }
});
```

(If the active-share fixture's REBALANCE arm carries no warnings, move this test to the arm that does — read `activeShare.arms` and pick the row whose `warnings` is non-empty; the assertions stay as written.)

- [ ] **Step 2 (RED): add the arm-card sentence test to `tests/ui/small-multiples.test.tsx`**

```ts
import { armPlainSentence } from "@/components/verdict/copy";
import type { Action } from "@/schema/receipt";

it("leads each arm card with its plain sentence before the chart", () => {
  render(<ArmSmallMultiples receipt={robustRebalance} />);
  const cards = screen.getAllByTestId("arm-small-multiple");
  for (const card of cards) {
    const arm = card.getAttribute("data-arm")!;
    expect(within(card).getByText(armPlainSentence(arm as Action))).toBeInTheDocument();
    // The sentence precedes the chart inside the same figure.
    expect(card.querySelector("p")?.nextElementSibling?.tagName).toBe("DIV"); // ChartContainer
  }
});
```

- [ ] **Step 3: Run both files — expected FAIL**

Run: `pnpm exec vitest run tests/ui/comparison.test.tsx tests/ui/small-multiples.test.tsx`
Expected: the new tests FAIL; the untouched pins (income split, baselines, Δ badges, heat table) PASS.

- [ ] **Step 4: Implement**

- `copy.ts`: add the three exports per the Interfaces block.
- `arm-states.tsx` (`ArmStates`): badges render `armStatePlainLabel(reason/warning)` instead of the code; keep `data-slot="arm-state"`, `data-kind`, and the `error`/`warning` variants exactly. Below the badge row, when any state exists, render one disclosure:

```tsx
<details data-slot="arm-detail">
  <summary className="text-xs text-subtle">Why</summary>
  <div className="flex flex-col gap-1">
    {[...reasons, ...warnings].map((code) => (
      <p key={code} className="text-xs text-subtle">
        <span className="font-mono">{code}</span> — {armStateLegendLine(code)}
      </p>
    ))}
  </div>
</details>
```

- `arm-small-multiples.tsx` (`ArmChart`, `:43-44`): inside the `<figure>`, directly after the `<figcaption>`, add `<p data-slot="arm-plain-sentence" className="text-xs text-subtle">{armPlainSentence(arm)}</p>` (import from `copy.ts`).

- [ ] **Step 5: Run both files — expected PASS; `pnpm typecheck` — clean**

- [ ] **Step 6: Commit**

```bash
git add src/components/verdict/copy.ts src/components/verdict/arm-states.tsx src/components/charts/arm-small-multiples.tsx tests/ui/comparison.test.tsx tests/ui/small-multiples.test.tsx
git commit -m "feat(verdict): arm cards lead plain, codes one click down"
```

### Task 6: Heat strip plain caption

**Files:**
- Modify: `src/components/verdict/copy.ts` (add `HEAT_CAPTION`), `src/components/verdict/heat-strip.tsx:155-158` (replace the existing caption `<p>`)
- Test: `tests/ui/comparison.test.tsx` (add a test to the heat-strip describe)

**Interfaces:**
- Produces: `HEAT_CAPTION = "Each mark is one stress scenario compared with waiting: + means ahead, - means behind, 0 means level; the exact numbers sit in the table below."`

- [ ] **Step 1 (RED): add to the heat-strip describe in `tests/ui/comparison.test.tsx`**

```ts
it("leads the strip with a plain caption", () => {
  render(<HeatStrip cells={stressCellsOf(perArmInfeasible)} failingCells={[]} />);
  expect(screen.getByText(/Each mark is one stress scenario compared with waiting/)).toBeInTheDocument();
});
```

where `stressCellsOf(receipt)` = `receipt.cells.filter((cell) => !cell.core)` (the exact filter `HeatStrip` applies). If no fixture has stress cells in scope here, reuse the stress fixture the existing heat tests already render.

- [ ] **Step 2: Run — expected FAIL (no such caption)**

Run: `pnpm exec vitest run tests/ui/comparison.test.tsx`

- [ ] **Step 3: Implement** — export `HEAT_CAPTION` from `copy.ts`; in `heat-strip.tsx` replace the caption `<p className="text-xs text-subtle">One mark per stress cell in receipt order…</p>` with `<p data-slot="heat-caption" className="text-xs text-subtle">{HEAT_CAPTION}</p>` (import from `copy.ts`). Keep the existing `heat-counts` line and text table unchanged.

- [ ] **Step 4: Run — expected PASS; `pnpm typecheck` — clean**

- [ ] **Step 5: Commit**

```bash
git add src/components/verdict/copy.ts src/components/verdict/heat-strip.tsx tests/ui/comparison.test.tsx
git commit -m "feat(verdict): plain caption on the stress heat strip"
```

### Task 7: Verdict-view acceptance — no enum code in layer 1

**Files:**
- Create: `tests/ui/reader-layer.test.tsx`

**Interfaces:**
- Consumes: `PipelineView` composed as in `tests/ui/demo-invariants.test.tsx` (`state={{ phase: "verdict", receipt }, replay: false, onRerun, onReset}`); fixtures `per-arm-infeasible-receipt.json` (outcome WAIT, FUNDS reason) and `active-share-warnings-receipt.json` (outcome REDUCE, warnings); Task 4/5 disclosures.
- Produces: the amendment's REQUIRED verdict-view scan.

- [ ] **Step 1 (RED→GREEN in one pass): write the file**

```ts
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { PipelineView } from "@/components/pipeline/pipeline-view";
import {
  ImportRejectionReason,
  parseVerdictReceipt,
  PerArmReason,
  ReceiptWarning,
  TerminalFailureCode,
  type VerdictReceipt,
} from "@/schema/receipt";

const ENUM_CODES = [
  ...TerminalFailureCode.options,
  ...ImportRejectionReason.options,
  ...PerArmReason.options,
  ...ReceiptWarning.options,
];

const fixtureDir = process.env.LPVERDICT_FIXTURE_DIR!;
function load(name: string): VerdictReceipt {
  return parseVerdictReceipt(JSON.parse(readFileSync(path.join(fixtureDir, "receipts", name), "utf8")));
}

/** The codes this receipt itself carries — the scan's positive set. */
function codesIn(receipt: VerdictReceipt): string[] {
  return [
    ...new Set([
      ...Object.values(receipt.perArmReasons).flat(),
      ...Object.values(receipt.arms).flatMap((arm) => [...arm.reasons, ...arm.warnings]),
    ]),
  ];
}

/** Layer 1 = the whole verdict view with every disclosure subtree removed. */
function layer1Text(): string {
  const body = document.body.cloneNode(true) as HTMLElement;
  for (const d of Array.from(body.querySelectorAll("details"))) d.remove();
  return body.textContent ?? "";
}

function composed(receipt: VerdictReceipt) {
  return (
    <PipelineView
      state={{ phase: "verdict", receipt }}
      replay={false}
      onRerun={() => {}}
      onReset={() => {}}
    />
  );
}

describe("verdict view layer 1 (SPEC-UIUX §1c)", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  beforeEach: stub `fetch` with `vi.fn()` (the inspect panel and evidence drawers fetch); see demo-invariants.test.tsx:72-74 for the pattern.

  it.each(["per-arm-infeasible-receipt.json", "active-share-warnings-receipt.json"] as const)(
    "renders no enum code string in layer 1 (%s)",
    (fixture) => {
      const receipt = load(fixture);
      render(composed(receipt));
      const layer1 = layer1Text();
      for (const code of ENUM_CODES) expect(layer1).not.toContain(code);
    },
  );

  it.each(["per-arm-infeasible-receipt.json", "active-share-warnings-receipt.json"] as const)(
    "carries its own codes verbatim once the disclosures open (%s)",
    (fixture) => {
      const receipt = load(fixture);
      render(composed(receipt));
      for (const summary of Array.from(document.querySelectorAll("details:not([open]) > summary"))) {
        fireEvent.click(summary);
      }
      for (const code of codesIn(receipt)) {
        expect(screen.getByText(code)).toBeInTheDocument();
      }
    },
  );
});
```

(Convert the `beforeEach` note into real code: `beforeEach(() => { vi.stubGlobal("fetch", vi.fn()); });` with the import added.) This file is expected to PASS once Tasks 4–5 landed — its RED state is against `main`; run it before Task 4 to see the arm badges fail it, and after Task 5 to see it pass. A failure here after Task 5 is a Task 4/5 regression — fix there.

- [ ] **Step 2: Run — expected PASS (after Task 5)**

Run: `pnpm exec vitest run tests/ui/reader-layer.test.tsx`
Expected: 4 PASS.

- [ ] **Step 3: P1 close verification (worktree)**

Run: `pnpm exec vitest run tests/ui && pnpm typecheck && pnpm lint`
Expected: all green. The full `pnpm test` + `pnpm test:e2e` (build + serve) run once post-take, or in this worktree when no walk is live.

- [ ] **Step 4: Commit**

```bash
git add tests/ui/reader-layer.test.tsx
git commit -m "test(verdict): layer 1 of the verdict view renders no enum code"
```

### Task 8: POST-FREEZE — ignore lane worktrees in ESLint (do not start until main unfreezes)

**Gate: this task starts only after the take has completed and `main` has unfrozen.** It rides the `feat/two-layer-reader` branch (merging with it) or lands directly on `main`, whichever is current when the gate opens — the design doc ruling sequences it "once main unfreezes"; it is never executed during the freeze.

**Files:**
- Modify: `eslint.config.mjs` (the `ignores` array)

**Interfaces:**
- Produces: `pnpm lint` on the main checkout no longer traverses `.worktrees/**` (ESLint 9 flat config's dot-directory traversal made a lane worktree double-lint).

- [ ] **Step 1: Add `".worktrees/**"` to the `ignores` array in `eslint.config.mjs`**

- [ ] **Step 2: Verify the traversal is gone — from the MAIN checkout, with a lane worktree present**

```bash
mkdir -p .worktrees/lint-probe
printf 'var x = ;\n' > .worktrees/lint-probe/bad.ts
pnpm lint; echo "exit=$?"
rm -rf .worktrees/lint-probe
```
Expected: `exit=0` — the deliberately broken probe file produces no lint error because `.worktrees/**` is ignored.

- [ ] **Step 3: Commit**

```bash
git add eslint.config.mjs
git commit -m "chore(lint): ignore lane worktrees under .worktrees/"
```

---

## Appendix A — recorder-contract changes (named for the owner; never applied silently)

`.demo-video/` is untracked and the recorder is the take's own tool. Design register §13: a bound hook is never renamed silently — if the redesigned register is the one filmed (i.e. this branch is merged, deployed, and verified before a later natural prime), the recorder's owner applies, under TAKE-RUNBOOK sequencing:

| # | Where (`.demo-video/record.js`) | Today | Becomes |
|---|---|---|---|
| RC-1 | `:80-87` chip settle condition-wait | text settles to `Demo candidate: <mint>` / `demo candidate unavailable`; excludes `loading` | settles to `A demo position is ready — one click gives its verdict` / `No demo position is ready right now — paste a position mint to evaluate your own.`; loading marker `Checking for a demo position` |
| RC-2 | `:197-200`, `:222-225`, `:576` `chipState` reads | `chipText.startsWith("Demo candidate: ")` | `chipText.startsWith("A demo position is ready")` |
| RC-3 | `:245` mint extraction | strip `Demo candidate: ` from the chip line | open `[data-slot='demo-chip-detail']`, read `Demo candidate: <mint>` from inside it (the layer-2 line keeps that exact string) |
| RC-4 | `:480-484`, `:533` hero hash glides | `glide(…, "[data-slot='verdict-hashes']")` directly | click the hero's `details > summary` ("Technical detail") first; the hash slot, `aria-label`, and data-slot names are unchanged |
| RC-5 | beat-7 landing close-up scroll offset (`:566-578`: CSS zoom 1.7 on `main`, attribution scrolled to 430px) | F1 assumes the statement-top → attribution-top distance is ≤248px unzoomed; at 430, statement viewport-top = 430 − d×1.7 (d=248 → 8px clearance) | apply the measured offset **304px** at beat 7: at d=304 the statement's viewport-top is 430 − 304×1.7 = **−86.8px — the product statement sits fully out of frame**; set beat 7's scroll target to ≈**525px** (= d×1.7 + 8) to restore the budget's 8px statement clearance; values from the 2026-12-10 measurement |

Measured against the reader-first front door (2026-12-10, worktree `two-layer-reader` @85d6e05): statement-top (the product statement `<p>` "Action verdicts with reproducible receipts…", the recorder's own anchor at `record.js:203,228,574`) to CoinGecko attribution-top is **304px**, exceeding design register §13.2 F1's 248px budget by 56px. Method: Playwright Chromium, viewport 1280×800, dark theme (the `.dark` class is the default on `<html>`), unzoomed, chip available via route-mocked `GET /api/demo-candidate` → `{"ok":true,"candidate":{"positionMint":"F1MEASUREMENTMINT…"}}`; two samples on reload (statement 104 / attribution 408 → both 304px, identical, no third sample needed). The new nothing-evaluated `<p>` (src/app/page.tsx) and the chip's "Technical detail" summary row (src/components/landing/mint-input.tsx) account for the extra height. F1 is therefore **revamp-pending-owed**: the §13.2 F1 budget line (248px → 304px, with the derived beat-7 scroll offset 430px → 525px) is an amendment owed to the design-register owner on the `docs/design-register-plan` branch — not applied here.

Untouched hooks: `[data-slot='verdict-hero']` (`:303`), `[data-slot='verdict-outcome']` span/legend shape, `[data-slot='net-value']`, the run input stage button, the demo control's hrefs — all preserved in shape by Tasks 2/4/5.

## Self-review record

- Spec coverage: every line of the amendment's lpverdict section maps to a task (landing → 1–3; hero → 4; arm cards + heat caption → 5–6; inspect/evidence/replay explicitly untouched; take rule → Appendix A + P2 non-plan; ESLint follow-up → 8). The amendment's automated acceptance is Tasks 3 + 7; disclosure keyboard-reachability is native `<details>` + Review Focus 4; retired-line test rewrites happen exactly once (supersession map).
- Step scan: every step writes exactly one thing; copy, schemas, slots, and selectors are pinned so no step decides anything.
- Type consistency: the copy-module exports (`verdictPlainSentence`, `armPlainSentence`, `armStatePlainLabel`, `armStateLegendLine`, `RECEIPT_PLAIN_LINE`, `HEAT_CAPTION`) and the chip constants are defined once (Interfaces blocks) and consumed under the same names everywhere.
- Review Focus: five input classes, each with its owning test named above.
- Proportion: the plan decides; the implementer writes the code.
