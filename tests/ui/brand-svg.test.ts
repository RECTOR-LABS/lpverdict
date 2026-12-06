import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Brand SVG contracts (SPEC-UIUX §1b usage rules, plan Task 59).
 *
 * Every brand asset is hand-auditable geometry on a 24-unit grid: it must
 * parse as XML, keep its ink `currentColor`-friendly (no fill literals beyond
 * token-conformant `oklch()`), carry no gradient elements, and stay
 * chrome-neutral — the electric blue/emerald chart-series hues never enter
 * the marks (SPEC-UIUX §1b; ADR register carry from Task 49).
 */

const ROOT = join(import.meta.dirname, "../..");
const BRAND = join(ROOT, "public/brand");

const MARKS = ["lpverdict-mark-range-bracket.svg", "lpverdict-mark-gavel-scale.svg"];
const FILES = [...MARKS, "lpverdict-wordmark.svg", "lpverdict-lockup.svg"];

function read(name: string): string {
  return readFileSync(join(BRAND, name), "utf8");
}

function parse(name: string): XMLDocument {
  const doc = new DOMParser().parseFromString(read(name), "image/svg+xml");
  return doc;
}

function rootOf(doc: XMLDocument): SVGSVGElement {
  const root = doc.documentElement;
  if (root.tagName !== "svg" || root.querySelector("parsererror") !== null) {
    throw new Error(`${root.tagName}: not a well-formed SVG document`);
  }
  return root as unknown as SVGSVGElement;
}

/** Every numeric coordinate in every path must sit on the integer unit grid. */
function assertIntegerGrid(name: string, doc: XMLDocument): void {
  const d = [...doc.querySelectorAll("path")].map((p) => p.getAttribute("d") ?? "");
  expect(d.length, `${name}: no path geometry`).toBeGreaterThan(0);
  for (const path of d) {
    const numbers = path.match(/-?\d+\.?\d*/g) ?? [];
    for (const n of numbers) {
      expect(Number.isInteger(Number(n)), `${name}: off-grid coordinate ${n} in ${path}`).toBe(true);
    }
  }
}

/** No paint literal beyond `currentColor` or a token-conformant `oklch()`. */
const ALLOWED_PAINT = /^(currentColor|oklch\(\s*[\d.]+\s+[\d.]+\s+[\d.]+\s*(\/\s*[\d.%]+)?\s*\))$/;

function assertPaintDiscipline(name: string, doc: XMLDocument): void {
  const painted = [...doc.querySelectorAll<SVGElement>("*[fill], *[stroke], *[color]")];
  for (const el of painted) {
    for (const attr of ["fill", "stroke", "color"] as const) {
      const value = el.getAttribute(attr);
      if (value === null) continue;
      expect(
        ALLOWED_PAINT.test(value.trim()),
        `${name}: <${el.tagName.toLowerCase()} ${attr}="${value}"> is not currentColor/token-conformant oklch`,
      ).toBe(true);
    }
  }
  for (const el of [...doc.querySelectorAll<SVGElement>("*[style]")]) {
    const style = el.getAttribute("style") ?? "";
    expect(
      /(fill|stroke|colou?r)\s*:/.test(style),
      `${name}: <${el.tagName.toLowerCase()} style="${style}"> paints inline — paint belongs in fill/stroke attributes`,
    ).toBe(false);
  }
}

