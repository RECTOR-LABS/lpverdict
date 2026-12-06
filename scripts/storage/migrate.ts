/**
 * Bootstraps the storage schema on whatever `createStore` resolves (Task 28
 * runs this against Turso; local dev lands on the gitignored file-backed
 * database). Loads the symlinked `.env` via dotenv (Task 2 — tsx does not
 * read .env). Exits non-zero on failure and never prints connection details.
 */
import "dotenv/config";
import { MIGRATIONS, runMigrations } from "../../src/storage/migrate";
import { openClient } from "../../src/storage/store";

const client = openClient();
try {
  await runMigrations(client);
} finally {
  client.close();
}
console.log(`applied ${MIGRATIONS.length} migrations`);
