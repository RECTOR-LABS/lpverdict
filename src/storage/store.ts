/**
 * Snapshot/receipt/gate-evidence persistence over libSQL (Plan decisions
 * "Storage schema"). This layer is byte-stable persistence: payloads are
 * canonical JSON text stored and returned verbatim (never parsed or
 * re-serialized), and an identical re-put upserts to the same row so
 * pipeline retries converge instead of failing on the primary key.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createClient, type Client, type Row } from "@libsql/client";

export type ReceiptKind = "verdict" | "inspect" | "request-exit";

export interface StoredSnapshot {
  snapshotId: string;
  computedAt: string;
  chainSlot: number;
  payload: string;
}

export interface StoredReceipt {
  snapshotId: string;
  kind: ReceiptKind;
  hash: string;
  payload: string;
  createdAt: string;
}

export interface StoredGateEvidence {
  gate: string;
  runAt: string;
  verdict: string;
  payload: string;
}

export interface SnapshotStore {
  putSnapshot(s: StoredSnapshot): Promise<void>;
  getSnapshot(id: string): Promise<StoredSnapshot | null>;
  putReceipt(id: string, kind: ReceiptKind, hash: string, payload: string): Promise<void>;
  hasReceipt(id: string, kind: ReceiptKind): Promise<boolean>;
  getReceipt(id: string, kind: ReceiptKind): Promise<StoredReceipt | null>;
  putGateEvidence(e: StoredGateEvidence): Promise<void>;
  /** The demo-candidate route's cross-instance payload cache (one row per scenario; `"live"` in live mode). */
  getCandidateCache(scenarioKey: string): Promise<{ payload: string; updatedUtc: string } | null>;
  putCandidateCache(scenarioKey: string, payload: string, updatedUtc: string): Promise<void>;
}

const RECEIPT_KINDS: readonly ReceiptKind[] = ["verdict", "inspect", "request-exit"];

/** Task 2 env rule: an empty-string value counts as unset everywhere. */
function envValue(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
}

/**
 * Database target resolution: an explicit `url` wins, else
 * `TURSO_DATABASE_URL` (+ `TURSO_AUTH_TOKEN`, empty string = unset), else
 * `LOCAL_LIBSQL_FILE`, else the gitignored local dev database.
 */
export function resolveDatabaseUrl(url?: string): { url: string; authToken?: string } {
  if (url !== undefined && url !== "") {
    return { url, authToken: envValue("TURSO_AUTH_TOKEN") };
  }
  const tursoUrl = envValue("TURSO_DATABASE_URL");
  if (tursoUrl !== undefined) {
    return { url: tursoUrl, authToken: envValue("TURSO_AUTH_TOKEN") };
  }
  const localFile = envValue("LOCAL_LIBSQL_FILE");
  if (localFile !== undefined) {
    // Bare paths need the file: scheme; explicit URL forms pass through.
    const isUrl = localFile.startsWith("file:") || localFile.includes("://") || localFile === ":memory:";
    return { url: isUrl ? localFile : `file:${localFile}`, authToken: undefined };
  }
  return { url: "file:./local/dev.db", authToken: undefined };
}

/**
 * SQLite opens files but never creates directories, and `local/` is
 * gitignored — create the parent directory of a local file database so the
 * default resolution works on a fresh checkout.
 */
function ensureLocalParentDir(url: string): void {
  if (!url.startsWith("file:")) {
    return;
  }
  const path = url.slice("file:".length);
  if (path === "" || path === ":memory:" || path.includes("://")) {
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
}

/**
 * Opens the libSQL client for the resolved database target. Shared by
 * `createStore` and `scripts/storage/migrate.ts` so there is exactly one
 * resolution path.
 */
export function openClient(url?: string): Client {
  const resolved = resolveDatabaseUrl(url);
  ensureLocalParentDir(resolved.url);
  return createClient({ url: resolved.url, authToken: resolved.authToken });
}

/** Reads a text column without coercion — payloads must survive verbatim. */
function textColumn(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== "string") {
    throw new Error(`unexpected value in column ${column}: expected text`);
  }
  return value;
}

function intColumn(row: Row, column: string): number {
  const value = row[column];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`unexpected value in column ${column}: expected integer`);
  }
  return value;
}

/** Stored kinds must be known receipt kinds; refuse anything else. */
function asReceiptKind(value: string): ReceiptKind {
  if (!RECEIPT_KINDS.includes(value as ReceiptKind)) {
    throw new Error(`unknown receipt kind stored: ${value}`);
  }
  return value as ReceiptKind;
}

