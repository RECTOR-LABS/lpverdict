import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * CoinGecko evidence adapter (SPEC-BE §7.2).
 *
 * Controls implemented here: 400 RPM token bucket, ≤4 concurrent requests,
 * in-flight dedup by full endpoint + normalized params, the application TTL
 * table, retry only for transient/408/429/5xx honoring `Retry-After`, the key
 * sent only in the `x-cg-pro-api-key` header (never the URL), cursor
 * integrity for paginated endpoints, a typed per-run call/page budget, and
 * fixture mode driven by `LPVERDICT_FIXTURE_DIR` (zero network calls).
 *
 * The limits constants live in this module until `config/policy.json` lands
 * (Task 16); the client already takes them via constructor options.
 */

/** A pagination cursor the client cannot use — the pipeline maps this to `CURSOR_FAILURE`. */
export class CursorFailureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CursorFailureError";
  }
}

/** A request refused because the armed per-run call/page ceiling was exhausted. */
export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

/** Non-2xx upstream response (status 0 encodes a transport-level failure). */
export class CoinGeckoHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;

  constructor(status: number, bodySnippet: string, retryAfterMs: number | null = null) {
    super(`coingecko http ${status}: ${bodySnippet}`);
    this.name = "CoinGeckoHttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface CoinGeckoClientOptions {
  apiKey: string;
  /** Default `https://pro-api.coingecko.com/api/v3`. */
  baseUrl?: string;
  /** Fixture directory. Defaults to `LPVERDICT_FIXTURE_DIR` when that env var is set and non-empty. */
  fixtureDir?: string;
  /**
   * Default per-run call ceiling. Omitted: no ceiling until {@link CoinGeckoClient.startRunBudget}
   * arms one. Retries, pagination pages and quota checks each count as one call.
   */
  maxRunCalls?: number;
  /** Token-bucket refill ceiling in requests/minute (SPEC-BE §7.2: 400). */
  requestsPerMinute?: number;
  /** Maximum concurrent in-flight requests (SPEC-BE §7.2: 4). */
  maxConcurrent?: number;
}

export interface CoinGeckoQuota {
  plan: string;
  rateLimitPerMinute: number;
  monthlyCallCredit: number;
  remainingCalls: number;
}

/** Page shape of the CoinGecko list endpoints this client paginates. */
export interface PaginatedPage<T> {
  data: T[];
  cursor?: unknown;
}

export interface PaginateOptions {
  /**
   * Hard page ceiling per pagination run (loop protection; the run budget is
   * the real ceiling). Defaults to the bounded-sample page cap of §7.3.
   */
  maxPages?: number;
}

const DEFAULT_BASE_URL = "https://pro-api.coingecko.com/api/v3";
const DEFAULT_REQUESTS_PER_MINUTE = 400;
const DEFAULT_MAX_CONCURRENT = 4;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_MAX_PAGES = 10;
const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 8000;
const BACKOFF_JITTER_MS = 250;
const MAX_CURSOR_LENGTH = 512;
// CoinGecko pagination cursors are opaque base64-style tokens; anything
// outside this alphabet cannot be normalized into a next-page request.
const CURSOR_PATTERN = /^[A-Za-z0-9+/=_-]+$/;

const TTL_24H_MS = 24 * 60 * 60 * 1000;
const TTL_15S_MS = 15 * 1000;
const TTL_10S_MS = 10 * 1000;

/**
 * Application TTL table (SPEC-BE §7.2): network/DEX metadata 24h; completed
 * historical candles 24h (a request that does not pin a completed window
 * returns the incomplete current candle and gets the current-data TTL
 * instead); recent trades 10s; remaining current reference/composition
 * endpoints 15s.
 */
function ttlForRequest(path: string, params?: Record<string, string>): number {
  const p = path.toLowerCase();
  if (p.includes("ohlcv")) {
    const pinsCompletedWindow =
      params?.before_timestamp !== undefined || params?.to_timestamp !== undefined;
    return pinsCompletedWindow ? TTL_24H_MS : TTL_15S_MS;
  }
  if (p.includes("trades")) return TTL_10S_MS;
  // 24h applies only to paths ending at the metadata segment; deeper paths
  // (e.g. networks/{network}/dexes/{dex}/pools) are current composition data.
  if (/(^|\/)dexes\/?$/.test(p) || /(^|\/)networks\/?$/.test(p)) return TTL_24H_MS;
  return TTL_15S_MS;
}

