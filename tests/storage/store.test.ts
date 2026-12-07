/**
 * Storage layer contract (Task 23): embedded idempotent migrations and the
 * libSQL snapshot/receipt/gate-evidence store, exercised against `:memory:`.
 * Payloads are canonical JSON text (SPEC-BE §4); round-trips must preserve
 * them byte-for-byte.
 */
import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS, runMigrations } from "../../src/storage/migrate";
import {
  createStoreForClient,
  resolveDatabaseUrl,
  type SnapshotStore,
  type StoredGateEvidence,
  type StoredSnapshot,
} from "../../src/storage/store";

describe("runMigrations", () => {
  it("creates the storage tables idempotently", async () => {
    const client = createClient({ url: ":memory:" });
    const tables = async (): Promise<string[]> =>
      (
        await client.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      ).rows.map((row) => String(row.name));

    expect(MIGRATIONS).toHaveLength(4);
    expect(await tables()).toEqual([]);
    await runMigrations(client);
    expect(await tables()).toEqual(["candidate_cache", "gate_evidence", "receipts", "snapshots"]);
    await expect(runMigrations(client)).resolves.toBeUndefined();
    expect(await tables()).toEqual(["candidate_cache", "gate_evidence", "receipts", "snapshots"]);
  });
});

describe("SnapshotStore", () => {
  let client: Client;
  let store: SnapshotStore;

  beforeEach(async () => {
    client = createClient({ url: ":memory:" });
    await runMigrations(client);
    store = createStoreForClient(client);
  });

  const snapshot: StoredSnapshot = {
    snapshotId: "snap-01",
    computedAt: "2026-12-05T10:20:30.000Z",
    chainSlot: 351_000_000,
    payload: '{"chainSlot":351000000,"computedAt":"2026-12-05T10:20:30.000Z","π≈":"🚀 ✓"}',
  };

  it("round-trips a snapshot preserving the payload byte-for-byte", async () => {
    await store.putSnapshot(snapshot);
    const got = await store.getSnapshot("snap-01");
    expect(got).toEqual(snapshot);
    expect(got?.payload === snapshot.payload).toBe(true);
    expect(Buffer.from(got?.payload ?? "", "utf8").equals(Buffer.from(snapshot.payload, "utf8"))).toBe(true);
  });

  it("accepts an identical snapshot re-put (pipeline retry semantics)", async () => {
    await store.putSnapshot(snapshot);
    await expect(store.putSnapshot(snapshot)).resolves.toBeUndefined();
    await expect(store.getSnapshot("snap-01")).resolves.toEqual(snapshot);
  });

  it("round-trips and upserts the candidate cache per scenario key", async () => {
    await expect(store.getCandidateCache("live")).resolves.toBeNull();
    await store.putCandidateCache("live", '{"ok":true}', "2026-12-07T00:00:00.000Z");
    await expect(store.getCandidateCache("live")).resolves.toEqual({
      payload: '{"ok":true}',
      updatedUtc: "2026-12-07T00:00:00.000Z",
    });
    // Upsert overwrites the same key in place; other keys are untouched.
    await store.putCandidateCache("live", '{"ok":true,"v":2}', "2026-12-07T00:05:00.000Z");
    await expect(store.getCandidateCache("live")).resolves.toEqual({
      payload: '{"ok":true,"v":2}',
      updatedUtc: "2026-12-07T00:05:00.000Z",
    });
    await expect(store.getCandidateCache("demo")).resolves.toBeNull();
  });

  it("returns null for a missing snapshot id", async () => {
    await expect(store.getSnapshot("snap-missing")).resolves.toBeNull();
  });

  it("round-trips a receipt preserving the payload byte-for-byte", async () => {
    const payload = '{"verdictHash":"hash-θ","emoji":"🎉"}';
    await store.putReceipt("snap-01", "verdict", "hash-verdict-1", payload);
    const got = await store.getReceipt("snap-01", "verdict");
    expect(got?.snapshotId).toBe("snap-01");
    expect(got?.kind).toBe("verdict");
    expect(got?.hash).toBe("hash-verdict-1");
    expect(got?.payload === payload).toBe(true);
    expect(Buffer.from(got?.payload ?? "", "utf8").equals(Buffer.from(payload, "utf8"))).toBe(true);
    expect(typeof got?.createdAt).toBe("string");
  });

  it("reports hasReceipt false before and true after putReceipt, scoped per kind and snapshot", async () => {
    expect(await store.hasReceipt("snap-01", "verdict")).toBe(false);
    await store.putReceipt("snap-01", "verdict", "hash-verdict-1", "{}");
    expect(await store.hasReceipt("snap-01", "verdict")).toBe(true);
    expect(await store.hasReceipt("snap-01", "inspect")).toBe(false);
    expect(await store.hasReceipt("snap-02", "verdict")).toBe(false);
  });

  it("returns null for a missing receipt id or kind", async () => {
    await store.putReceipt("snap-01", "verdict", "hash-verdict-1", "{}");
    await expect(store.getReceipt("snap-missing", "verdict")).resolves.toBeNull();
    await expect(store.getReceipt("snap-01", "inspect")).resolves.toBeNull();
  });

  it("persists gate evidence keyed by gate and run_at", async () => {
    const evidence: StoredGateEvidence = {
      gate: "turso-smoke",
      runAt: "2026-12-05T11:00:00.000Z",
      verdict: "pass",
      payload: '{"gate":"turso-smoke","verdict":"pass"}',
    };
    await store.putGateEvidence(evidence);
    const rs = await client.execute({
      sql: "SELECT verdict, payload FROM gate_evidence WHERE gate = ? AND run_at = ?",
      args: [evidence.gate, evidence.runAt],
    });
    expect(rs.rows).toHaveLength(1);
    expect(rs.rows[0].verdict).toBe("pass");
    expect(rs.rows[0].payload === evidence.payload).toBe(true);
  });
});

