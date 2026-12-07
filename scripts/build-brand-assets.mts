import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { buildBrandAssets } from "./lib/brand-assets.ts";

/**
 * CLI (Task 61): rewrite the seven committed brand assets under public/
 * from the approved mark. Deterministic core in scripts/lib/brand-assets.ts.
 *
 * Usage: node scripts/build-brand-assets.mts
 */

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const assets = await buildBrandAssets();
for (const [rel, bytes] of Object.entries(assets)) {
  writeFileSync(join(ROOT, rel), bytes);
}
console.log(`wrote ${Object.keys(assets).length} brand assets from the approved mark`);
