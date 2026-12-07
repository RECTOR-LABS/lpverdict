import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { getBase58Decoder, getBase64Encoder } from "@solana/kit";
import { POSITION_DISCRIMINATOR } from "@orca-so/whirlpools-client";

import { loadPolicy, type Policy } from "@/econ/policy";
import { PINNED_WHIRLPOOL_PROGRAM_ID } from "@/providers/program-id";

/** The Position discriminator as the memcmp filter's base58 string. */
const POSITION_MEMCMP_BYTES = getBase58Decoder().decode(POSITION_DISCRIMINATOR);

/**
 * Solana JSON-RPC adapter (SPEC-BE §7.1/§11): raw JSON-RPC 2.0 POSTs — the
 * Whirlpools SDK is used only for decode/quotes, never as a transport.
 *
 * Security posture (SPEC-BE §11):
 * - the constructor refuses any endpoint whose origin is not on the caller's
 *   allowlist, before a single RPC call is made;
 * - every economics read runs at `finalized` commitment;
 * - there is no broadcast call site here and none may be added — the
 *   no-broadcast gate (`scripts/check-no-broadcast.mts`) enforces it —
 *   simulation only (`sigVerify: false`, `replaceRecentBlockhash: true`).
 *
 * Snapshot consistency (SPEC-BE §5): {@link RpcClient.getMultipleAccountsSameSlot}
 * chunks addresses (100 per request) and requires every chunk of an attempt to
 * report the same `context.slot`; mismatches retry up to
 * `policy.snapshotMaxAttempts` within `policy.snapshotWindowSeconds` and then
 * throw {@link SnapshotUnstableError}. {@link RpcClient.assertSlotFresh}
 * enforces `finalized − context ≤ policy.slotLagMax` ({@link StaleRpcError}).
 *
 * Estimates never fabricate: a null/unusable `getFeeForMessage` or
 * `getLatestBlockhash` response yields `null`, never a zero-lamport or
 * invented blockhash value.
 *
 * Fixture mode (SPEC-BE §10.1, ADR-9): when `LPVERDICT_FIXTURE_DIR` is set
 * (non-empty), the client serves everything from `<dir>/rpc/*.json` and never
 * fetches. Every `*.json` there is a manifest fragment; fragments merge per
 * key, and a key (or a whole global section) defined twice is an authoring
 * error. Sections (every script advances one entry per read and holds its
 * last entry once exhausted):
 * - `slots`: script for `getSlotFinalized()`.
 * - `accounts`: address → script of frames `{ slot, data (base64), owner }` or
 *   `null` (account absent) — one frame per read; unknown addresses read as
 *   `null`. A chunk's slot is the smallest frame slot in it, `0` when all
 *   frames are absent, so authored slot drift exercises the consistency loop.
 * - `balances`: owner → script of u64 values; a missing owner is an authoring
 *   error (write `"0"` for an empty wallet).
 * - `tokenAccounts`: owner → mint → script of u64 amounts; missing → `[]`.
 *   Unlike the live `getTokenAccountsByOwner` (which returns token account
 *   objects), fixture mode returns exactly one amount per read — an owner/mint
 *   pair holding several accounts is not expressible here.
 * - `positionMints`: whirlpool → mint address list; missing → `[]`.
 * - `largestAccounts`: mint → script of `{ address, amount }` frames for
 *   `getTokenLargestAccounts()`; missing → `[]` (no holder found).
 * - `blockhashes`: script for `getLatestBlockhash()`; `null` entries → `null`.
 * - `feesForMessage`: script for `getFeeForMessage()`; `null` entries → `null`.
 * - `prioritizationFees`: static `[{ prioritizationFee, slot }]` array.
 * - `simulations`: script for `simulateTransaction()` frames.
 */

/** Account bytes plus owning program, as `getMultipleAccounts` reports them. */
export interface AccountData {
  data: Uint8Array;
  owner: string;
}

export interface MultipleAccountsSameSlot {
  slot: number;
  accounts: (AccountData | null)[];
}

export interface BlockhashEstimate {
  blockhash: string;
  lastValidBlockHeight: bigint;
}

export interface FeeEstimate {
  lamports: bigint;
  slotContext: number;
}

export interface PrioritizationFee {
  microLamportsPerCu: number;
}

export interface TokenAmount {
  amount: bigint;
}

/** One position's §2.2 selection facts, sliced off the Whirlpools position layout. */
export interface WhirlpoolPositionSummary {
  positionAccount: string;
  whirlpool: string;
  positionMint: string;
  liquidity: bigint;
  tickLowerIndex: number;
  tickUpperIndex: number;
}

export interface SimulationResult {
  logs: string[];
  unitsConsumed: number;
  err: unknown;
}

export class SnapshotUnstableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotUnstableError";
  }
}

export class StaleRpcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StaleRpcError";
  }
}