describe("resolveDatabaseUrl", () => {
  const KEYS = ["TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN", "LOCAL_LIBSQL_FILE"] as const;
  let saved: Array<[string, string | undefined]>;

  beforeEach(() => {
    saved = KEYS.map((key) => [key, process.env[key]]);
    for (const key of KEYS) delete process.env[key];
  });

  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("prefers an explicit url and attaches the auth token when present", () => {
    process.env.TURSO_AUTH_TOKEN = "token-from-env";
    expect(resolveDatabaseUrl("ws://explicit.example/db")).toEqual({
      url: "ws://explicit.example/db",
      authToken: "token-from-env",
    });
  });

  it("falls back to TURSO_DATABASE_URL and drops an empty-string token", () => {
    process.env.TURSO_DATABASE_URL = "libsql://prod.example/db";
    process.env.TURSO_AUTH_TOKEN = "";
    expect(resolveDatabaseUrl()).toEqual({ url: "libsql://prod.example/db", authToken: undefined });
  });

  it("uses LOCAL_LIBSQL_FILE with a file: prefix when no Turso url is set", () => {
    process.env.LOCAL_LIBSQL_FILE = "./data/dev.db";
    expect(resolveDatabaseUrl()).toEqual({ url: "file:./data/dev.db", authToken: undefined });
  });

  it("treats an empty-string TURSO_DATABASE_URL as unset", () => {
    process.env.TURSO_DATABASE_URL = "";
    process.env.LOCAL_LIBSQL_FILE = "file:data/other.db";
    expect(resolveDatabaseUrl()).toEqual({ url: "file:data/other.db", authToken: undefined });
  });

  it("defaults to the gitignored local dev database", () => {
    expect(resolveDatabaseUrl()).toEqual({ url: "file:./local/dev.db", authToken: undefined });
  });
});
