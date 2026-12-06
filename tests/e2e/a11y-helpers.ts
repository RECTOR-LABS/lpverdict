import { readFileSync } from "node:fs";
import path from "node:path";

import type { Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

/**
 * Accessibility sweep helpers (Task 46 skeleton, completed in Task 57):
 * the shared seams the axe checks and the scripted full-keyboard walkthrough
 * run through, so every screen is measured the same way.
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
 * Jumps every finite CSS animation/transition on the page to its final
 * state (`both` fill keeps it there), so axe's contrast measurement reads
 * settled pixels: the receipt screen's staggered provenance rows fade in
 * over ~550ms, and a scan racing that window composites half-faded text
 * into a false contrast failure. Infinite animations (spinners) are left
 * running — they carry no text whose contrast axe measures.
 */
export async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      const timing = animation.effect?.getTiming();
      if (timing?.iterations === Infinity) continue;
      try {
        animation.finish();
      } catch {
        // Already finished or not finishable; the settled state is what it is.
      }
    }
  });
}

/**
 * Installs the browser clock a scenario-instant offset ahead of the
 * scenario's pinned `nowUtc`, so a fixture receipt sits inside its
 * 90-second freshness window: the inspect control renders enabled and the
 * replay page renders unexpired. Without this the fixture clock (pinned in
 * the past by its bars) expires every receipt against the real wall clock.
 */
export async function installScenarioClock(page: Page, scenario: string, offsetMs = 10_000): Promise<void> {
  const clockFile = path.resolve(import.meta.dirname, "../../fixtures/scenarios", scenario, "now-utc.json");
  const parsed = JSON.parse(readFileSync(clockFile, "utf8")) as { nowUtc: string };
  const pinned = Date.parse(parsed.nowUtc);
  if (Number.isNaN(pinned)) throw new Error(`scenario clock for ${scenario} is not an ISO instant`);
  await page.clock.install({ time: new Date(pinned + offsetMs) });
}

/** The settled-screen markers a run can land on, in no particular order. */
const SETTLED_SELECTORS = [
  "[data-slot='verdict-hero']",
  "[data-screen='terminal-failure']",
  "[data-screen='import-rejection']",
  "section[aria-label='Transport error']",
] as const;

/** Waits for the run's settled screen and returns which marker appeared. */
async function waitForSettled(page: Page): Promise<string> {
  const matcher = page.locator(SETTLED_SELECTORS.join(", ")).first();
  await matcher.waitFor({ state: "visible", timeout: 30_000 });
  // The marker locators overlap; identify the concrete one that is visible.
  for (const selector of SETTLED_SELECTORS) {
    if (await page.locator(selector).first().isVisible()) return selector;
  }
  throw new Error("run settled without a recognized screen");
}

/**
 * Drives `/run?scenario=<slug>` through the demo-candidate button (the
 * keyboard-operable path the walkthrough uses) to the run's settled screen,
 * then settles animations for measurement. Returns the settled marker.
 */
export async function runScenarioToSettled(page: Page, slug: string): Promise<string> {
  await openRunScenario(page, slug);
  await page.getByRole("button", { name: "Load the deterministic demo candidate" }).click();
  const settled = await waitForSettled(page);
  await settleAnimations(page);
  return settled;
}

/** One keyboard focus stop, described for order and trap assertions. */
export interface FocusStop {
  /** DOM path (tag + nth-child at every ancestor level) — the wrap-safe key. */
  path: string;
  /** Nearest labelled region (`aria-label` on a section/aside/main/footer), or null. */
  region: string | null;
  /** True when the stop sits inside the app's `<main>` (a pipeline region). */
  insideMain: boolean;
  /** True when the stop sits inside a modal dialog (focus is legitimately held there). */
  inDialog: boolean;
  /** Tag name plus label/text head, for failure messages. */
  describe: string;
}

/** The label a stop's nearest labelled region resolves to. */
const REGION_TAGS = ["SECTION", "ASIDE", "MAIN", "FOOTER", "FORM", "NAV", "DIALOG"] as const;

/**
 * Presses Tab once and describes the newly focused element, or null when
 * focus returned to the body (the walk left the page's focusables). The
 * spec's walkthrough loop drives this primitive stop by stop, so it can
 * act at waypoints (open a drawer, fire the inspection) mid-walk.
 */
export async function nextFocusStop(page: Page): Promise<FocusStop | null> {
  await page.keyboard.press("Tab");
  return page.evaluate((regionTags: readonly string[]) => {
    const el = document.activeElement;
    if (el === null || el === document.body) return null;
    const segments: string[] = [];
    for (let node: Element | null = el; node !== null && node !== document.body; node = node.parentElement) {
      let index = 1;
      for (let sibling = node.previousElementSibling; sibling !== null; sibling = sibling.previousElementSibling) {
        index++;
      }
      segments.unshift(`${node.tagName.toLowerCase()}:nth-child(${index})`);
    }
    let region: string | null = null;
    for (let node: Element | null = el; node !== null && node !== document.body; node = node.parentElement) {
      if (node.hasAttribute("aria-label") && regionTags.includes(node.tagName)) {
        region = node.getAttribute("aria-label");
        break;
      }
    }
    const label = el.getAttribute("aria-label");
    const text = (el.getAttribute("value") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
    return {
      path: segments.join(">"),
      region,
      insideMain: el.closest("main") !== null,
      inDialog: el.closest("[role='dialog']") !== null,
      describe: `${el.tagName.toLowerCase()}${label === null ? "" : ` "${label}"`}${text === "" ? "" : ` "${text}"`}`,
    };
  }, REGION_TAGS);
}

/**
 * The receipt screen's pipeline regions (SPEC-FE §2 mount order) ranked for
 * the focus-order assertion: keyboard order must follow pipeline order, so
 * a walk's region ranks read non-decreasing until the page-level tail.
 * Nested section labels map to their enclosing region — a drifted label
 * fails the lookup loudly rather than silently passing.
 */
export const RECEIPT_REGION_RANKS: Record<string, number> = {
  "Source manifest": 0,
  "Verdict hero": 1,
  "Arithmetic provenance": 1,
  "Current economics": 2,
  "Position state": 2,
  "Pool identity": 2,
  "Token risk context": 2,
  "Reward modeling states": 2,
  "Policy flags": 2,
  "Scenario economics": 3,
  "Volume scenarios": 3,
  "Core scenario cells": 3,
  "Anomaly sample provenance": 3,
  "Coverage by day": 3,
  "Failing cells": 3,
  "Comparison": 4,
  "Action comparison": 4,
  "Stress heat strip": 4,
  "Per-arm small multiples": 4,
  "Failing stress cells": 4,
  "Inspection (simulation only)": 5,
  "Re-run with overrides": 6,
  "Evidence": 7,
};

/** Ranks a stop's region for the receipt-screen order assertion; null = page tail. */
export function receiptRegionRank(stop: FocusStop): number | null {
  if (stop.region === null || !stop.insideMain) return null;
  const rank = RECEIPT_REGION_RANKS[stop.region];
  if (rank === undefined) throw new Error(`unmapped receipt region label: "${stop.region}"`);
  return rank;
}