/** The RPC answered a request with a JSON-RPC error object (or a bad transport). */
export class RpcRequestError extends Error {
  readonly method: string;
  readonly code: number;

  constructor(method: string, code: number, message: string) {
    super(`rpc ${method} failed (${code}): ${message}`);
    this.name = "RpcRequestError";
    this.method = method;
    this.code = code;
  }
}

export interface RpcClientOptions {
  /** Test seam: the fetch function used for JSON-RPC POSTs. */
  fetchImpl?: typeof fetch;
  /** Defaults to {@link loadPolicy}. */
  policy?: Policy;
  /** Delay between snapshot-consistency retries; default 2s live, 0 in fixture mode. */
  retryDelayMs?: number;
  /** Fixture root; defaults to `LPVERDICT_FIXTURE_DIR` (empty string = unset). */
  fixtureDir?: string;
  /** Test seam: transport-retry backoff (http 408/429/5xx), one entry per retry. */
  transportRetryBackoffMs?: number[];
  /**
   * Optional transport-hygiene cap on in-flight HTTP sends (FIFO, first-come
   * first-served). Unset, zero, negative or non-integer → no gating at all.
   * Each retry attempt takes its own slot; backoff delays wait outside it.
   */
  maxConcurrency?: number;
  /**
   * Optional transport pacing: minimum milliseconds between RPC send starts
   * (same calls, same order — only slower). Unset, zero, negative or
   * non-integer → no pacing at all. Applied per attempt — a retried send is
   * a new send and re-paces — and before the concurrency slot is taken, so a
   * waiting pacer never holds concurrency capacity.
   */
  minSendIntervalMs?: number;
}

/**
 * FIFO semaphore over the JSON-RPC send path: `acquire` resolves in queue
 * order; the returned releaser must run exactly once (call sites use
 * `finally`). Transport retries release the slot before every backoff.
 */
class FifoSemaphore {
  private inFlight = 0;
  private readonly waiters: (() => void)[] = [];

  constructor(readonly limit: number) {}

