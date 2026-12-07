import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND_ASSET_PATHS, buildBrandAssets } from "../../scripts/lib/brand-assets";

/**
 * Task 61 brand deliverables (SPEC-UIUX §1b deliverable set, derived from the
 * Task 60 approved mark `public/brand/lpverdict-mark.svg` only).
 *
 * Binary assets are checked by bytes: the ICO holds exactly a 16px and a 32px
 * entry, the PWA/app icons are exactly square at their mandated sizes, and the
 * og-image is exactly 1200×630. Every raster must be byte-identical to a fresh
 * render from the committed generator (`scripts/lib/brand-assets.ts` via
 * `scripts/build-brand-assets.mts`; resvg + png-to-ico, no browser screenshot) so the assets provably derive
 * from the approved mark and stay reproducible. The 16px floor is honored by
 * scaling the mark file as-is — the favicon must carry the mark's exact path
 * geometry, never a redraw.
 */

const ROOT = join(import.meta.dirname, "../..");

const OG_WIDTH = 1200;
const OG_HEIGHT = 630;

/** PNG signature followed by the IHDR chunk; width/height are BE uint32. */
function pngSize(bytes: Buffer, label: string): { width: number; height: number } {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(
    bytes.subarray(0, 8).equals(signature),
    `${label}: not a PNG (bad signature)`,
  ).toBe(true);
  expect(bytes.readUInt32BE(8), `${label}: first chunk is not IHDR`).toBe(13);
  expect(bytes.toString("ascii", 12, 16), `${label}: missing IHDR`).toBe("IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** ICO directory: one entry per image; entry data is a DIB (BITMAPINFOHEADER). */
function icoEntrySizes(bytes: Buffer, label: string): number[] {
  expect(bytes.readUInt16LE(0), `${label}: reserved field must be 0`).toBe(0);
  expect(bytes.readUInt16LE(2), `${label}: ICO type must be 1 (icon)`).toBe(1);
  const count = bytes.readUInt16LE(4);
  expect(count, `${label}: entry count`).toBeGreaterThan(0);
  const sizes: number[] = [];
  for (let i = 0; i < count; i++) {
    const entry = 6 + 16 * i;
    const width = bytes.readUInt8(entry) === 0 ? 256 : bytes.readUInt8(entry);
    const height = bytes.readUInt8(entry + 1) === 0 ? 256 : bytes.readUInt8(entry + 1);
    const bytesInRes = bytes.readUInt32LE(entry + 8);
    const offset = bytes.readUInt32LE(entry + 12);
    expect(bytesInRes, `${label}: ${width}px entry is empty`).toBeGreaterThan(0);
    expect(offset + bytesInRes, `${label}: ${width}px entry overruns the file`).toBeLessThanOrEqual(
      bytes.length,
    );
    // Entry data starts with BITMAPINFOHEADER (40 bytes, LE); its biWidth must
    // match the directory and biHeight counts the image plus its AND mask.
    const data = bytes.subarray(offset, offset + bytesInRes);
    expect(data.readUInt32LE(0), `${label}: ${width}px entry lacks BITMAPINFOHEADER`).toBe(40);
    expect(data.readInt32LE(4), `${label}: ${width}px DIB width mismatch`).toBe(width);
    expect(data.readInt32LE(8), `${label}: ${width}px DIB height mismatch`).toBe(height * 2);
    sizes.push(width);
    expect(width, `${label}: entry not square`).toBe(height);
  }
  return sizes.sort((a, b) => a - b);
}

describe("brand deliverables (Task 61, SPEC-UIUX §1b)", () => {
  it("every deliverable exists at its exact path", () => {
    for (const rel of BRAND_ASSET_PATHS) {
      expect({ rel, exists: existsSync(join(ROOT, rel)) }).toEqual({ rel, exists: true });
    }
  });

  it("favicon.ico holds exactly a 16px and a 32px entry", () => {
    const bytes = readFileSync(join(ROOT, "public/favicon.ico"));
    expect(icoEntrySizes(bytes, "favicon.ico")).toEqual([16, 32]);
  });

  it("PWA icons are exactly 192 and 512 square; apple-touch-icon is exactly 180", () => {
    expect(pngSize(readFileSync(join(ROOT, "public/pwa-192.png")), "pwa-192.png")).toEqual({
      width: 192,
      height: 192,
    });
    expect(pngSize(readFileSync(join(ROOT, "public/pwa-512.png")), "pwa-512.png")).toEqual({
      width: 512,
      height: 512,
    });
    expect(
      pngSize(readFileSync(join(ROOT, "public/apple-touch-icon.png")), "apple-touch-icon.png"),
    ).toEqual({ width: 180, height: 180 });
  });

  it("og-image is exactly 1200×630", () => {
    expect(pngSize(readFileSync(join(ROOT, "public/brand/og-image.png")), "og-image.png")).toEqual(
      { width: OG_WIDTH, height: OG_HEIGHT },
    );
  });

  it("favicon.svg scales the approved mark as-is (16px floor, no redraw)", () => {
    const mark = readFileSync(join(ROOT, "public/brand/lpverdict-mark.svg"), "utf8");
    const markPaths = [...mark.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
    expect(markPaths.length).toBeGreaterThan(0);
    const favicon = readFileSync(join(ROOT, "public/brand/favicon.svg"), "utf8");
    for (const d of markPaths) {
      expect(favicon).toContain(d);
    }
    // The favicon renders in browser chrome, not the app: it must stay
    // legible on both tab-bar schemes via the token ground pair.
    expect(favicon).toContain("prefers-color-scheme");
  });

  it("readme-badge.svg derives the approved lockup geometry", () => {
    const lockup = readFileSync(join(ROOT, "public/brand/lpverdict-lockup.svg"), "utf8");
    const lockupPaths = [...lockup.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
    expect(lockupPaths.length).toBeGreaterThan(0);
    const badge = readFileSync(join(ROOT, "public/brand/readme-badge.svg"), "utf8");
    for (const d of lockupPaths) {
      expect(badge).toContain(d);
    }
  });

  it("every raster is byte-deterministic from the committed generator", async () => {
    const assets = await buildBrandAssets();
    expect([...Object.keys(assets)].sort()).toEqual([...BRAND_ASSET_PATHS].sort());
    for (const rel of BRAND_ASSET_PATHS) {
      const committed = readFileSync(join(ROOT, rel));
      const fresh = assets[rel];
      expect(fresh, `${rel}: generator did not produce it`).toBeDefined();
      expect(
        createHash("sha256").update(committed).digest("hex"),
        `${rel}: committed bytes differ from a fresh render`,
      ).toBe(createHash("sha256").update(fresh).digest("hex"));
    }
  });

  it("layout.tsx metadata wires the icon set and the og-image", () => {
    const layout = readFileSync(join(ROOT, "src/app/layout.tsx"), "utf8");
    for (const reference of [
      "/brand/favicon.svg",
      "/favicon.ico",
      "/apple-touch-icon.png",
      "/pwa-192.png",
      "/pwa-512.png",
      "/brand/og-image.png",
      "https://lpverdict.rectorspace.com",
    ]) {
      expect(layout).toContain(reference);
    }
    expect(layout).toContain(`${OG_WIDTH}`);
    expect(layout).toContain(`${OG_HEIGHT}`);
  });
});
