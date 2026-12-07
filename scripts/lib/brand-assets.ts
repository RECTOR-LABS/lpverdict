import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import pngToIco from "png-to-ico";

/**
 * Brand asset generator core (Task 61, SPEC-UIUX §1b): derives the favicon
 * set, og-image and README badge from the Task 60 approved mark
 * (`public/brand/lpverdict-mark.svg`) and lockup — never redrawing geometry
 * (brand-notes rule 4: scale the file as-is below the 16px floor).
 *
 * Rendering is byte-deterministic: resvg rasterizes committed SVG with the
 * committed OFL fonts (system fonts off), png-to-ico wraps the exact 16/32px
 * PNG pair into the ICO. `tests/ui/brand.test.ts` runs this module and
 * compares hashes, so any drift between source and committed assets fails.
 * The node-runnable CLI lives in `scripts/build-brand-assets.mts`.
 *
 * Color discipline: only the OKLCH token spine — achromatic values are the
 * token literals converted to sRGB (oklch(0 0 0) = #000000,
 * oklch(0.985 0 0) = #fafafa, oklch(0.145 0 0) = #0a0a0a, oklch(0.708 0 0) =
 * #a1a1a1); the one chromatic accent is the delta-badge success pair
 * (--tint-success / --terminal-tint-success-label), computed from its token
 * coordinates through Ottosson oklab. Hue is a data accent (the delta badge);
 * the mark ink stays chrome-neutral.
 */

const ROOT = join(fileURLToPath(import.meta.url), "..", "..", "..");
const BRAND = join(ROOT, "public/brand");
const FONTS = join(ROOT, "scripts/assets/fonts");
const MARK_PATH = join(BRAND, "lpverdict-mark.svg");
const LOCKUP_PATH = join(BRAND, "lpverdict-lockup.svg");

const MARK_FILE = readFileSync(MARK_PATH, "utf8");
const MARK_PATH_DATA = / d="([^"]+)"/.exec(MARK_FILE)?.[1];
if (!MARK_PATH_DATA) throw new Error(`no path data in ${MARK_PATH}`);

/** Every committed deliverable, keyed by repo-relative path. */
export const BRAND_ASSET_PATHS = [
  "public/brand/favicon.svg",
  "public/favicon.ico",
  "public/apple-touch-icon.png",
  "public/pwa-192.png",
  "public/pwa-512.png",
  "public/brand/og-image.png",
  "public/brand/readme-badge.svg",
] as const;

// Token spine, sRGB forms (see module comment for the oklch provenance).
const INK = "#fafafa"; // --terminal-foreground
const GROUND = "#000000"; // --terminal-background
const LIGHT_GROUND = "#fafafa"; // --background (light pair)
const LIGHT_INK = "#0a0a0a"; // --foreground (light pair)
const MUTED = "#a1a1a1"; // --terminal-muted-foreground
const HAIRLINE = "rgba(255,255,255,0.10)"; // --terminal-border

// Delta-badge success pair (the og-image's single data accent).
const SUCCESS_LABEL = oklchToHex(0.8, 0.15, 165); // --terminal-tint-success-label
const SUCCESS_BG = oklchOverBlackToHex(0.75, 0.15, 165, 0.15); // --tint-success

// Committed OFL fonts: pinned bytes keep renders identical on any machine.
const FONT_FILES = [join(FONTS, "Inter-Regular.ttf"), join(FONTS, "GeistMono-Regular.ttf")];

// Illustrative receipt fields for the verdict-hero motif (SPEC-UIUX §1a:
// headline tabular-nums number + provenance trace). Internally consistent:
// 214.08 + 18.42 + 3.10 - 2.96 = 232.64; the +3.62 delta is vs HODL (229.02).
const OG_HORIZON_DAYS = 7;
const OG_ACTION = "REBALANCE";
const OG_NET = "232.64 B";
const OG_DELTA = "+3.62";
const OG_PROVENANCE_ROWS = [
  { label: "Position value now", source: "position close quote; fees owed protocol-confirmed", value: "214.08 B" },
  { label: "Fees over horizon", source: "pool fee tier × observed volume (q64)", value: "+18.42 B" },
  { label: "Modeled rewards", source: "pool emissions valued at usdAsOf", value: "+3.10 B" },
  { label: "Execution costs", source: "TIR 2 × cost level 1", value: "-2.96 B" },
  { label: "HODL baseline", source: "the same deposit held in token B", value: "229.02 B" },
  { label: "Passive-LP baseline", source: "before fees, rewards and costs", value: "231.60 B" },
] as const;

