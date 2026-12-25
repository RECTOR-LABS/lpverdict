import { NextResponse, type NextRequest } from "next/server";

/**
 * Production CSP middleware (Task 56, SPEC-FE §10): every request gets a
 * freshly generated nonce and the exact §10 policy. The policy rides the
 * REQUEST headers into Next's renderer — Next reads a middleware-set
 * `Content-Security-Policy` request header and stamps that nonce onto its
 * own bootstrap scripts, which `'strict-dynamic'` then propagates to the
 * lazily loaded chunks — and the RESPONSE headers so every route carries it:
 * pages, route handlers, error boundaries and RSC payloads alike.
 *
 * The matcher spares only Next's immutable asset paths; `/api/*` and every
 * page stay covered. `style-src 'unsafe-inline'` is the deliberate, SPEC
 * justified allowance for Radix's runtime `style=` attributes (positioning,
 * scroll locks) — not an app CSS delivery path.
 */

const CSP_HEADER = "Content-Security-Policy";

/** Parked gate: every /api/* request is answered 410 before any route
 *  handler (or provider/KV/store call) runs. Hard-coded on for the
 *  hackathon wind-down; `API_PARKED=0` re-enables APIs. Unset = parked. */
const PARKED_BODY = JSON.stringify({
  status: "parked",
  reason: "project parked — hackathon wind-down 2026-12-25",
});

/** Web-Crypto nonce: 16 random bytes, base64 — a valid CSP nonce-source. */
function makeNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The exact §10 production matrix; the nonce is the only per-request part. */
function policyFor(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self'",
    "img-src 'self' data:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

export function middleware(request: NextRequest): NextResponse {
  const policy = policyFor(makeNonce());

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(CSP_HEADER, policy);

  // Gate parked API routes before any handler runs. Page routes and
  // static assets fall through to the normal CSP pass-through below.
  if (request.nextUrl.pathname.startsWith("/api/") && process.env.API_PARKED !== "0") {
    const response = new NextResponse(PARKED_BODY, {
      status: 410,
      headers: { "Content-Type": "application/json", [CSP_HEADER]: policy },
    });
    return response;
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(CSP_HEADER, policy);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
