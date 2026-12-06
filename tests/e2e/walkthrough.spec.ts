import { expect, test, type Page } from "@playwright/test";

import {
  axeScan,
  installScenarioClock,
  nextFocusStop,
  openRunScenario,
  receiptRegionRank,
  runScenarioToSettled,
  settleAnimations,
  type FocusStop,
} from "./a11y-helpers";

/**
 * The accessibility sweep (Task 57, completing the Task 46 skeleton): the
 * fixture-mode app serves every screen from a `scenario` slug, so the sweep
 * drives `/run?scenario=<name>` per screen — landing, each import rejection,
 * each terminal failure, economics, verdict incl. UNCERTAIN, replay,
 * evidence, inspect — and asserts WCAG AA (axe, SPEC-FE §8's tag set) plus
 * the scripted full-keyboard path (SPEC-FE §7): mint entry → run start →
 * every disclosure → evidence drawers → inspect action, focus order
 * following pipeline order, no traps, no color-only state, contrast ≥ 4.5:1
 * (axe's color-contrast rule), reduced motion honored.
 *
 * The boot smokes stay live so CI's e2e job keeps proving the fixture-mode
 * app builds and serves.
 */

test.describe.configure({ mode: "serial" });

/** The scenario runs whose settled receipt screens the sweep measures. */
const RECEIPT_SCENARIOS = ["robust-rebalance", "uncertain", "per-arm-infeasible"] as const;

/** The bound import-rejection slugs (Task 46): one screen per class-(i) reason. */
const REJECTION_SLUGS = [
  "rejection-non-orca-position",
  "rejection-non-orca-protocol",
  "rejection-adaptive-fee-pool",
  "rejection-splash-full-range-pool",
  "rejection-vault-owned-position",
  "rejection-position-bundle",
  "rejection-non-transferable-position",
  "rejection-unsupported-token-extension",
  "rejection-owner-mismatch",
] as const;

/** The bound typed-failure slugs (Task 46): one screen per class-(ii) code. */
const FAILURE_SLUGS = [
  "failure-anomaly-unsupported",
  "failure-cursor-failure",
  "failure-data-coverage-insufficient",
  "failure-discovery-unsupported",
  "failure-insufficient-history",
  "failure-pool-price-mismatch",
  "failure-reward-valuation-unsupported",
  "failure-snapshot-unstable",
  "failure-stale-source",
] as const;

/** Every focusable demo mint, from the scenario's own discovery walk. */
async function demoMint(page: Page, scenario: string): Promise<string> {
  const response = await page.request.get(`/api/demo-candidate?scenario=${encodeURIComponent(scenario)}`);
  expect(response.ok(), "demo-candidate walk succeeds in fixture mode").toBe(true);
  const payload = (await response.json()) as { ok: boolean; candidate?: { positionMint: string } };
  expect(payload.ok, "the walk returns a candidate").toBe(true);
  return payload.candidate!.positionMint;
}

/** The violation shape the summary consumes — structural, so the axe-core
 * types stay a transitive dependency the suite never imports by name. */
interface Violation {
  id: string;
  impact?: string | null;
  nodes: { target: unknown[] }[];
}

/** Compact axe failure summary — the full violation objects are unreadable in a diff. */
function violationSummary(label: string, violations: Violation[]): string[] {
  return violations.map(
    (v) =>
      `${label} [${v.id}] impact=${v.impact} x${v.nodes.length}: ${v.nodes
        .slice(0, 4)
        .map((n) => n.target.map((part) => (typeof part === "string" ? part : "")).join(" "))
        .join(" | ")}`,
  );
}

/** Runs axe on the current page and asserts zero AA violations. */
async function expectNoViolations(page: Page, label: string): Promise<void> {
  const results = await axeScan(page).analyze();
  expect(violationSummary(label, results.violations), `${label}: axe AA violations`).toEqual([]);
}

/**
 * The scripted keyboard walk over a settled receipt screen (SPEC-FE §7).
 * Every stop's region rank must read non-decreasing in pipeline order, the
 * first evidence drawer must open and close by keyboard with focus
 * restored, the inspect control must be reachable and operable (its one
 * POST renders the typed receipt and the spent note), and the cycle must
 * wrap — the last stop repeated is the no-trap evidence.
 */
