import { headers } from "next/headers";

/**
 * Server-render fetch plumbing for the stored-receipt pages (Task 54): the
 * replay and evidence pages render by fetching this app's own Task 39
 * routes during server rendering, so the base URL is derived from the
 * request's forwarded headers — never from an env var that could disagree
 * with the serving origin. Server-only: importing `next/headers` pins this
 * module to request scope.
 */

export type SelfFetch =
  | { kind: "ok"; body: unknown }
  | { kind: "not-found" }
  | { kind: "unavailable" };

/**
 * GETs one of the app's own routes and maps the transport outcome: 404 →
 * `not-found`, any other non-ok status or a network failure →
 * `unavailable`. The body is returned unparsed — each page zod-validates
 * it into its own typed render state.
 */
export async function fetchSelf(path: string): Promise<SelfFetch> {
  const requestHeaders = await headers();
  const host =
    requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "localhost:3000";
  const proto = requestHeaders.get("x-forwarded-proto") ?? "http";
  try {
    const response = await fetch(`${proto}://${host}${path}`, {
      headers: { accept: "application/json" },
    });
    if (response.status === 404) return { kind: "not-found" };
    if (!response.ok) return { kind: "unavailable" };
    return { kind: "ok", body: await response.json() };
  } catch {
    return { kind: "unavailable" };
  }
}
