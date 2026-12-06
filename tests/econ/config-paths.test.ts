import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { configFilePath } from "../../src/econ/config-paths";

const REPO_ROOT = path.resolve(__dirname, "../..");
const SRC_ROOT = path.join(REPO_ROOT, "src");

/** Every config file the econ/arms readers resolve through the helper. */
const CONFIG_NAMES = ["policy.json", "day1-caps.json", "wallet-mode.json", "lvr-mode.json"];

describe("configFilePath", () => {
  it.each(CONFIG_NAMES)("resolves %s to an existing file relative to cwd", (name) => {
    const file = configFilePath(name);
    expect(path.relative(REPO_ROOT, file)).toBe(path.join("config", name));
    expect(existsSync(file)).toBe(true);
  });
});

describe("no import.meta at module scope under src/", () => {
  // Turbopack's chunk evaluation leaves `import.meta.dirname` undefined, so a
  // single module-scope use crashes `next build` page-data collection
  // (regression: policy/thresholds/arms resolved config via import.meta).
  // The readers must resolve config through the cwd-based helper instead.
  function* sourceFiles(root: string): Generator<string> {
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      yield path.join(entry.parentPath, entry.name);
    }
  }

  it("src/ sources never evaluate import.meta", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC_ROOT)) {
      if (/\.[cm]?[jt]sx?$/.test(file) === false) continue;
      if (/\.test\./.test(file)) continue;
      if (/import\.meta/.test(readFileSync(file, "utf8"))) offenders.push(path.relative(REPO_ROOT, file));
    }
    expect(offenders).toEqual([]);
  });

  it("the walk actually sees the source tree (non-vacuous guard)", () => {
    expect(statSync(SRC_ROOT).isDirectory()).toBe(true);
    expect([...sourceFiles(SRC_ROOT)].length).toBeGreaterThan(20);
  });
});