async function walkReceiptPage(page: Page): Promise<void> {
  const stops: FocusStop[] = [];
  let lastRank = -1;
  let drawerOpened = false;
  let inspected = false;
  let wrapped = false;

  while (stops.length < 60) {
    const stop = await nextFocusStop(page);
    if (stop === null) break;
    if (stops.some((seen) => seen.path === stop.path)) {
      wrapped = true;
      break;
    }
    stops.push(stop);

    if (!stop.inDialog && stop.region !== null) {
      const rank = receiptRegionRank(stop);
      if (rank !== null) {
        expect(rank, `focus order at ${stop.describe}`).toBeGreaterThanOrEqual(lastRank);
        lastRank = Math.max(lastRank, rank);
      }
    }

    // Waypoint: the cell evidence drawer — open it by keyboard, walk its
    // contents, close with Escape, and require focus back on the trigger.
    if (!drawerOpened && !stop.inDialog && stop.describe.startsWith('button "Evidence for cell')) {
      drawerOpened = true;
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await settleAnimations(page);
      const results = await axeScan(page).include("[role='dialog']").analyze();
      expect(violationSummary("evidence drawer (open)", results.violations)).toEqual([]);
      // A formula link is reachable inside the open drawer.
      await expect(dialog.getByRole("link").first()).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      const restored = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
      expect(restored, "focus returns to the drawer trigger").toContain("Evidence for cell");
      continue;
    }

    // Waypoint: the inspection control — fire the one simulation by
    // keyboard and require the typed receipt and the spent note.
    if (!inspected && !stop.inDialog && /^button "Inspect /.test(stop.describe)) {
      inspected = true;
      await page.keyboard.press("Enter");
      await expect(page.locator("[data-slot='inspect-spent']")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText("inspection spent: one simulation per run")).toBeVisible();
      continue;
    }
  }

  expect(stops.length, "the walk visits every focusable stop").toBeGreaterThan(10);
  expect(drawerOpened, "an evidence drawer is keyboard-reachable").toBe(true);
  expect(inspected, "the inspect control is keyboard-reachable and operable").toBe(true);
  expect(wrapped, "focus wraps to the top: the cycle never traps").toBe(true);
}

test.describe("boot smokes", () => {
  test("the fixture-mode app serves the demo run screen", async ({ page }) => {
    await openRunScenario(page, "robust-rebalance");
    await expect(page).toHaveTitle(/LPVerdict/);
  });

  test("the landing screen renders", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/LPVerdict/);
  });
});

