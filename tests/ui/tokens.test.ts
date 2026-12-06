import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatDelta, formatValue } from "@/lib/format";

const ROOT = join(import.meta.dirname, "../..");
const css = readFileSync(join(ROOT, "src/app/globals.css"), "utf8");
const layout = readFileSync(join(ROOT, "src/app/layout.tsx"), "utf8");

function block(source: string, selector: string): string {
  const match = source.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`block ${selector} not found`);
  const body = match[1];
  if (body === undefined) throw new Error(`block ${selector} is empty`);
  return body;
}

describe("token spine", () => {
  it("defaults the document to the dark theme on <html>", () => {
    expect(layout).toMatch(/<html[^>]*className="dark"/);
  });

  it("declares the pure-black dark token set", () => {
    expect(css).toContain("--terminal-background: oklch(0 0 0)");
    expect(css).toContain("--terminal-foreground: oklch(0.985 0 0)");
    expect(css).toContain("--terminal-card: oklch(0.145 0 0)");
    expect(css).toContain("--terminal-popover: oklch(0.145 0 0)");
    expect(css).toContain("--terminal-primary: oklch(0.985 0 0)");
    expect(css).toContain("--terminal-primary-foreground: oklch(0.145 0 0)");
    expect(css).toContain("--terminal-secondary: oklch(0.205 0 0)");
    expect(css).toContain("--terminal-muted: oklch(0.205 0 0)");
    expect(css).toContain("--terminal-accent: oklch(0.205 0 0)");
    expect(css).toContain("--terminal-muted-foreground: oklch(0.708 0 0)");
    // Raised from oklch(0.55 …) by the Task 57 sweep: 0.55 on the dark card
    // measured 3.71:1 (axe color-contrast) — the WCAG AA both-modes floor
    // (SPEC-FE §1/§7) needs ≥ 4.5:1, so the hue keeps its role at 0.62.
    expect(css).toContain("--terminal-destructive: oklch(0.62 0.19 25)");
    expect(css).toContain("--terminal-border: oklch(1 0 0 / 10%)");
    expect(css).toContain("--terminal-input: oklch(1 0 0 / 10%)");
    expect(css).toContain("--terminal-ring: oklch(0.556 0 0)");
    expect(css).toContain("--terminal-border-subtle: oklch(1 0 0 / 6%)");
    expect(css).toContain("--terminal-border-emphasis: oklch(1 0 0 / 18%)");
    const dark = block(css, "\\.dark");
    expect(dark).toContain("--background: var(--terminal-background)");
    expect(dark).toContain("--muted-foreground: var(--terminal-muted-foreground)");
    expect(dark).toContain("--border-subtle: var(--terminal-border-subtle)");
    expect(dark).toContain("--border-emphasis: var(--terminal-border-emphasis)");
  });

  it("pins the SPEC-UIUX §1b chart series hues", () => {
    expect(css).toContain("--chart-1: oklch(0.70 0.17 245)");
    expect(css).toContain("--chart-2: oklch(0.75 0.15 165)");
    expect(css).toContain("--chart-3: oklch(0.75 0.15 85)");
    expect(css).toContain("--chart-4: oklch(0.55 0.01 255)");
    expect(css).toContain("--chart-5: oklch(0.45 0.01 255)");
  });

  it("declares the light theme for WCAG AA", () => {
    const light = block(css, ":root");
    expect(light).toContain("--background: oklch(0.985 0 0)");
    expect(light).toContain("--foreground: oklch(0.145 0 0)");
    expect(light).toContain("--card: oklch(1 0 0)");
    expect(light).toContain("--primary: oklch(0.145 0 0)");
    expect(light).toContain("--primary-foreground: oklch(0.985 0 0)");
    expect(light).toContain("--muted: oklch(0.945 0 0)");
    expect(light).toContain("--muted-foreground: oklch(0.45 0 0)");
    expect(light).toContain("--border: oklch(0.145 0 0 / 12%)");
    expect(light).toContain("--destructive: oklch(0.55 0.19 25)");
    expect(light).toContain("--border-subtle: oklch(0.145 0 0 / 8%)");
    expect(light).toContain("--border-emphasis: oklch(0.145 0 0 / 22%)");
  });

  it("sets radius 6px with the 4px badge/input tier", () => {
    expect(css).toContain("--radius: 0.375rem");
    expect(css).toContain("--radius-md: calc(var(--radius) - 2px)");
  });

  it("declares the four status tints", () => {
    expect(css).toContain("--tint-success: oklch(0.75 0.15 165 / 0.15)");
    expect(css).toContain("--tint-warning: oklch(0.75 0.15 85 / 0.15)");
    expect(css).toContain("--tint-error: oklch(0.55 0.19 25 / 0.15)");
    expect(css).toContain("--tint-neutral: oklch(0.708 0 0 / 0.15)");
    const dark = block(css, "\\.dark");
    expect(dark).toContain("--tint-success-label: var(--terminal-tint-success-label)");
    expect(dark).toContain("--tint-warning-label: var(--terminal-tint-warning-label)");
    expect(dark).toContain("--tint-error-label: var(--terminal-tint-error-label)");
    expect(dark).toContain("--tint-neutral-label: var(--terminal-tint-neutral-label)");
  });

  it("declares the three text-tier utilities", () => {
    expect(css).toContain("@utility text-emphasis");
    expect(css).toMatch(
      /@utility text-emphasis\s*\{\s*color:\s*var\(--foreground\);?\s*\}/,
    );
    expect(css).toMatch(
      /@utility text-subtle\s*\{\s*color:\s*var\(--muted-foreground\);?\s*\}/,
    );
    expect(css).toMatch(
      /\.text-muted\.text-muted\s*\{\s*color:\s*color-mix\(in oklab, var\(--muted-foreground\) 80%, transparent\);?\s*\}/,
    );
  });

  it("uses only token colors — no raw hex", () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("pins the single easing curve", () => {
    expect(css).toContain("--ease-out-expo: cubic-bezier(0.16, 1, 0.3, 1)");
  });

  it("falls back to static content under prefers-reduced-motion", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });

  it("names the plan's keyframes", () => {
    for (const name of [
      "scale-in",
      "fade-in",
      "fade-in-blur",
      "slide-up-fade",
      "slide-down-fade",
      "slide-left-fade",
      "slide-right-fade",
      "spinner",
    ]) {
      expect(css).toContain(`@keyframes ${name}`);
    }
  });

  it("imports tw-animate-css and declares the dark custom variant", () => {
    expect(css).toContain('@import "tw-animate-css"');
    expect(css).toContain("@custom-variant dark (&:is(.dark *));");
  });

  it("loads Inter via next/font with a system mono stack", () => {
    expect(layout).toContain('import { Inter } from "next/font/google"');
    expect(css).toContain("--font-mono: ui-monospace, SFMono-Regular, Menlo, monospace");
  });
});