/**
 * Ottosson oklab → linear sRGB. Pure float math on pinned token coordinates,
 * so every machine derives the same accent bytes.
 */
function oklchToLinearSrgb(
  L: number,
  C: number,
  hueDeg: number,
): [number, number, number] {
  const h = (hueDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
}

function encodeSrgb(linear: number): number {
  const c = Math.min(Math.max(linear, 0), 1);
  const encoded = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb.map((c) => encodeSrgb(c).toString(16).padStart(2, "0")).join("")}`;
}

function oklchToHex(L: number, C: number, hueDeg: number): string {
  return toHex(oklchToLinearSrgb(L, C, hueDeg));
}

/** A tinted token (`oklch(… / α)`) composited over the pure-black ground. */
function oklchOverBlackToHex(L: number, C: number, hueDeg: number, alpha: number): string {
  return toHex(oklchToLinearSrgb(L, C, hueDeg).map((c) => c * alpha) as [number, number, number]);
}

/** rasterizer: committed fonts only, system fonts off — deterministic. */
function renderPng(svg: string): Buffer {
  return new Resvg(svg, {
    font: {
      loadSystemFonts: false,
      fontFiles: FONT_FILES,
      defaultFontFamily: "Inter",
    },
  }).render().asPng();
}

/** The approved mark's exact path data, scaled as-is onto a pixel canvas. */
function markGroup(px: number, unit: number, pathAttrs: string): string {
  const offset = (px - 24 * unit) / 2;
  return `<g transform="translate(${offset},${offset}) scale(${unit})"><path ${pathAttrs} d="${MARK_PATH_DATA}"/></g>`;
}

/**
 * Pixel-per-unit scales for the mark inside the icon canvases, chosen so the
 * mark's inked extremes clear the masks that crop these icons: maskable PWA
 * icons must survive the 80%-diameter safe circle (radius 0.4 × size), and
 * iOS applies its own rounded-corner mask to apple-touch icons. The mark's
 * inked extreme is its bar-end corner at √200 ≈ 14.142 mark units from the
 * mark center, so the ink radius on canvas is 14.142 × unit pixels; at 5
 * px/unit that is 70.7px (≤ 72px safe radius at 180/192) and at 13 px/unit
 * 183.8px (≤ 204.8px at 512). `tests/ui/brand.test.ts` derives these radii
 * from the mark geometry and asserts containment.
 */
export const MARK_UNIT_SCALES: Record<number, number> = { 180: 5, 192: 5, 512: 13 };

/**
 * Icon raster: full-bleed terminal ground, mark scaled as-is at the given
 * pixel-per-unit scale. Maskable PWA sizes and apple-touch use the inset
 * scales above (maskable safe circle, iOS corner rounding); favicon-scale
 * tiles render the mark full-canvas and round with the minimal-radius
 * register (3 units of 24 ≈ 2px at 16px).
 */
function iconSvg(px: number, unit: number, rxUnits: number): string {
  const rx = (rxUnits * px) / 24;
  const rect = rx > 0 ? `<rect width="${px}" height="${px}" rx="${rx}" fill="${GROUND}"/>` : `<rect width="${px}" height="${px}" fill="${GROUND}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${px} ${px}">${rect}${markGroup(px, unit, `fill="${INK}"`)}</svg>`;
}

/** Adaptive SVG favicon: dark terminal pair by default, light pair on light tab bars. */
function faviconSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" role="img" aria-label="LPVerdict">
  <title>LPVerdict: range bracket on the terminal ground</title>
  <style>
    .ground { fill: ${GROUND}; }
    .ink { fill: ${INK}; }
    @media (prefers-color-scheme: light) {
      .ground { fill: ${LIGHT_GROUND}; }
      .ink { fill: ${LIGHT_INK}; }
    }
  </style>
  <rect class="ground" width="24" height="24" rx="3"/>
  ${markGroup(24, 1, 'class="ink"')}
</svg>
`;
}