  async acquire(): Promise<() => void> {
    if (this.waiters.length === 0 && this.inFlight < this.limit) {
      this.inFlight++;
      return () => this.release();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.waiters.push(resolve);
    await promise;
    return () => this.release();
  }

  /** Transfers the slot to the longest-waiting waiter (strict FIFO), freeing it only when the queue is empty. */
  private release(): void {
    this.waiters.shift()?.();
    if (this.waiters.length === 0) this.inFlight--;
  }
}

const CHUNK_SIZE = 100;
const DEFAULT_RETRY_DELAY_MS = 2000;
/** Bounded transport retry (http 408/429/5xx and network failures only): two
 * retries at 2s/8s, Retry-After honored when present. */
const TRANSPORT_MAX_RETRIES = 2;
const TRANSPORT_RETRY_BACKOFF_MS = [2_000, 8_000] as const;
/** SPL Token / Token-2022 account layout: mint[32] owner[32] amount u64 LE. */
const TOKEN_AMOUNT_OFFSET = 64;

/** Retry-After header → delay in ms (integer seconds or HTTP date); null if absent/unusable. */
function retryAfterMs(header: string | null): number | null {
  if (header === null || header === "") return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

/* ─────────────── outside-controlled value coercion ─────────────── */

/** One property off a parsed-JSON object, as `unknown`; `undefined` when absent. */
function prop(value: unknown, key: string): unknown {
  if (typeof value === "object" && value !== null && key in value) {
    return (value as Record<string, unknown>)[key];
  }
  return undefined;
}

/** u64 arrived as a JSON number or a decimal string; anything else is a defect. */
function asBigint(value: unknown, label: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  throw new Error(`${label}: expected an integer, got ${JSON.stringify(value)}`);
}

function asInt(value: unknown, label: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  throw new Error(`${label}: expected an integer, got ${JSON.stringify(value)}`);
}

function asString(value: unknown, label: string): string {
  if (typeof value === "string") return value;
  throw new Error(`${label}: expected a string, got ${JSON.stringify(value)}`);
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Comma-separated allowlist; empty entries count as unset and contribute nothing. */
function parseAllowlistEntries(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

function envValue(name: string): string {
  return process.env[name] ?? "";
}

function requiredEnv(name: string): string {
  const value = envValue(name);
  if (value === "") throw new Error(`${name} not set`);
  return value;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/** `context.slot` off a JSON-RPC result, validated. */
function contextSlotOf(result: unknown, label: string): number {
  return asInt(prop(prop(result, "context"), "slot"), `${label} context.slot`);
}

/** `value: [...]` off a JSON-RPC result; absent or not an array is a defect. */
function arrayValueOf(result: unknown, label: string): unknown[] {
  const value = prop(result, "value");
  if (!Array.isArray(value)) throw new Error(`${label}: expected an array value`);
  return value;
}

/** `{ data: [base64, encoding], owner }` as getMultipleAccounts reports accounts. */
interface RawAccountValue {
  dataBase64: string;
  owner: string;
}

function rawAccountValue(value: unknown, label: string): RawAccountValue {
  if (value === null || typeof value !== "object") {
    throw new Error(`${label}: expected an account object`);
  }
  const data = prop(value, "data");
  if (!Array.isArray(data) || typeof data[0] !== "string") {
    throw new Error(`${label}: account data is not a base64 pair`);
  }
  return { dataBase64: data[0], owner: asString(prop(value, "owner"), `${label}.owner`) };
}

function toAccountData(value: RawAccountValue | null): AccountData | null {
  if (value === null) return null;
  // Kit codecs return their readonly brand; the pinned contract is a plain Uint8Array.
  return { data: new Uint8Array(getBase64Encoder().encode(value.dataBase64)), owner: value.owner };
}

/* ───────────────────────── fixture manifests ───────────────────────── */

const GLOBAL_SECTIONS = [
  "slots",
  "blockhashes",
  "feesForMessage",
  "prioritizationFees",
  "simulations",
] as const;

const KEYED_SECTIONS = [
  "accounts",
  "balances",
  "tokenAccounts",
  "positionMints",
  "largestAccounts",
] as const;

const ALL_SECTIONS: readonly string[] = [...GLOBAL_SECTIONS, ...KEYED_SECTIONS];

/** Mutable cursor so a script can advance one entry per read, last repeats. */
interface ScriptCursor {
  n: number;
}

function scriptNext(section: string, script: unknown[], cursor: ScriptCursor): unknown {
  if (script.length === 0) throw new Error(`rpc fixture section "${section}" is empty`);
  const frame = script[Math.min(cursor.n, script.length - 1)];
  cursor.n += 1;
  return frame;
}

/** Merged view of every `*.json` manifest under `<fixtureDir>/rpc/`. */
class FixtureState {
  private readonly globals = new Map<string, unknown[]>();
  private readonly keyedRaw = new Map<string, Record<string, unknown>>();
  private readonly cursors = new Map<string, ScriptCursor>();

  private constructor(readonly dir: string) {}

  static load(fixtureDir: string): FixtureState {
    const dir = path.join(fixtureDir, "rpc");
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
    } catch {
      throw new Error(`rpc fixture directory unreadable: ${dir}`);
    }
    if (names.length === 0) throw new Error(`no rpc fixture manifests (*.json) under ${dir}`);

    const state = new FixtureState(dir);
    const owners = new Map<string, string>();
    for (const name of names) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        throw new Error(`rpc fixture manifest ${name} unparseable: ${message}`);
      }
      state.merge(name, parsed, owners);
    }
    return state;
  }

  /** Per-key merge across files; any ambiguity is an authoring error, never a silent override. */
  private merge(file: string, parsed: unknown, owners: Map<string, string>): void {
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`rpc fixture manifest ${file} is not a JSON object`);
    }
    for (const [section, value] of Object.entries(parsed)) {
      if (!ALL_SECTIONS.includes(section)) {
        throw new Error(`rpc fixture manifest ${file} has unknown section "${section}"`);
      }
      if ((GLOBAL_SECTIONS as readonly string[]).includes(section)) {
        const owner = owners.get(section);
        if (owner !== undefined) {
          throw new Error(`rpc fixture section "${section}" defined in both ${owner} and ${file}`);
        }
        if (!Array.isArray(value)) {
          throw new Error(`rpc fixture section "${section}" in ${file} must be an array`);
        }
        this.globals.set(section, value);
        owners.set(section, file);
        continue;
      }
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(`rpc fixture section "${section}" in ${file} must map keys to scripts`);
      }
      for (const [key, entry] of Object.entries(value)) {
        const id = `${section}.${key}`;
        const owner = owners.get(id);
        if (owner !== undefined) {
          throw new Error(`rpc fixture key "${id}" defined in both ${owner} and ${file}`);
        }
        let inner = this.keyedRaw.get(section);
        if (inner === undefined) {
          inner = {};
          this.keyedRaw.set(section, inner);
        }
        inner[key] = entry;
        owners.set(id, file);
      }
    }
  }

  private cursor(id: string): ScriptCursor {
    let cursor = this.cursors.get(id);
    if (cursor === undefined) {
      cursor = { n: 0 };
      this.cursors.set(id, cursor);
    }
    return cursor;
  }

  /** A keyed section's script at `path`; a missing key is an authoring error. */
  private keyedScript(section: string, ...path: string[]): unknown[] {
    let value: unknown = this.keyedRaw.get(section);
    for (const step of path) value = prop(value, step);
    if (!Array.isArray(value)) {
      throw new Error(`rpc fixture has no "${section}" script for ${path.join(".")} under ${this.dir}`);
    }
    return value;
  }

  private keyedOrEmpty(section: string, ...path: string[]): unknown[] {
    let value: unknown = this.keyedRaw.get(section);
    for (const step of path) value = prop(value, step);
    return Array.isArray(value) ? value : [];
  }

  private global(section: string): unknown[] {
    const script = this.globals.get(section);
    if (script === undefined) {
      throw new Error(`rpc fixture has no "${section}" script under ${this.dir}`);
    }
    return script;
  }

  getSlotFinalized(): number {
    return asInt(scriptNext("slots", this.global("slots"), this.cursor("slots")), "slots");
  }

  getLatestBlockhash(): BlockhashEstimate | null {
    const entry = scriptNext("blockhashes", this.global("blockhashes"), this.cursor("blockhashes"));
    if (entry === null || entry === undefined) return null;
    try {
      return {
        blockhash: asString(prop(entry, "blockhash"), "blockhashes.blockhash"),
        lastValidBlockHeight: asBigint(prop(entry, "lastValidBlockHeight"), "blockhashes.lastValidBlockHeight"),
      };
    } catch {
      return null; // unusable estimate — never fabricate one
    }
  }

  getFeeForMessage(): FeeEstimate | null {
    const entry = scriptNext("feesForMessage", this.global("feesForMessage"), this.cursor("feesForMessage"));
    if (entry === null || entry === undefined) return null;
    try {
      return {
        lamports: asBigint(prop(entry, "lamports"), "feesForMessage.lamports"),
        slotContext: asInt(prop(entry, "slotContext"), "feesForMessage.slotContext"),
      };
    } catch {
      return null; // unusable estimate — never fabricate one
    }
  }

  getRecentPrioritizationFees(): PrioritizationFee[] {
    return this.global("prioritizationFees").map((entry, i) => ({
      microLamportsPerCu: asInt(prop(entry, "prioritizationFee"), `prioritizationFees[${i}].prioritizationFee`),
    }));
  }

  getBalance(owner: string): bigint {
    return asBigint(
      scriptNext(`balances.${owner}`, this.keyedScript("balances", owner), this.cursor(`balances.${owner}`)),
      `balances.${owner}`,
    );
  }

  getTokenAccountsByOwner(owner: string, mint: string): TokenAmount[] {
    const script = this.keyedOrEmpty("tokenAccounts", owner, mint);
    if (script.length === 0) return [];
    const id = `tokenAccounts.${owner}.${mint}`;
    return [{ amount: asBigint(scriptNext(id, script, this.cursor(id)), id) }];
  }

  getPositionMintsByWhirlpool(whirlpool: string): string[] {
    return this.keyedOrEmpty("positionMints", whirlpool).map((mint, i) =>
      asString(mint, `positionMints.${whirlpool}[${i}]`),
    );
  }

  getTokenLargestAccounts(mint: string): { address: string; amount: bigint }[] {
    const script = this.keyedOrEmpty("largestAccounts", mint);
    const id = `largestAccounts.${mint}`;
    return script.map((frame, i) => ({
      address: asString(prop(frame, "address"), `${id}[${i}].address`),
      amount: asBigint(prop(frame, "amount"), `${id}[${i}].amount`),
    }));
  }

  simulateTransaction(): SimulationResult {
    const frame = scriptNext("simulations", this.global("simulations"), this.cursor("simulations"));
    const logs = prop(frame, "logs");
    if (!Array.isArray(logs)) throw new Error("rpc fixture simulations frame has no logs array");
    const unitsConsumed = prop(frame, "unitsConsumed");
    return {
      logs: logs.map((line, i) => asString(line, `simulations.logs[${i}]`)),
      unitsConsumed: unitsConsumed === undefined ? 0 : asInt(unitsConsumed, "simulations.unitsConsumed"),
      err: prop(frame, "err") ?? null,
    };
  }

  /** One chunk read: one frame per address, chunk slot = smallest frame slot present. */
  getMultipleAccountsChunk(chunk: string[]): { slot: number; values: (RawAccountValue | null)[] } {
    const values: (RawAccountValue | null)[] = [];
    let slot: number | null = null;
    for (const address of chunk) {
      const script = prop(this.keyedRaw.get("accounts"), address);
      if (!Array.isArray(script)) {
        values.push(null); // unknown address reads as an absent account
        continue;
      }
      const frame = scriptNext(`accounts.${address}`, script, this.cursor(`accounts.${address}`));
      if (frame === null || frame === undefined) {
        values.push(null);
        continue;
      }
      const frameSlot = asInt(prop(frame, "slot"), `accounts.${address}.slot`);
      if (slot === null || frameSlot < slot) slot = frameSlot;
      values.push({
        dataBase64: asString(prop(frame, "data"), `accounts.${address}.data`),
        owner: asString(prop(frame, "owner"), `accounts.${address}.owner`),
      });
    }
    return { slot: slot ?? 0, values };
  }
}

