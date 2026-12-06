/**
 * Shared route-handler plumbing (Task 39): the one construction seam every
 * API route uses. Handlers construct their pipeline dependencies through
 * `buildDeps` — so the `scenario` query parameter works in fixture mode
 * only — and every failure leaves the route as a transport problem with an
 * HTTP status: 4xx for bad requests, 500 for the rest.
 */

import { z } from "zod";

import { buildDeps, type Deps, type DepsOverrides } from "@/pipeline/deps";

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
    if (error instanceof Error && error.message.startsWith("invalid fixture scenario name")) {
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

/** Maps a route error to its transport status: HttpError verbatim, everything else 500. */
export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return Response.json(
      error.details !== undefined ? { error: error.message, issues: error.details } : { error: error.message },
      { status: error.status },
    );
  }
  // An unexpected throw is an internal failure; its message never reaches
  // the response body (it may name env contracts or provider internals).
  return Response.json({ error: "internal_error" }, { status: 500 });
}

/** 404 for a snapshot the store does not know. */
export function notFoundResponse(): Response {
  return Response.json({ error: "snapshot not found" }, { status: 404 });
}