/** The lockup's inner geometry, cloned verbatim with the token ink baked in. */
function lockupGroup(ink: string, transform: string): string {
  const src = readFileSync(LOCKUP_PATH, "utf8");
  const start = src.indexOf('<g fill="currentColor">');
  const end = src.lastIndexOf("</g>");
  if (start < 0 || end <= start) throw new Error(`unexpected lockup structure in ${LOCKUP_PATH}`);
  const inner = src
    .slice(start + '<g fill="currentColor">'.length, end)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replaceAll('fill="currentColor"', `fill="${ink}"`)
    .trim();
  return `<g transform="${transform}" fill="${ink}">${inner}</g>`;
}

/** README badge: the compact lockup on a black tile, legible on both GitHub themes. */
function readmeBadgeSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 152 40" width="152" height="40" role="img" aria-label="LPVerdict">
  <title>LPVerdict</title>
  <rect x="0.5" y="0.5" width="151" height="39" rx="5" fill="${GROUND}" stroke="rgba(255,255,255,0.18)"/>
  ${lockupGroup(INK, "translate(8,8)")}
</svg>
`;
}

/** og-image 1200×630: the verdict-hero motif over pure black (SPEC-UIUX §1b). */
function ogImageSvg(): string {
  const rows = OG_PROVENANCE_ROWS.map((row, i) => {
    const y = 456 + 30 * i;
    return `  <text x="64" y="${y}" font-family="Inter" font-size="23" fill="${INK}">${row.label}</text>
  <text x="300" y="${y}" font-family="Inter" font-size="19" fill="${MUTED}">${row.source}</text>
  <text x="1136" y="${y}" text-anchor="end" font-family="Geist Mono" font-size="22" fill="${INK}">${row.value}</text>`;
  }).join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${GROUND}"/>
  ${lockupGroup(INK, "translate(64,64) scale(1.5)")}
  <text x="1136" y="90" text-anchor="end" font-family="Geist Mono" font-size="22" fill="${MUTED}">lpverdict.rectorspace.com</text>
  <text x="64" y="196" font-family="Inter" font-size="28" fill="${MUTED}">${OG_ACTION} projected net value, ${OG_HORIZON_DAYS}-day horizon</text>
  <text x="64" y="352" font-family="Geist Mono" font-size="132" fill="${INK}">${OG_NET}</text>
  <rect x="730" y="274" width="176" height="60" rx="8" fill="${SUCCESS_BG}"/>
  <text x="818" y="315" text-anchor="middle" font-family="Geist Mono" font-size="32" fill="${SUCCESS_LABEL}">${OG_DELTA}</text>
  <line x1="64" y1="382" x2="1136" y2="382" stroke="${HAIRLINE}" stroke-width="1"/>
  <text x="64" y="420" font-family="Geist Mono" font-size="24" fill="${INK}">Arithmetic provenance</text>
${rows}
</svg>
`;
}

/** Render every deliverable into memory (byte-deterministic). */
export async function buildBrandAssets(): Promise<Record<string, Buffer>> {
  const favicon = Buffer.from(faviconSvg(), "utf8");
  const badge = Buffer.from(readmeBadgeSvg(), "utf8");

  // favicon.ico = the exact 16/32px pair from the same tile composition.
  const tmp = mkdtempSync(join(tmpdir(), "lpverdict-brand-ico-"));
  try {
    const entry16 = join(tmp, "icon-16.png");
    const entry32 = join(tmp, "icon-32.png");
    writeFileSync(entry16, renderPng(iconSvg(16, 16 / 24, 3)));
    writeFileSync(entry32, renderPng(iconSvg(32, 32 / 24, 3)));
    const ico = await pngToIco([entry16, entry32]);
    return {
      "public/brand/favicon.svg": favicon,
      "public/favicon.ico": ico,
      "public/apple-touch-icon.png": renderPng(iconSvg(180, MARK_UNIT_SCALES[180], 0)),
      "public/pwa-192.png": renderPng(iconSvg(192, MARK_UNIT_SCALES[192], 0)),
      "public/pwa-512.png": renderPng(iconSvg(512, MARK_UNIT_SCALES[512], 0)),
      "public/brand/og-image.png": renderPng(ogImageSvg()),
      "public/brand/readme-badge.svg": badge,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