describe("formatters", () => {
  it("groups digits and appends the unit", () => {
    expect(formatValue("5857864.376269", "B")).toBe("5,857,864.376269 B");
    expect(formatValue("1234.5")).toBe("1,234.5");
    expect(formatValue("-987.65", "USD")).toBe("-987.65 USD");
  });

  it("preserves fractional precision verbatim", () => {
    expect(formatValue("0.000000001")).toBe("0.000000001");
  });

  it("returns non-numeric input unchanged", () => {
    expect(formatValue("n/a", "B")).toBe("n/a");
  });

  it("maps delta sign to badge direction", () => {
    expect(formatDelta("-0.031")).toEqual({ text: "-0.031", direction: "error" });
    expect(formatDelta("0.031")).toEqual({ text: "+0.031", direction: "success" });
    expect(formatDelta("0.000")).toEqual({ text: "0.000", direction: "neutral" });
    expect(formatDelta("-1234.5").text).toBe("-1,234.5");
  });
});

describe("component stock", () => {
  it("exposes cn()", () => {
    const utils = readFileSync(join(ROOT, "src/lib/utils.ts"), "utf8");
    expect(utils).toMatch(/export.*\bcn\b/);
  });

  it("renders the CoinGecko attribution", () => {
    const attribution = readFileSync(
      join(ROOT, "src/components/attribution.tsx"),
      "utf8",
    );
    expect(attribution).toContain("On-chain data provided by");
    expect(attribution).toContain("https://www.coingecko.com/en/api/");
  });

  it("vendors Tremor components with Apache-2.0 attribution headers", () => {
    for (const file of [
      "tracker.tsx",
      "category-bar.tsx",
      "badge.tsx",
      "kpi-card.tsx",
    ]) {
      const source = readFileSync(
        join(ROOT, "src/components/tremor", file),
        "utf8",
      );
      expect(source).toMatch(/Apache/i);
    }
  });
});