/** Params normalized to a stable, sorted, encoded form. */
function normalizedPairs(params?: Record<string, string>): Array<[string, string]> {
  return Object.entries(params ?? {})
    .filter(([, value]) => value !== "")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function canonicalQuery(params?: Record<string, string>): string {
  return normalizedPairs(params)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

function cacheKeyFor(pathName: string, params?: Record<string, string>): string {
  return `${pathName}?${canonicalQuery(params)}`;
}

function fixtureStem(pathName: string, params?: Record<string, string>): string {
  const base = pathName.replace(/\//g, "_");
  const pairs = normalizedPairs(params)
    .map(([key, value]) => `${encodeURIComponent(key)}_${encodeURIComponent(value)}`)
    .join("__");
  return pairs !== "" ? `${base}__${pairs}` : base;
}

type CursorVerdict =
  | { kind: "end" }
  | { kind: "next"; cursor: string }
  | { kind: "invalid"; raw: string };

function judgeCursor(value: unknown): CursorVerdict {
  if (value === null || value === undefined || value === "") return { kind: "end" };
  if (
    typeof value !== "string" ||
    value.length > MAX_CURSOR_LENGTH ||
    !CURSOR_PATTERN.test(value)
  ) {
    return { kind: "invalid", raw: typeof value === "string" ? value : String(value) };
  }
  return { kind: "next", cursor: value };
}

function parseRetryAfterMs(header: string | null): number | null {
  if (header === null || header === "") return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/** Limits at most `limit` holders; released slots are handed to queued waiters. */
class Semaphore {
  private freeSlots: number;
  private waiters: Array<() => void> = [];

  constructor(limit: number) {
    this.freeSlots = limit;
  }

  async acquire(): Promise<() => void> {
    if (this.freeSlots > 0) {
      this.freeSlots -= 1;
      return () => this.releaseSlot();
    }
    const { promise, resolve } = Promise.withResolvers<() => void>();
    this.waiters.push(() => {
      this.freeSlots -= 1;
      resolve(() => this.releaseSlot());
    });
    return promise;
  }

  private releaseSlot(): void {
    this.freeSlots += 1;
    const next = this.waiters.shift();
    if (next !== undefined) next();
  }
}

/** Token bucket refilled continuously to `perMinute` tokens per minute. */
class TokenBucket {
  private tokens: number;
  private lastRefillMs: number;

  constructor(
    private readonly capacity: number,
    private readonly perMinute: number,
  ) {
    this.tokens = capacity;
    this.lastRefillMs = Date.now();
  }

  async take(): Promise<void> {
    for (;;) {
      const now = Date.now();
      const refillPerMs = this.perMinute / 60_000;
      this.tokens = Math.min(this.capacity, this.tokens + (now - this.lastRefillMs) * refillPerMs);
      this.lastRefillMs = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await delay((1 - this.tokens) / refillPerMs);
    }
  }
}

export class CoinGeckoClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  /** Non-null: fixture mode — every get resolves from this directory, zero fetches. */
  private readonly fixtureDir: string | null;
  private readonly semaphore: Semaphore;
  private readonly bucket: TokenBucket;
  private readonly cache = new Map<string, { value: unknown; expiresAtMs: number }>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private runCallsLimit: number;
  private runCallsUsed = 0;

  constructor(opts: CoinGeckoClientOptions) {
    if (opts.apiKey === "") throw new Error("coingecko client requires an api key");
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    const fixtureDir = opts.fixtureDir ?? process.env.LPVERDICT_FIXTURE_DIR;
    this.fixtureDir = fixtureDir !== undefined && fixtureDir !== "" ? fixtureDir : null;
    const rpm = opts.requestsPerMinute ?? DEFAULT_REQUESTS_PER_MINUTE;
    this.semaphore = new Semaphore(opts.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
    this.bucket = new TokenBucket(rpm, rpm);
    this.runCallsLimit = opts.maxRunCalls ?? Number.POSITIVE_INFINITY;
  }

  /**
   * Arms a per-run call/page ceiling (≤25 typical, ≤100 history mode — the
   * pipeline chooses). Counting is automatic: every HTTP attempt, pagination
   * page and quota check charges one call, and a run that exceeds the ceiling
   * gets {@link BudgetExceededError} instead of another HTTP call.
   */
  startRunBudget(maxCalls: number): void {
    this.runCallsLimit = maxCalls;
    this.runCallsUsed = 0;
  }

  /** Single-endpoint get with TTL caching, dedup and (in fixture mode) no network. */
  async get<T>(path: string, params?: Record<string, string>): Promise<T> {
    const normalizedPath = normalizePath(path);
    if (this.fixtureDir !== null) return this.readFixture<T>(normalizedPath, params);

    const key = cacheKeyFor(normalizedPath, params);
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached !== undefined && cached.expiresAtMs > now) return cached.value as T;
    const pending = this.inFlight.get(key);
    if (pending !== undefined) return pending as Promise<T>;

    const request = this.fetchJson<T>(normalizedPath, params);
    this.inFlight.set(key, request);
    try {
      const value = await request;
      const ttlMs = ttlForRequest(normalizedPath, params);
      this.cache.set(key, { value, expiresAtMs: Date.now() + ttlMs });
      return value;
    } finally {
      this.inFlight.delete(key);
    }
  }

  /**
   * Cursor pagination over a list endpoint. Resumes from each returned
   * cursor; a rejected (expired) cursor restarts the page set once; a cursor
   * that stops advancing after that restart, or one that cannot be
   * normalized into a next request, throws {@link CursorFailureError}.
   */
  async paginate<T>(
    path: string,
    params?: Record<string, string>,
    opts?: PaginateOptions,
  ): Promise<T[]> {
    const normalizedPath = normalizePath(path);
    const maxPages = opts?.maxPages ?? DEFAULT_MAX_PAGES;
    const items: T[] = [];
    let cursor: string | null = null;
    let pagesFetched = 0;
    let restarted = false;

    for (;;) {
      if (pagesFetched >= maxPages) {
        throw new BudgetExceededError(
          `coingecko pagination page ceiling reached: ${pagesFetched} pages for ${normalizedPath}`,
        );
      }
      const pageParams =
        cursor === null ? { ...params } : { ...params, cursor };
      let page: PaginatedPage<T>;
      try {
        page = await this.get<PaginatedPage<T>>(normalizedPath, pageParams);
      } catch (error) {
        const rejectedCursor =
          cursor !== null && error instanceof CoinGeckoHttpError && error.status === 400;
        if (!rejectedCursor) throw error;
        if (restarted) {
          // The restart already produced a fresh page-1 cursor and it was
          // rejected too: the lineage is unusable — surface the typed
          // failure the pipeline maps to CURSOR_FAILURE (SPEC-BE §7.2).
          throw new CursorFailureError(
            `coingecko pagination cursor rejected after restart for ${normalizedPath}`,
          );
        }
        // An expired cursor typically comes back as a 400: restart the page
        // set once from page 1 rather than treating a partial page as
        // complete (SPEC-BE §7.2). Evict the cached page 1 first — replaying
        // it within TTL would return the same dead cursor and the restart
        // could never reach the network.
        restarted = true;
        cursor = null;
        items.length = 0;
        pagesFetched = 0;
        this.cache.delete(cacheKeyFor(normalizedPath, params));
        continue;
      }
      const rows = page?.data;
      if (!Array.isArray(rows)) {
        throw new Error(`coingecko pagination page missing data array: ${normalizedPath}`);
      }
      items.push(...rows);
      pagesFetched += 1;

      const verdict = judgeCursor(page.cursor);
      if (verdict.kind === "end") return items;
      if (verdict.kind === "invalid") {
        throw new CursorFailureError(
          `coingecko returned an unusable cursor for ${normalizedPath}: ${verdict.raw.slice(0, 64)}`,
        );
      }
      if (cursor !== null && verdict.cursor === cursor) {
        // No progress: the cursor looped. Restart once — evicting the cached
        // page 1 as above, or the replay would loop again; a repeat is fatal.
        if (restarted) {
          throw new CursorFailureError(
            `coingecko pagination cursor stopped advancing for ${normalizedPath}`,
          );
        }
        restarted = true;
        cursor = null;
        items.length = 0;
        pagesFetched = 0;
        this.cache.delete(cacheKeyFor(normalizedPath, params));
        continue;
      }
      cursor = verdict.cursor;
    }
  }

  /**
   * Quota probe via `GET /key`, projected to the typed shape. Field names
   * verified live 2026-12-06 (G8): `rate_limit_request_per_minute` and
   * `current_remaining_monthly_calls`; the older shapes stay as fallbacks.
   */
  async quota(): Promise<CoinGeckoQuota> {
    const raw = await this.get<Record<string, unknown>>("key");
    return {
      plan: typeof raw.plan === "string" ? raw.plan : "",
      rateLimitPerMinute: asNumber(raw.rate_limit_request_per_minute ?? raw.rate_limit_per_minute),
      monthlyCallCredit: asNumber(raw.monthly_call_credit ?? raw.total_monthly_credit),
      remainingCalls: asNumber(raw.current_remaining_monthly_calls ?? raw.total_remaining_credit),
    };
  }

  private chargeCall(): void {
    if (this.runCallsUsed + 1 > this.runCallsLimit) {
      throw new BudgetExceededError(
        `coingecko run budget exhausted: ${this.runCallsUsed} of ${this.runCallsLimit} calls used`,
      );
    }
    this.runCallsUsed += 1;
  }

  private async fetchJson<T>(pathName: string, params?: Record<string, string>): Promise<T> {
    let attempt = 0;
    for (;;) {
      this.chargeCall();
      const release = await this.semaphore.acquire();
      let backoffMs: number | null = null;
      try {
        await this.bucket.take();
        return await this.fetchOnce<T>(pathName, params);
      } catch (error) {
        backoffMs = this.retryBackoffMs(error, attempt);
        if (backoffMs === null) throw error;
      } finally {
        release();
      }
      await delay(backoffMs);
      attempt += 1;
    }
  }

  private retryBackoffMs(error: unknown, attempt: number): number | null {
    if (attempt >= DEFAULT_MAX_RETRIES) return null;
    if (error instanceof CoinGeckoHttpError) {
      // Retry only transient/408/429/5xx (status 0 = transport failure);
      // never 400/401/403 (SPEC-BE §7.2).
      const retryable = error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500;
      if (!retryable) return null;
      if (error.retryAfterMs !== null) return error.retryAfterMs;
    }
    const backoff = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
    return backoff + Math.random() * BACKOFF_JITTER_MS;
  }

  private async fetchOnce<T>(pathName: string, params?: Record<string, string>): Promise<T> {
    const url = this.buildUrl(pathName, params);
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { accept: "application/json", "x-cg-pro-api-key": this.apiKey },
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new CoinGeckoHttpError(0, `network failure: ${message}`);
    }
    if (!response.ok) {
      const body = (await response.text()).slice(0, 200);
      throw new CoinGeckoHttpError(
        response.status,
        body,
        parseRetryAfterMs(response.headers.get("retry-after")),
      );
    }
    return (await response.json()) as T;
  }

  private buildUrl(pathName: string, params?: Record<string, string>): string {
    // The key travels in the x-cg-pro-api-key header only — never the URL.
    const query = canonicalQuery(params);
    return query === "" ? `${this.baseUrl}/${pathName}` : `${this.baseUrl}/${pathName}?${query}`;
  }

  private async readFixture<T>(pathName: string, params?: Record<string, string>): Promise<T> {
    const stem = fixtureStem(pathName, params);
    const file = path.join(this.fixtureDir as string, `${stem}.json`);
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch {
      throw new Error(`coingecko fixture missing: ${stem}.json under ${this.fixtureDir as string}`);
    }
    return JSON.parse(raw) as T;
  }
}

function normalizePath(pathName: string): string {
  if (pathName.includes("?")) {
    throw new Error(`coingecko path must carry params via the params argument: ${pathName}`);
  }
  const trimmed = pathName.replace(/^\/+/, "").replace(/\/+$/, "");
  if (trimmed === "") throw new Error("coingecko path must not be empty");
  return trimmed;
}

function asNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
