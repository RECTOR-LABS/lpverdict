import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * The e2e suite runs the built app in fixture mode (`LPVERDICT_FIXTURE_DIR`
 * makes every provider offline) against a dedicated, migrated, per-run
 * file-backed store: pipeline runs persist snapshots, and the one-per-run
 * inspection budget must start unspent, so the database is removed and
 * re-migrated before every server start (Task 57 — the receipt-path
 * walkthrough POSTs verdicts and fires an inspection).
 */
const E2E_DB_FILE = path.resolve(import.meta.dirname, "local/e2e.db");

export default defineConfig({
  testDir: "tests/e2e",
  use: {
    baseURL: "http://localhost:3000",
  },
  webServer: {
    command: `rm -f ${E2E_DB_FILE} ${E2E_DB_FILE}-wal ${E2E_DB_FILE}-shm && npx tsx scripts/storage/migrate.ts && pnpm build && pnpm start`,
    port: 3000,
    reuseExistingServer: true,
    timeout: 180_000,
    env: {
      LPVERDICT_FIXTURE_DIR: path.resolve(import.meta.dirname, "fixtures"),
      LOCAL_LIBSQL_FILE: E2E_DB_FILE,
      SCENARIO: "landing",
    },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