class LibSqlSnapshotStore implements SnapshotStore {
  constructor(private readonly client: Client) {}

  async putSnapshot(s: StoredSnapshot): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO snapshots (snapshot_id, computed_at, chain_slot, payload)
            VALUES (?, ?, ?, ?)
            ON CONFLICT (snapshot_id) DO UPDATE SET
              computed_at = excluded.computed_at,
              chain_slot = excluded.chain_slot,
              payload = excluded.payload`,
      args: [s.snapshotId, s.computedAt, s.chainSlot, s.payload],
    });
  }

  async getSnapshot(id: string): Promise<StoredSnapshot | null> {
    const rs = await this.client.execute({
      sql: "SELECT snapshot_id, computed_at, chain_slot, payload FROM snapshots WHERE snapshot_id = ?",
      args: [id],
    });
    if (rs.rows.length === 0) {
      return null;
    }
    const row = rs.rows[0];
    return {
      snapshotId: textColumn(row, "snapshot_id"),
      computedAt: textColumn(row, "computed_at"),
      chainSlot: intColumn(row, "chain_slot"),
      payload: textColumn(row, "payload"),
    };
  }

  async putReceipt(id: string, kind: ReceiptKind, hash: string, payload: string): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO receipts (snapshot_id, kind, hash, payload, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (snapshot_id, kind) DO UPDATE SET
              hash = excluded.hash,
              payload = excluded.payload,
              created_at = excluded.created_at`,
      args: [id, kind, hash, payload, new Date().toISOString()],
    });
  }

  async hasReceipt(id: string, kind: ReceiptKind): Promise<boolean> {
    const rs = await this.client.execute({
      sql: "SELECT 1 FROM receipts WHERE snapshot_id = ? AND kind = ? LIMIT 1",
      args: [id, kind],
    });
    return rs.rows.length > 0;
  }

  async getReceipt(id: string, kind: ReceiptKind): Promise<StoredReceipt | null> {
    const rs = await this.client.execute({
      sql: "SELECT snapshot_id, kind, hash, payload, created_at FROM receipts WHERE snapshot_id = ? AND kind = ?",
      args: [id, kind],
    });
    if (rs.rows.length === 0) {
      return null;
    }
    const row = rs.rows[0];
    return {
      snapshotId: textColumn(row, "snapshot_id"),
      kind: asReceiptKind(textColumn(row, "kind")),
      hash: textColumn(row, "hash"),
      payload: textColumn(row, "payload"),
      createdAt: textColumn(row, "created_at"),
    };
  }

  async putGateEvidence(e: StoredGateEvidence): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO gate_evidence (gate, run_at, verdict, payload)
            VALUES (?, ?, ?, ?)
            ON CONFLICT (gate, run_at) DO UPDATE SET
              verdict = excluded.verdict,
              payload = excluded.payload`,
      args: [e.gate, e.runAt, e.verdict, e.payload],
    });
  }

  async getCandidateCache(scenarioKey: string): Promise<{ payload: string; updatedUtc: string } | null> {
    const rs = await this.client.execute({
      sql: "SELECT payload, updated_utc FROM candidate_cache WHERE scenario_key = ?",
      args: [scenarioKey],
    });
    if (rs.rows.length === 0) {
      return null;
    }
    const row = rs.rows[0];
    return { payload: textColumn(row, "payload"), updatedUtc: textColumn(row, "updated_utc") };
  }

  async putCandidateCache(scenarioKey: string, payload: string, updatedUtc: string): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO candidate_cache (scenario_key, payload, updated_utc)
            VALUES (?, ?, ?)
            ON CONFLICT (scenario_key) DO UPDATE SET
              payload = excluded.payload,
              updated_utc = excluded.updated_utc`,
      args: [scenarioKey, payload, updatedUtc],
    });
  }
}

/** Builds a store over an existing client (test and composition seam). */
export function createStoreForClient(client: Client): SnapshotStore {
  return new LibSqlSnapshotStore(client);
}

/**
 * Opens the store for the resolved database target: `url` wins, else
 * `TURSO_DATABASE_URL` (+ `TURSO_AUTH_TOKEN`, empty string = unset), else
 * `LOCAL_LIBSQL_FILE` or `file:./local/dev.db`. Schema is applied separately
 * via `runMigrations` (bootstrap script), not on every store construction.
 */
export function createStore(url?: string): SnapshotStore {
  return createStoreForClient(openClient(url));
}