test.describe("full-keyboard walkthrough", () => {
  test("happy path: mint entry → run start → disclosures → drawer → inspect → receipt", async ({ page }) => {
    await installScenarioClock(page, "per-arm-infeasible");
    await openRunScenario(page, "per-arm-infeasible");

    // Mint entry and run start by keyboard alone: the first stop is the
    // mint field, typing fills it, Enter submits the form (the run start).
    const first = await nextFocusStop(page);
    expect(first, "first Tab lands on the mint field").not.toBeNull();
    expect(first!.describe).toContain("input");
    await page.keyboard.type(await demoMint(page, "per-arm-infeasible"));
    await page.keyboard.press("Enter");
    await page.locator("[data-slot='verdict-hero']").waitFor({ state: "visible", timeout: 30_000 });
    await settleAnimations(page);

    // The outcome reads by icon + text, never color alone.
    const outcome = page.locator("[data-slot='verdict-outcome']");
    await expect(outcome.locator("svg").first()).toBeAttached();
    expect((await outcome.textContent()) ?? "").toContain("WAIT");
    // A conditional verdict carries its plain-language legend.
    await expect(page.getByText("Right in normal cases, fails under stress: failing cells shown.")).toBeVisible();

    // Per-arm states are text badges (receipt fields), never color-only rows.
    const armStates = page.locator("[data-slot='arm-state']");
    const armStateCount = await armStates.count();
    for (let index = 0; index < armStateCount; index++) {
      expect((await armStates.nth(index).textContent()) ?? "").not.toBe("");
    }

    await walkReceiptPage(page);
  });

  test("UNCERTAIN path: the verdict slot shows icon + word and its legend, strip carries glyphs", async ({ page }) => {
    await installScenarioClock(page, "robust-rebalance");
    await openRunScenario(page, "robust-rebalance");
    const first = await nextFocusStop(page);
    expect(first, "first Tab lands on the mint field").not.toBeNull();
    await page.keyboard.type(await demoMint(page, "robust-rebalance"));
    await page.keyboard.press("Enter");
    await page.locator("[data-slot='verdict-hero']").waitFor({ state: "visible", timeout: 30_000 });
    await settleAnimations(page);

    // UNCERTAIN occupies the verdict slot at full prominence as icon + word.
    const badge = page.locator("[data-slot='uncertain-badge']");
    await expect(badge).toBeVisible();
    await expect(badge.locator("svg").first()).toBeAttached();
    expect((await badge.textContent()) ?? "").toContain("UNCERTAIN");
    await expect(page.getByText("We can't prove the numbers: no recommendation.")).toBeVisible();

    // The heat strip's marks carry sign glyphs (never color-only) and sit
    // behind the complete text table with the classification counts.
    const heatCells = page.locator("[data-slot='heat-cell']");
    // One batched DOM pass: the strip carries ~1,500–1,800 marks and a
    // per-cell textContent() round-trip exceeds CI's test timeout.
    const glyphs = (await heatCells.allTextContents()).map((text) => text.trim());
    expect(glyphs.length, "the heat strip renders marks").toBeGreaterThan(0);
    for (const [index, glyph] of glyphs.entries()) {
      expect(["+", "-", "0"], `glyph on heat cell ${index}`).toContain(glyph);
    }
    await expect(page.locator("[data-slot='heat-grid']")).toHaveAttribute("aria-hidden", "true");
    await expect(page.locator("[data-slot='heat-counts']")).toContainText("above");
    await expect(page.locator("[data-slot='heat-strip'] table")).toBeVisible();

    // The in-range state reads by icon + words.
    const rangeState = page.locator("[data-slot='range-state']");
    if ((await rangeState.count()) > 0) {
      await expect(rangeState.locator("svg").first()).toBeAttached();
      expect((await rangeState.textContent()) ?? "").not.toBe("");
    }

    await walkReceiptPage(page);
  });

  test("replay page: the honesty boundary renders and Re-run hands back to input", async ({ page }) => {
    const post = await page.request.post("/api/verdict?scenario=robust-rebalance", {
      data: { demo: true },
    });
    expect(post.ok()).toBe(true);
    const receipt = (await post.json()) as { class: string; receipt?: { snapshotId: string } };
    expect(receipt.class).toBe("receipt");
    const snapshotId = receipt.receipt!.snapshotId;

    // The replay page's freshness boundary is server-rendered, and the
    // fixture receipts are born past their 90-second window against the
    // real wall clock: the page shows the expired state with the follow-on
    // inspect action disabled (ADR-12.3 — stale, not hidden) and Re-run as
    // the live control.
    await page.goto(`/replay/${encodeURIComponent(snapshotId)}`);
    await page.locator("[data-slot='verdict-hero']").waitFor({ state: "visible" });
    await settleAnimations(page);
    await expect(page.locator("[data-slot='replay-banner']")).toBeVisible();
    const expired = page.locator("[data-slot='verdict-expired']");
    await expect(expired).toBeVisible();
    await expect(expired.getByRole("heading", { name: "verdict expired: re-verify" })).toBeVisible();
    const followOn = page.locator("[data-slot='follow-on-inspect']");
    await expect(followOn).toHaveAttribute("aria-disabled", "true");
    expect(await followOn.locator("a").count()).toBe(0);

    // The live control hands back to the input stage by keyboard.
    await expired.getByRole("link", { name: "Re-run" }).click();
    await page.waitForURL(/\/run$/);
    await expect(page.getByLabel("Position mint entry", { exact: true })).toBeVisible();
  });

  test("landing: mint entry by keyboard hands off to the run view", async ({ page }) => {
    await page.goto("/");
    const first = await nextFocusStop(page);
    expect(first, "first Tab lands in the header or the mint field").not.toBeNull();
    const mint = page.getByLabel("Position mint", { exact: true });
    await mint.fill(await demoMint(page, "robust-rebalance"));
    await mint.press("Enter");
    await page.waitForURL(/\/run\?positionMint=/);
    // The run view owns the POST; in fixture mode the hand-off POSTs the
    // fixture-root world (the import-walk world, not a full pipeline
    // scenario), which surfaces the typed transport panel honestly — the
    // full input→receipt keyboard path runs on the scenario input stage.
    const transport = page.locator("section[aria-label='Transport error']");
    await transport.waitFor({ state: "visible", timeout: 30_000 });
    await expect(transport.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});

test.describe("axe sweep over the fixture set", () => {
  test.setTimeout(120_000);

  test("landing, legend and the run input stage", async ({ page }) => {
    await page.goto("/");
    await expectNoViolations(page, "landing");
    await page.goto("/legend");
    await expectNoViolations(page, "legend");
    await openRunScenario(page, "per-arm-infeasible");
    await expectNoViolations(page, "run input stage");
  });

  for (const scenario of RECEIPT_SCENARIOS) {
    test(`receipt screen: ${scenario}`, async ({ page }) => {
      await runScenarioToSettled(page, scenario);
      expect(await page.locator("[data-slot='verdict-hero']").count(), "scenario settles on a receipt").toBe(1);
      await expectNoViolations(page, `receipt ${scenario}`);
    });
  }

  test("pipeline typed failure: INSUFFICIENT_HISTORY", async ({ page }) => {
    await runScenarioToSettled(page, "insufficient-history");
    await expect(page.locator("[data-screen='terminal-failure']")).toBeVisible();
    await expectNoViolations(page, "typed failure insufficient-history");
  });

  for (const slug of REJECTION_SLUGS) {
    test(`import rejection screen: ${slug}`, async ({ page }) => {
      await runScenarioToSettled(page, slug);
      await expect(page.locator("[data-screen='import-rejection']")).toBeVisible();
      await expectNoViolations(page, slug);
    });
  }

  for (const slug of FAILURE_SLUGS) {
    test(`terminal failure screen: ${slug}`, async ({ page }) => {
      await runScenarioToSettled(page, slug);
      await expect(page.locator("[data-screen='terminal-failure']")).toBeVisible();
      await expectNoViolations(page, slug);
    });
  }

  test("replay, evidence and run-view screens for a stored receipt", async ({ page }) => {
    const post = await page.request.post("/api/verdict?scenario=robust-rebalance", {
      data: { demo: true },
    });
    const receipt = (await post.json()) as { receipt?: { snapshotId: string } };
    const snapshotId = receipt.receipt!.snapshotId;

    await page.goto(`/replay/${encodeURIComponent(snapshotId)}`);
    await page.locator("[data-slot='verdict-hero']").waitFor({ state: "visible" });
    await settleAnimations(page);
    await expectNoViolations(page, "replay");

    await page.goto(`/evidence/${encodeURIComponent(snapshotId)}`);
    await page.locator("[data-screen='evidence']").waitFor({ state: "visible" });
    await expectNoViolations(page, "evidence");

    await page.goto(`/run/${encodeURIComponent(snapshotId)}`);
    await page.locator("[data-slot='verdict-hero']").waitFor({ state: "visible", timeout: 30_000 });
    await settleAnimations(page);
    await expectNoViolations(page, "run replay");
  });

  test("typed not-found states", async ({ page }) => {
    const bogus = "z".repeat(44);
    await page.goto(`/replay/${bogus}`);
    await expectNoViolations(page, "replay not found");
    await page.goto(`/evidence/${bogus}`);
    await expectNoViolations(page, "evidence not found");
  });

  test("reduced motion freezes the staged reveal and the progress indicator", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });

    // Hold the verdict POST so the run stays in flight while asserted: the
    // skeleton's pulse dot is the progress indicator SPEC-FE §7 names.
    // Each held POST pushes its resolver; a leg's finally releases the one
    // its click created (the last pushed so far).
    const releases: Array<() => void> = [];
    await page.route("**/api/verdict*", async (route) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      releases.push(resolve);
      await promise;
      await route.continue();
    });
    const skeleton = page.locator("section[aria-label='Pipeline progress']");
    const pulseDot = skeleton.locator("span[aria-hidden='true']");

    try {
      await openRunScenario(page, "per-arm-infeasible");
      await page.getByRole("button", { name: "Load the deterministic demo candidate" }).click();
      await skeleton.waitFor({ state: "visible" });
      const pulse = await pulseDot.evaluate((el) => getComputedStyle(el).animationName);
      expect(pulse, "the progress pulse is off under prefers-reduced-motion").toBe("none");
    } finally {
      releases.at(-1)?.();
      await skeleton.waitFor({ state: "hidden", timeout: 30_000 });
      await settleAnimations(page);
    }

    const hero = page.locator("[data-slot='verdict-hero']");
    await expect(hero).toBeVisible();
    const reduced = await hero.evaluate((el) => {
      const style = getComputedStyle(el);
      return { name: style.animationName, duration: style.animationDuration, opacity: style.opacity };
    });
    expect(
      reduced.name === "none" || Number.parseFloat(reduced.duration) <= 0.01,
      "the reveal animation is off under prefers-reduced-motion",
    ).toBe(true);
    expect(Number.parseFloat(reduced.opacity), "the hero is fully visible under reduced motion").toBeGreaterThan(0.99);

    // Without the preference the indicator pulses and the reveal runs.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    try {
      await page.getByRole("button", { name: "Start a new run" }).click();
      await page.getByRole("button", { name: "Load the deterministic demo candidate" }).click();
      await skeleton.waitFor({ state: "visible" });
      const pulse = await pulseDot.evaluate((el) => getComputedStyle(el).animationName);
      expect(pulse, "the progress pulse runs without the preference").not.toBe("none");
    } finally {
      releases.at(-1)?.();
      await skeleton.waitFor({ state: "hidden", timeout: 30_000 });
    }

    const full = await hero.evaluate((el) => {
      const style = getComputedStyle(el);
      return { name: style.animationName, duration: style.animationDuration };
    });
    expect(Number.parseFloat(full.duration), "the reveal animation runs without the preference").toBeGreaterThan(0);
    await page.unroute("**/api/verdict*");
  });
});