/* ───────────────────────── the client ───────────────────────── */

interface ChunkRead {
  slot: number;
  values: (RawAccountValue | null)[];
}

interface JsonRpcBody {
  result?: unknown;
  error?: { code?: unknown; message?: unknown };
}

export class RpcClient {
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly policy: Policy;
  private readonly retryDelayMs: number;
  private readonly transportRetryBackoffMs: number[];
  /** Null = ungated (`maxConcurrency` unset or invalid). */
  private readonly gate: FifoSemaphore | null;
  /** Null = unpaced (`minSendIntervalMs` unset or invalid). */
  private readonly pacer: { nextSendAt: number; intervalMs: number } | null;
  private readonly fixtureDir: string;
  private fixtureState: FixtureState | null = null;
  private rpcId = 0;

  /**
   * `allowlistOrigins` entries are origins ("https://host"); empty entries
   * count as unset. The check runs here — before any RPC call can exist.
   * With a fixture dir (option or `LPVERDICT_FIXTURE_DIR`), no endpoint is
   * needed and nothing ever fetches.
   */
  constructor(endpoint: string, allowlistOrigins: string[], options: RpcClientOptions = {}) {
    this.policy = options.policy ?? loadPolicy();
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.fixtureDir = options.fixtureDir ?? envValue("LPVERDICT_FIXTURE_DIR");
    this.retryDelayMs = options.retryDelayMs ?? (this.fixtureDir === "" ? DEFAULT_RETRY_DELAY_MS : 0);
    this.transportRetryBackoffMs = options.transportRetryBackoffMs ?? [...TRANSPORT_RETRY_BACKOFF_MS];
    this.gate =
      options.maxConcurrency !== undefined &&
      Number.isInteger(options.maxConcurrency) &&
      options.maxConcurrency > 0
        ? new FifoSemaphore(options.maxConcurrency)
        : null;
    this.pacer =
      options.minSendIntervalMs !== undefined &&
      Number.isInteger(options.minSendIntervalMs) &&
      options.minSendIntervalMs > 0
        ? { nextSendAt: 0, intervalMs: options.minSendIntervalMs }
        : null;
    if (this.fixtureDir === "") {
      const origin = originOf(endpoint);
      const allowed = new Set(allowlistOrigins.map(originOf).filter((o) => o !== null));
      if (origin === null || !allowed.has(origin)) {
        throw new Error("rpc endpoint not allowlisted");
      }
      this.endpoint = endpoint.replace(/\/+$/, "");
    } else {
      this.endpoint = ""; // never used: fixture mode makes no network call
    }
  }

