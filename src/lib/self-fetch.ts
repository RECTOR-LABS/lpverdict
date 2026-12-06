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
 *
 * Under Vercel Authentication (deployment protection on until the
 * submission flip) the edge challenges a self-fetch that carries no auth
 * cookie, so when the platform provisions the automation-bypass secret the
 * sanctioned `x-vercel-protection-bypass` header rides along; absent or
 * empty (the repo env rule), the header is omitted and behavior is exactly
 * the unprotected fetch.
 */
export async function fetchSelf(path: string): Promise<SelfFetch> {
  const requestHeaders = await headers();
  const host =
    requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "localhost:3000";
  const proto = requestHeaders.get("x-forwarded-proto") ?? "http";
  const bypassSecret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  try {
    const response = await fetch(`${proto}://${host}${path}`, {
      headers: {
        accept: "application/json",
        ...(bypassSecret !== undefined && bypassSecret !== ""
          ? { "x-vercel-protection-bypass": bypassSecret }
          : {}),
      },
    });
    if (response.status === 404) return { kind: "not-found" };
    if (!response.ok) return { kind: "unavailable" };
    return { kind: "ok", body: await response.json() };
  } catch {
    return { kind: "unavailable" };
  }
}
