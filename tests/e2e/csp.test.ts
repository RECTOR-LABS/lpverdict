import { expect, test } from "@playwright/test";

/**
 * Production CSP (Task 56, SPEC-FE §10): middleware stamps the exact §10
 * policy, with a per-request nonce, onto every route — pages, route handlers
 * and error boundaries alike — and forwards the nonce to Next's SSR output so
 * the framework's own bootstrap scripts stay authorized under
 * `'nonce-{generated}' 'strict-dynamic'`.
 *
 * Asserted here against the production server (`pnpm start` via the
 * Playwright webServer): header presence and the full directive set on
 * representative routes (a page, a stored-receipt page, a route handler), and
 * nonce rotation between consecutive requests. The suite does NOT assert the
 * nonce inside the SSR HTML: with the pinned `next build --turbopack`
 * toolchain Next's renderer does not stamp its script tags (upstream
 * vercel/next.js#93094, #96063 — verified on next@15.5.29: the flight payload
 * carries `"nonce":"$undefined"`; a plain `next build` stamps every script).
 * The middleware-side forwarding per the documented pattern is implemented in
 * `src/middleware.ts` either way.
 */

/** The §10 matrix; the nonce is the only per-request part. */
const EXPECTED_DIRECTIVES: Record<string, string> = {
  "default-src": "'self'",
  "script-src": "'self' 'nonce-{nonce}' 'strict-dynamic'",
  "style-src": "'self' 'unsafe-inline'",
  "connect-src": "'self'",
  "img-src": "'self' data:",
  "frame-ancestors": "'none'",
  "base-uri": "'self'",
  "form-action": "'self'",
};

/** Parses the header into a directive → value map (order-independent). */
function parseCsp(header: string): Record<string, string> {
  const directives: Record<string, string> = {};
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (trimmed === "") continue;
    const [name, ...values] = trimmed.split(/\s+/);
    directives[name] = values.join(" ");
  }
  return directives;
}

function nonceOf(header: string): string {
  const match = header.match(/'nonce-([^']+)'/);
  expect(match, "script-src carries a nonce").not.toBeNull();
  return match![1];
}

function cspHeaderOf(response: { headers(): Record<string, string> }): string {
  const header = response.headers()["content-security-policy"];
  expect(header, "the CSP header is present").toBeTruthy();
  return header!;
}

test.describe("production CSP (SPEC-FE §10)", () => {
  for (const route of ["/", "/replay/x", "/api/verdict"]) {
    test(`the §10 policy with a nonce rides on ${route}`, async ({ request }) => {
      const response = await request.get(route);
      const header = cspHeaderOf(response);
      const nonce = nonceOf(header);
      expect(nonce).not.toEqual("");
      const expected = { ...EXPECTED_DIRECTIVES };
      expected["script-src"] = expected["script-src"]!.replace("{nonce}", nonce);
      expect(parseCsp(header)).toEqual(expected);
    });
  }

  test("consecutive requests rotate the nonce", async ({ request }) => {
    const first = nonceOf(cspHeaderOf(await request.get("/")));
    const second = nonceOf(cspHeaderOf(await request.get("/")));
    expect(second).not.toEqual(first);
  });
});