  /**
   * `SOLANA_RPC_URL` + `SOLANA_RPC_ALLOWLIST` for live mode; with
   * `LPVERDICT_FIXTURE_DIR` set (non-empty) returns the fixture-backed client
   * and requires no RPC env at all.
   */
  static fromEnv(options: RpcClientOptions = {}): RpcClient {
    const fixtureDir = options.fixtureDir ?? envValue("LPVERDICT_FIXTURE_DIR");
    if (fixtureDir !== "") return new RpcClient("", [], { ...options, fixtureDir });
    return new RpcClient(
      requiredEnv("SOLANA_RPC_URL"),
      parseAllowlistEntries(requiredEnv("SOLANA_RPC_ALLOWLIST")),
      options,
    );
  }

  /** `finalized − context > policy.slotLagMax` is a stale read (SPEC-BE §5). */
  assertSlotFresh(finalizedSlot: number, accountContextSlot: number): void {
    const lag = finalizedSlot - accountContextSlot;
    if (lag > this.policy.slotLagMax) {
      throw new StaleRpcError(
        `slot lag ${lag} exceeds slotLagMax ${this.policy.slotLagMax} (finalized ${finalizedSlot}, context ${accountContextSlot})`,
      );
    }
  }

  async getMultipleAccountsSameSlot(addresses: string[]): Promise<MultipleAccountsSameSlot> {
    const chunks: string[][] = [];
    for (let i = 0; i < addresses.length; i += CHUNK_SIZE) {
      chunks.push(addresses.slice(i, i + CHUNK_SIZE));
    }
    if (chunks.length === 0) return { slot: 0, accounts: [] };

    const started = Date.now();
    const windowMs = this.policy.snapshotWindowSeconds * 1000;
    for (let attempt = 1; ; attempt++) {
      const reads: ChunkRead[] = [];
      for (const chunk of chunks) reads.push(await this.fetchChunk(chunk));
      const slot = reads[0].slot;
      if (reads.every((read) => read.slot === slot)) {
        return {
          slot,
          accounts: reads.flatMap((read) => read.values.map((value) => toAccountData(value))),
        };
      }
      if (attempt >= this.policy.snapshotMaxAttempts || Date.now() - started >= windowMs) {
        throw new SnapshotUnstableError(
          `getMultipleAccounts chunks reported different context slots after ${attempt} attempt(s) within the ${this.policy.snapshotWindowSeconds}s window`,
        );
      }
      if (this.retryDelayMs > 0) await delay(this.retryDelayMs);
    }
  }

