/**
 * Embedded schema migrations (Plan decisions "Storage schema"): three
 * idempotent `CREATE TABLE IF NOT EXISTS` statements applied in order, safe
 * to re-run on every bootstrap. Payload columns hold canonical JSON text
 * (SPEC-BE §4) so stored rows replay byte-stably.
 */
import type { Client } from "@libsql/client";

export const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS snapshots (
    snapshot_id TEXT PRIMARY KEY,
    computed_at TEXT NOT NULL,
    chain_slot INTEGER NOT NULL,
    payload TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS receipts (
    snapshot_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    hash TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (snapshot_id, kind)
  )`,
  `CREATE TABLE IF NOT EXISTS gate_evidence (
    gate TEXT NOT NULL,
    run_at TEXT NOT NULL,
    verdict TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (gate, run_at)
  )`,
];

/** Applies every migration in order; each statement is individually idempotent. */
export async function runMigrations(client: Client): Promise<void> {
  for (const migration of MIGRATIONS) {
    await client.execute(migration);
  }
}
