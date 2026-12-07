# LPVerdict brand notes

The §1b logo set as authored by Task 59: **two candidate marks**, the wordmark,
and the horizontal lockup — all hand-auditable SVG on a 24-unit grid,
chrome-neutral monochrome ink (`currentColor`), no gradients, no third-party
marks.

**Approved (Task 60):** RECTOR chose the **range-bracket** mark on
2026-12-06 and approved the set as committed. The chosen mark ships as
`lpverdict-mark.svg`; the gavel-scale candidate was retired (not shipped).
Favicon/og-image (Tasks 61+) derive from `lpverdict-mark.svg` only.

**16px legibility evidence:** `docs/design/brand-previews-16px.png` — every
asset rendered from the committed files at 16px on both token grounds (pure
black / light paper) and at grid scale. Both monogram candidates are
recognizable at 16px; the wordmark and lockup are not favicon-scale assets and
render honestly at that size as text (the §1b floor applies to the monogram).

## Grid and construction

- **Design grid:** every asset draws on the 24-unit grid; all path coordinates
  are integers (`tests/ui/brand-svg.test.ts` enforces the integer grid and the
  24-unit band: viewBox height 24, marks square 24×24, lockup 136×24,
  wordmark 100×24).
- **Wordmark** (`lpverdict-wordmark.svg`): "LPVerdict" hand-drawn as outline
  geometry — no `<text>`, no webfont dependency. Blocky/condensed geometric
  per §1b: 3-unit stroke everywhere, cap height 24 (baseline y=24), x-height
  15, ascenders (d, t) to 24, dot of the i on the cap band, squared terminals,
  1-unit tracking between glyphs. Glyph advances (units): L 10, P 12, V 14,
  e 12, r 9, d 12, i 3, c 12, t 8. The V is a three-step stepped diagonal
  (blocks shift 2 units per 8-row band); the P counter is cut with
  `fill-rule="evenodd"`; the e carries the classic open bottom-right aperture;
  all other glyphs are rect unions.
- **Range bracket** (ships as `lpverdict-mark.svg`; candidate A): two
  vertical bounds (x 2–5 and 19–22, y 2–22) each with inward 2-unit ticks at
  top and bottom, framing a filled in-range core (x 9–15, y 9–15). The
  position-specific glyph: price bounds + the live in-range position.
- **Gavel scale** (candidate B — **retired at the Task 60 approval**, not
  shipped): a scale of justice reduced to straight-line strokes — beam
  (x 2–22, y 3–5), center post (x 11–13), foot (x 6–18, y 19–21), two drops,
  two straight-edged hanging pans. The verdict glyph.
- **Lockup** (`lpverdict-lockup.svg`): range-bracket mark + wordmark on one
  24-unit band, 12 units (half a mark height) of clear space between. It
  previews candidate A because the mark must stand alone as the
  monogram/favicon and the range bracket is the product-specific glyph;
  Task 60's decision may swap the glyph without touching the wordmark.

## Token values and contrast

The assets carry no baked ink — every path inherits `currentColor` so the
token file supplies it in whatever surface renders the asset inline:

| Context | Ink | Ground | Ratio |
| --- | --- | --- | --- |
| Dark terminal (default) | `--terminal-foreground` oklch(0.985 0 0) | `--terminal-background` oklch(0 0 0) | 20.11:1 |
| Light paper | `--foreground` oklch(0.145 0 0) | `--background` oklch(0.985 0 0) | 18.96:1 |

Both pairs clear WCAG AA (≥ 4.5:1) with a wide margin; the ratios are
computed from the token spine inside `tests/ui/brand-svg.test.ts`, so the
assets pass AA in both modes wherever the app renders them. (Ratios computed
via Ottosson oklab → sRGB → WCAG 2.x luminance; light pair cross-checked at
18.96:1.)

## Usage rules

1. **Chrome-neutral only.** The marks are ink, never series: the electric
   blue/emerald chart hues (`--chart-1` oklch(0.70 0.17 245), `--chart-2`
   oklch(0.75 0.15 165)) and all status tints stay out of the logo set — hue
   appears in data, not in brand geometry. The test enforces achromatic ink in
   the marks.
2. **`currentColor` inline.** Render the SVGs inline and let the token file
   supply ink (`color: var(--foreground)`, `--primary`, …). No fill literals
   beyond token-conformant `oklch()`/`currentColor` anywhere (test-enforced).
3. **No gradients, no shadows, no recoloring** of any ink layer; the wordmark
   is always one flat ink.
4. **16px floor.** The monogram (mark alone) is the favicon glyph; scale the
   file as-is, never redraw the geometry below the grid.
5. **No third-party marks mixed in** — CoinGecko/Orca attribution keeps its
   official assets separate (§7).
6. **Clear space:** at least half a mark height (12 units) around the lockup
   elements; never set type inside that band.