  async getSlotFinalized(): Promise<number> {
    if (this.inFixtureMode()) return this.fixture().getSlotFinalized();
    return asInt(await this.call<number>("getSlot", [{ commitment: "finalized" }]), "getSlot");
  }

  async getLatestBlockhash(): Promise<BlockhashEstimate | null> {
    if (this.inFixtureMode()) return this.fixture().getLatestBlockhash();
    const result = await this.call<unknown>("getLatestBlockhash", [{ commitment: "finalized" }]);
    const value = prop(result, "value");
    if (value === null || value === undefined) return null;
    try {
      return {
        blockhash: asString(prop(value, "blockhash"), "getLatestBlockhash blockhash"),
        lastValidBlockHeight: asBigint(prop(value, "lastValidBlockHeight"), "getLatestBlockhash lastValidBlockHeight"),
      };
    } catch {
      return null; // unusable lifetime estimate — never fabricate one
    }
  }

  async getBalance(owner: string): Promise<bigint> {
    if (this.inFixtureMode()) return this.fixture().getBalance(owner);
    const result = await this.call<unknown>("getBalance", [owner, { commitment: "finalized" }]);
    return asBigint(prop(result, "value"), "getBalance value");
  }

  async getFeeForMessage(messageBase64: string): Promise<FeeEstimate | null> {
    if (this.inFixtureMode()) return this.fixture().getFeeForMessage();
    const result = await this.call<unknown>("getFeeForMessage", [messageBase64, { commitment: "finalized" }]);
    const value = prop(result, "value");
    if (value === null || value === undefined) return null;
    try {
      return {
        lamports: asBigint(value, "getFeeForMessage value"),
        slotContext: contextSlotOf(result, "getFeeForMessage"),
      };
    } catch {
      return null; // unusable estimate — never zero, never fabricated
    }
  }

  async getRecentPrioritizationFees(): Promise<PrioritizationFee[]> {
    if (this.inFixtureMode()) return this.fixture().getRecentPrioritizationFees();
    const fees = await this.call<unknown>("getRecentPrioritizationFees", []);
    if (!Array.isArray(fees)) {
      throw new Error("getRecentPrioritizationFees: expected an array");
    }
    return fees.map((entry, i) => ({
      microLamportsPerCu: asInt(prop(entry, "prioritizationFee"), `getRecentPrioritizationFees[${i}].prioritizationFee`),
    }));
  }