describe("brand SVG assets (SPEC-UIUX §1b)", () => {
  it("parses every asset as well-formed XML with an svg root", () => {
    for (const name of FILES) {
      const root = rootOf(parse(name));
      expect(root.tagName, name).toBe("svg");
    }
  });

  it("draws each asset on the 24-unit grid", () => {
    for (const name of FILES) {
      const doc = parse(name);
      const root = rootOf(doc);
      const [, , w, h] = (root.getAttribute("viewBox") ?? "").split(/\s+/).map(Number);
      expect(Number.isInteger(w) && Number.isInteger(h), `${name}: viewBox "${root.getAttribute("viewBox")}" is not grid units`).toBe(true);
      expect(h, `${name}: grid height must span the 24-unit band`).toBe(24);
      expect(w, `${name}: width must be a positive grid extent`).toBeGreaterThanOrEqual(24);
      assertIntegerGrid(name, doc);
    }
  });

  it("keeps the marks square 24×24 monograms", () => {
    for (const name of MARKS) {
      const [, , w, h] = (rootOf(parse(name)).getAttribute("viewBox") ?? "").split(/\s+/).map(Number);
      expect(w, name).toBe(24);
      expect(h, name).toBe(24);
    }
  });

  it("keeps every paint currentColor-friendly or token-conformant oklch", () => {
    for (const name of FILES) {
      assertPaintDiscipline(name, parse(name));
    }
  });

  it("keeps the candidate marks chrome-neutral monochrome ink", () => {
    for (const name of MARKS) {
      const source = read(name);
      // The mark never competes with arm-color semantics: any oklch literal it
      // carries must be achromatic (chroma 0) — hue lives only in chart series.
      for (const [, chroma] of source.matchAll(/oklch\(\s*[\d.]+\s+([\d.]+)\s/g)) {
        expect(Number(chroma), `${name}: chromatic ink ${chroma} inside the mark`).toBe(0);
      }
    }
  });

  it("bakes no gradients into any asset", () => {
    for (const name of FILES) {
      const doc = parse(name);
      expect(doc.querySelector("linearGradient, radialGradient"), name).toBeNull();
      expect(/Gradient/i.test(read(name)), name).toBe(false);
    }
  });

  it("renders the wordmark as outlines — no <text>, no webfont dependency", () => {
    for (const name of ["lpverdict-wordmark.svg", "lpverdict-lockup.svg"]) {
      expect(parse(name).querySelector("text, textPath"), name).toBeNull();
    }
  });

  it("exposes each asset accessibly", () => {
    for (const name of FILES) {
      const root = rootOf(parse(name));
      expect(root.getAttribute("role"), name).toBe("img");
      expect(root.getAttribute("aria-label")?.trim().length ?? 0, name).toBeGreaterThan(0);
    }
  });

  it("ships both candidate marks as distinct real renders (Task 60 chooses)", () => {
    const [range, gavel] = MARKS.map((name) =>
      [...parse(name).querySelectorAll("path")].map((p) => p.getAttribute("d")).join(" "),
    );
    expect(range.length, "range-bracket mark is empty").toBeGreaterThan(0);
    expect(gavel.length, "gavel-scale mark is empty").toBeGreaterThan(0);
    expect(range, "candidate marks must be distinct geometries").not.toBe(gavel);
  });

  it("carries the lockup as mark + wordmark on one 24-unit band", () => {
    const doc = parse("lpverdict-lockup.svg");
    const groups = doc.querySelectorAll("g");
    expect(groups.length, "lockup needs a mark group and a wordmark group").toBeGreaterThanOrEqual(2);
    const [width, height] = (rootOf(doc).getAttribute("viewBox") ?? "").split(/\s+/).slice(2).map(Number);
    expect(height, "lockup shares the 24-unit band").toBe(24);
    // The band must reach the wordmark's true extent — translate x + wordmark
    // width — or the root viewport clips the final glyph (r1: viewBox 132
    // sheared the t crossbar at x 132–136).
    const wordmarkWidth = Number(
      (rootOf(parse("lpverdict-wordmark.svg")).getAttribute("viewBox") ?? "").split(/\s+/)[2],
    );
    const translate = [...doc.querySelectorAll("g[transform]")]
      .map((g) => g.getAttribute("transform") ?? "")
      .find((t) => t.startsWith("translate"));
    const offsetX = translate ? Number(translate.match(/translate\(\s*(\d+(?:\.\d+)?)/)?.[1]) : NaN;
    expect(width, `lockup must not clip the wordmark (content extends to x=${offsetX + wordmarkWidth})`).toBeGreaterThanOrEqual(
      offsetX + wordmarkWidth,
    );
  });

  it("meets WCAG AA (≥4.5:1) for the token ink pairs the assets inherit", () => {
    const css = readFileSync(join(ROOT, "src/app/globals.css"), "utf8");
    const token = (name: string): [number, number, number] => {
      const m = css.match(new RegExp(`--${name}:\\s*oklch\\(\\s*([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)`));
      if (!m) throw new Error(`token --${name} not found in globals.css`);
      return [Number(m[1]), Number(m[2]), Number(m[3])];
    };
    // Ottosson oklab → linear sRGB (Björn Ottosson constants), then WCAG 2.x luminance.
    const srgb = ([L, C, H]: [number, number, number]): [number, number, number] => {
      const rad = (H * Math.PI) / 180;
      const a = C * Math.cos(rad);
      const b = C * Math.sin(rad);
      const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
      const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
      const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
      const gam = (x: number): number => {
        const c = Math.max(0, Math.min(1, x));
        return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
      };
      return [
        gam(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        gam(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        gam(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
      ];
    };
    const luminance = ([r, g, b]: [number, number, number]): number => {
      const lin = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const ratio = (fg: [number, number, number], bg: [number, number, number]): number => {
      const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const dark = ratio(srgb(token("terminal-foreground")), srgb(token("terminal-background")));
    const light = ratio(srgb(token("foreground")), srgb(token("background")));
    expect(light, `light paper ink ${light.toFixed(2)}:1 below AA`).toBeGreaterThanOrEqual(4.5);
    expect(dark, `dark terminal ink ${dark.toFixed(2)}:1 below AA`).toBeGreaterThanOrEqual(4.5);
    // The oklab inverse must CUBE the LMS′ values. A cube-root form is a
    // floating-point identity (r1: cbrt(x)**3 ≡ x) that feeds uncubed values
    // into the matrix and inflates failing pairs to fake passes — a true
    // 3.50:1 pair computed as 11.00:1. Pin the true value so the collapse can
    // never return, and confirm the pair sits below AA as it must.
    const midGrayOnBlack = ratio(srgb([0.5, 0, 0]), srgb([0, 0, 0]));
    expect(
      Math.abs(midGrayOnBlack - 3.5),
      `oklch(0.5 0 0) on oklch(0 0 0) measured ${midGrayOnBlack.toFixed(2)}:1 — Ottosson inverse is not cubing the LMS′ values (true 3.50:1)`,
    ).toBeLessThan(0.05);
    expect(midGrayOnBlack, "deliberately non-conforming pair certified as passing").toBeLessThan(4.5);
  });
});
