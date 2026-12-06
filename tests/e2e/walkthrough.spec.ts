import { expect, test } from "@playwright/test";

import { axeScan, focusOrder, openRunScenario } from "./a11y-helpers";

/**
 * The accessibility sweep skeleton (Task 46, completed in Task 57): the
 * fixture-mode app serves every screen from a `scenario` slug, so the
 * sweep drives `/run?scenario=<name>` per screen — landing, each import
 * rejection, each terminal failure, economics, verdict incl. UNCERTAIN,
 * replay, evidence, inspect — and asserts WCAG AA plus the scripted
 * full-keyboard path.
 *
 * The boot smokes stay live so CI's e2e job keeps proving the fixture-mode
 * app builds and serves; the sweep assertions themselves are `fixme` until
 * Task 57 fills them in (its Step 1 wants the first real RED, and the
 * screens under sweep are still being built through batch 6).
 */

test.describe("a11y sweep skeleton", () => {
  test("the fixture-mode app serves the demo run screen", async ({ page }) => {
    await openRunScenario(page, "robust-rebalance");
    await expect(page).toHaveTitle(/LPVerdict/);
  });

  test("the landing screen renders", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/LPVerdict/);
  });

  test.fixme("every screen in the fixture set carries no axe violations", async ({ page }) => {
    for (const scenario of ["robust-rebalance", "uncertain", "per-arm-infeasible", "insufficient-history"]) {
      await openRunScenario(page, scenario);
      const results = await axeScan(page).analyze();
      expect(results.violations, scenario).toEqual([]);
    }
  });

  test.fixme("keyboard focus follows pipeline order without trapping", async ({ page }) => {
    await openRunScenario(page, "robust-rebalance");
    const stops = await focusOrder(page, 30);
    expect(stops.length).toBeGreaterThan(0);
  });
});
