import type { Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

/**
 * Accessibility sweep helpers (Task 46 skeleton, completed in Task 57):
 * the shared seams Task 57's axe checks and the scripted full-keyboard
 * walkthrough run through, so every screen is measured the same way.
 */

/** The scenario slug a `/run?scenario=<slug>` screen is driven with. */
export async function openRunScenario(page: Page, scenario: string): Promise<void> {
  await page.goto(`/run?scenario=${encodeURIComponent(scenario)}`);
  await page.waitForLoadState("networkidle");
}

/**
 * Runs axe against the page in its current state. Task 57 asserts zero
 * violations on every screen in the fixture set; the WCAG tag set is the
 * AA subset the spec pins (SPEC-FE §8).
 */
export function axeScan(page: Page): AxeBuilder {
  return new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
}

/**
 * Walks the page with Tab from the document body and records the focus
 * order. Task 57 asserts the order follows pipeline order and that focus
 * never traps (the recorded cycle repeats no element before Escape).
 */
export async function focusOrder(page: Page, maxStops: number): Promise<string[]> {
  const stops: string[] = [];
  await page.keyboard.press("Tab");
  while (stops.length < maxStops) {
    const active = await page.evaluate(() => {
      const el = document.activeElement;
      if (el === null || el === document.body) return null;
      return `${el.tagName.toLowerCase()}:${el.getAttribute("aria-label") ?? el.textContent?.trim() ?? ""}`;
    });
    if (active === null) break;
    if (stops.includes(active)) break; // focus wrapped — no trap asserted downstream
    stops.push(active);
    await page.keyboard.press("Tab");
  }
  return stops;
}