  async getTokenAccountsByOwner(owner: string, mint: string): Promise<TokenAmount[]> {
    if (this.inFixtureMode()) return this.fixture().getTokenAccountsByOwner(owner, mint);
    const value = arrayValueOf(
      await this.call<unknown>("getTokenAccountsByOwner", [
        owner,
        { mint },
        { commitment: "finalized", encoding: "base64" },
      ]),
      "getTokenAccountsByOwner",
    );
    return value.map((entry, i) => {
      const raw = rawAccountValue(prop(entry, "account"), `getTokenAccountsByOwner[${i}]`);
      const bytes = getBase64Encoder().encode(raw.dataBase64);
      if (bytes.length < TOKEN_AMOUNT_OFFSET + 8) {
        throw new Error(`getTokenAccountsByOwner[${i}]: account data too short for a token amount`);
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { amount: view.getBigUint64(TOKEN_AMOUNT_OFFSET, true) };
    });
  }

  /**
   * Whirlpool position mints for one pool: `getProgramAccounts` on the pinned
   * Whirlpools program with a memcmp filter on the whirlpool field (offset 8
   * of the position layout) and a 32-byte data slice over the position mint
   * (offset 40). The result IS the account array — no `value` envelope.
   */
  async getPositionMintsByWhirlpool(whirlpool: string): Promise<string[]> {
    if (this.inFixtureMode()) return this.fixture().getPositionMintsByWhirlpool(whirlpool);
    const accounts = await this.call<unknown>("getProgramAccounts", [
      PINNED_WHIRLPOOL_PROGRAM_ID,
      {
        commitment: "finalized",
        encoding: "base64",
        filters: [
          // Oracle accounts share the whirlpool-first layout (discriminator,
          // whirlpool, …) — only the discriminator separates them from
          // Positions, so it must AND the whirlpool filter or every
          // adaptive-fee-era pool contributes a phantom mint.
          { memcmp: { offset: 0, bytes: POSITION_MEMCMP_BYTES } },
          { memcmp: { offset: 8, bytes: whirlpool } },
        ],
        dataSlice: { offset: 40, length: 32 },
      },
    ]);
    if (!Array.isArray(accounts)) {
      throw new Error("getProgramAccounts: expected an array of accounts");
    }
    return accounts.map((entry, i) => {
      const raw = rawAccountValue(prop(entry, "account"), `getProgramAccounts[${i}]`);
      const bytes = getBase64Encoder().encode(raw.dataBase64);
      if (bytes.length !== 32) {
        throw new Error(`getProgramAccounts[${i}]: mint slice is ${bytes.length} bytes, expected 32`);
      }
      return getBase58Decoder().decode(bytes);
    });
  }

  /**
   * `getTokenLargestAccounts` for one mint, finalized: `{ address, amount }`
   * per entry, newest entries first as the node reports them. The standard
   * holder read — an NFT's supply is one, so its single amount ≥ 1 entry is
   * the holder token account, whose owner the caller decodes from the
   * account bytes. Preferred over `getProgramAccounts` on the token
   * program: classic gPA is rejected outright by size-cappping providers
   * (Helius: "use getProgramAccountsV2 with pagination"), and a
   * provider-specific V2 method has no place in the provider-neutral client.
   */
  async getTokenLargestAccounts(mint: string): Promise<{ address: string; amount: bigint }[]> {
    if (this.inFixtureMode()) return this.fixture().getTokenLargestAccounts(mint);
    const response = await this.call<unknown>("getTokenLargestAccounts", [
      mint,
      { commitment: "finalized" },
    ]);
    const value = arrayValueOf(response, "getTokenLargestAccounts");
    return value.map((entry, i) => ({
      address: asString(prop(entry, "address"), `getTokenLargestAccounts[${i}].address`),
      amount: asBigint(prop(entry, "amount"), `getTokenLargestAccounts[${i}].amount`),
    }));
  }

  /**
   * Every position of one whirlpool with the §2.2 selection facts, in ONE
   * memcmp-filtered `getProgramAccounts` read: whirlpool filter at offset 8,
   * data slice 8..96 = whirlpool[32] mint[32] liquidity u128 tickLower i32
   * tickUpper i32. Pool-scale discovery screens every position of a pool
   * (the §2.2 largest-liquidity selection), and top pools hold tens of
   * thousands — per-position account reads would be five figures of RPC
   * calls, so the facts arrive in one provider-side filtered read.
   * Not available in fixture mode: no fixture section carries pool-scale
   * position facts (live gates and the engine wire this path).
   */
  async getWhirlpoolPositionSummaries(whirlpool: string): Promise<WhirlpoolPositionSummary[]> {
    if (this.inFixtureMode()) {
      throw new Error("getWhirlpoolPositionSummaries requires live RPC (no fixture section)");
    }
    const accounts = await this.call<unknown>("getProgramAccounts", [
      PINNED_WHIRLPOOL_PROGRAM_ID,
      {
        commitment: "finalized",
        encoding: "base64",
        filters: [
          // Oracle accounts share the whirlpool-first layout (discriminator,
          // whirlpool, …) — only the discriminator separates them from
          // Positions, so it must AND the whirlpool filter or every
          // adaptive-fee-era pool contributes a phantom position.
          { memcmp: { offset: 0, bytes: POSITION_MEMCMP_BYTES } },
          { memcmp: { offset: 8, bytes: whirlpool } },
        ],
        dataSlice: { offset: 8, length: 88 },
      },
    ]);
    if (!Array.isArray(accounts)) {
      throw new Error("getProgramAccounts: expected an array of accounts");
    }
    return accounts.map((entry, i) => {
      const raw = rawAccountValue(prop(entry, "account"), `getProgramAccounts[${i}]`);
      const bytes = getBase64Encoder().encode(raw.dataBase64);
      if (bytes.length !== 88) {
        throw new Error(`getProgramAccounts[${i}]: position slice is ${bytes.length} bytes, expected 88`);
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return {
        positionAccount: asString(prop(entry, "pubkey"), `getProgramAccounts[${i}].pubkey`),
        whirlpool: getBase58Decoder().decode(bytes.slice(0, 32)),
        positionMint: getBase58Decoder().decode(bytes.slice(32, 64)),
        liquidity: view.getBigUint64(72, true) * (BigInt(1) << BigInt(64)) + view.getBigUint64(64, true),
        tickLowerIndex: view.getInt32(80, true),
        tickUpperIndex: view.getInt32(84, true),
      };
    });
  }

  /**
   * Mints of the SPL/Token-2022 token accounts an address owns under one
   * token program (owner-keyed `getTokenAccountsByOwner` with a programId
   * filter). Discovery uses it to learn which position NFTs a pool vault
   * holds without per-position lookups. Not available in fixture mode.
   */
  async getTokenAccountMintsByOwner(owner: string, tokenProgramId: string): Promise<string[]> {
    if (this.inFixtureMode()) {
      throw new Error("getTokenAccountMintsByOwner requires live RPC (no fixture section)");
    }
    const value = arrayValueOf(
      await this.call<unknown>("getTokenAccountsByOwner", [
        owner,
        { programId: tokenProgramId },
        { commitment: "finalized", encoding: "base64" },
      ]),
      "getTokenAccountsByOwner",
    );
    return value.map((entry, i) => {
      const raw = rawAccountValue(prop(entry, "account"), `getTokenAccountsByOwner[${i}]`);
      const bytes = getBase64Encoder().encode(raw.dataBase64);
      if (bytes.length < 32) {
        throw new Error(`getTokenAccountsByOwner[${i}]: account data too short for a mint field`);
      }
      return getBase58Decoder().decode(bytes.slice(0, 32));
    });
  }

  async simulateTransaction(txBase64: string): Promise<SimulationResult> {
    if (this.inFixtureMode()) return this.fixture().simulateTransaction();
    const result = await this.call<unknown>("simulateTransaction", [
      txBase64,
      { sigVerify: false, replaceRecentBlockhash: true, commitment: "finalized", encoding: "base64" },
    ]);
    const value = prop(result, "value");
    if (typeof value !== "object" || value === null) {
      throw new Error("simulateTransaction: expected a value object");
    }
    const logs = prop(value, "logs");
    const unitsConsumed = prop(value, "unitsConsumed");
    return {
      logs: Array.isArray(logs) ? logs.map((line, i) => asString(line, `simulateTransaction logs[${i}]`)) : [],
      unitsConsumed: unitsConsumed === undefined ? 0 : asInt(unitsConsumed, "simulateTransaction unitsConsumed"),
      err: prop(value, "err") ?? null,
    };
  }

  private inFixtureMode(): boolean {
    return this.fixtureDir !== "";
  }

  private fixture(): FixtureState {
    if (this.fixtureState === null) this.fixtureState = FixtureState.load(this.fixtureDir);
    return this.fixtureState;
  }

  private async fetchChunk(chunk: string[]): Promise<ChunkRead> {
    if (this.inFixtureMode()) return this.fixture().getMultipleAccountsChunk(chunk);
    const result = await this.call<unknown>("getMultipleAccounts", [
      chunk,
      { commitment: "finalized", encoding: "base64" },
    ]);
    const slot = contextSlotOf(result, "getMultipleAccounts");
    return {
      slot,
      values: arrayValueOf(result, "getMultipleAccounts").map((value, i) =>
        value === null || value === undefined ? null : rawAccountValue(value, `getMultipleAccounts[${i}]`),
      ),
    };
  }

  private async call<T>(method: string, params: unknown): Promise<T> {
    const id = ++this.rpcId;
    const init: RequestInit = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    };
    // Bounded transport retry for transient states only — http 408/429/5xx
    // (Retry-After honored) and network failures, same doctrine as the
    // CoinGecko client. 400/401/403 are permanent and surface immediately;
    // a rate-limited provider must not fail a snapshot or gate run.
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        // Transport pacing: each send start claims its place on the
        // minimum-interval timeline synchronously (no await between the read
        // and the write), then waits OUTSIDE the concurrency gate — a
        // waiting pacer never holds concurrency capacity. A retried attempt
        // is a new send and re-paces.
        if (this.pacer !== null) {
          const startAt = Math.max(this.pacer.nextSendAt, Date.now());
          this.pacer.nextSendAt = startAt + this.pacer.intervalMs;
          const waitMs = startAt - Date.now();
          if (waitMs > 0) await delay(waitMs);
        }
        // Each attempt holds a gate slot only for the HTTP send itself; the
        // backoff delay after a retryable failure waits OUTSIDE the slot.
        const release = this.gate === null ? null : await this.gate.acquire();
        try {
          response = await this.fetchImpl(this.endpoint, init);
        } finally {
          release?.();
        }
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        if (attempt >= TRANSPORT_MAX_RETRIES) {
          throw new RpcRequestError(method, -1, `network failure: ${message}`);
        }
        await delay(this.transportRetryBackoffMs[attempt] as number);
        continue;
      }
      if (!response.ok) {
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        if (!retryable || attempt >= TRANSPORT_MAX_RETRIES) {
          throw new RpcRequestError(method, -1, `http ${response.status}`);
        }
        await delay(
          retryAfterMs(response.headers.get("retry-after")) ??
            (this.transportRetryBackoffMs[attempt] as number),
        );
        continue;
      }
      let body: JsonRpcBody;
      try {
        body = await response.json();
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        throw new RpcRequestError(method, -1, `unparseable response: ${message}`);
      }
      if (body.error !== null && body.error !== undefined) {
        const code = typeof body.error.code === "number" ? body.error.code : -1;
        const message = typeof body.error.message === "string" ? body.error.message : "unknown error";
        throw new RpcRequestError(method, code, message);
      }
      return body.result as T;
    }
  }
}
