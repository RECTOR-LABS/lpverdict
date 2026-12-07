/**
 * Shared route-handler plumbing (Task 39): the one construction seam every
 * API route uses. Handlers construct their pipeline dependencies through
 * `buildDeps` — so the `scenario` query parameter works in fixture mode
 * only — and every failure leaves the route as a transport problem with an
 * HTTP status: 4xx for bad requests, 503 for RPC and CoinGecko
 * transport failures, 500 for the rest.
 */

import { z } from "zod";

import { buildDeps, InvalidScenarioError, type Deps, type DepsOverrides } from "@/pipeline/deps";
import { RpcRequestError } from "@/providers/rpc";
import { CoinGeckoHttpError } from "@/providers/coingecko";

/** A transport-level failure carrying its HTTP status (and optional machine-readable details). */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/**
 * Builds the route's dependencies from the request's `scenario` query
 * parameter. buildDeps rejects a malformed scenario name with a throw —
 * untrusted query input becomes a 400, never a 500.
 */
export function depsForRequest(request: Request, overrides: DepsOverrides = {}): Deps {
  const scenario = new URL(request.url).searchParams.get("scenario");
  try {
    return buildDeps(scenario, overrides);
  } catch (error) {
    if (error instanceof InvalidScenarioError) {
      throw new HttpError(400, error.message);
    }
    throw error;
  }
}

/**
 * Parses and zod-validates a JSON request body. A malformed body is a 400
 * carrying the zod issues (paths and messages only — received values are
 * never echoed back), never a 500.
 */
export async function parseJsonBody<S extends z.ZodType>(request: Request, schema: S): Promise<z.output<S>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new HttpError(400, "request body must be JSON");
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    }));
    throw new HttpError(400, "invalid request body", issues);
  }
  return result.data;
}

/** Maps a route error to its transport status: HttpError verbatim, an
 * RpcRequestError as a typed 503 (structured body `{error, method, code}`,
 * `Retry-After: 2` on code −1 transport states only), a CoinGeckoHttpError
 * as a typed 503 for transport-class statuses only (0/408/429/≥500;
 * `Retry-After` from the provider header when present, else "2" on 429
 * windows only), everything else 500. */
export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return Response.json(
      error.details !== undefined ? { error: error.message, issues: error.details } : { error: error.message },
      { status: error.status },
    );
  }
  // An RPC failure — exhausted bounded transport retries (http 408/429/5xx,
  // network failures) or a provider JSON-RPC error — is an upstream outage,
  // not an internal bug: a typed 503, never a 500. The body is structured
  // only (method name, error code); provider-controlled free text never
  // reaches the response body, same doctrine as the 500 catch-all below.
  // Retry-After applies to transport states (code −1) only.
  if (error instanceof RpcRequestError) {
    const headers = error.code === -1 ? { "Retry-After": "2" } : undefined;
    return Response.json(
      { error: "rpc transport failure", method: error.method, code: error.code },
      { status: 503, ...(headers !== undefined ? { headers } : {}) },
    );
  }
  // A CoinGecko transport failure is the same upstream-outage class as the
  // RPC branch above: http 408/429/5xx after the client's own bounded
  // retries, or a status-0 network failure. Only those transport-class
  // statuses map to the typed 503 — a 4xx like 401/403 is a config or
  // contract defect (a revoked or under-scoped key), not a transient
  // outage, and stays at the 500 catch-all so it cannot present as
  // retryable. The body is structured only (error name + HTTP status); the
  // provider's body snippet is free text and never reaches the response.
  // Retry-After honors the provider header when one arrived (retryAfterMs)
  // and otherwise applies only to 429 windows, mirroring the RPC branch's
  // transport-states-only gate.
  if (error instanceof CoinGeckoHttpError) {
    const transport =
      error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500;
    if (transport) {
      const retryAfter =
        error.retryAfterMs !== null
          ? String(Math.max(1, Math.ceil(error.retryAfterMs / 1000)))
          : error.status === 429
            ? "2"
            : null;
      return Response.json(
        { error: "coingecko transport failure", status: error.status },
        { status: 503, ...(retryAfter !== null ? { headers: { "Retry-After": retryAfter } } : {}) },
      );
    }
  }
  // An unexpected throw is an internal failure; its message never reaches
  // the response body (it may name env contracts or provider internals).
  return Response.json({ error: "internal_error" }, { status: 500 });
}

/** 404 for a snapshot the store does not know. */
export function notFoundResponse(): Response {
  return Response.json({ error: "snapshot not found" }, { status: 404 });
}
