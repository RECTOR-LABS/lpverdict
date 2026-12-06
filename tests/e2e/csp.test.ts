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
 * representative routes (a page, a stored-receipt page, a route handler),
 * nonce rotation between consecutive requests, and — on the dynamic
 * stored-receipt page — the nonce reaching Next's SSR output (every script
 * tag carries the response's own nonce, verified for the middleware →
 * renderer forwarding). The static prerendered routes (`/`, `/legend`) are
 * asserted at HEADER level only: a build-time HTML artifact cannot embed a
 * per-request nonce, so their inline bootstrap scripts stay unnonced under
 * `strict-dynamic` (Chromium shows CSP violations there — see the task
 * report). Making those two routes render per-request is a page-owner
 * decision, not a middleware property.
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

  test("the nonce reaches Next's SSR output on the dynamic `/replay/x`", async ({ request }) => {
    const response = await request.get("/replay/x");
    const header = cspHeaderOf(response);
    const nonce = nonceOf(header);
    const body = await response.text();
    // The middleware → renderer forwarding, verified: every script tag — the
    // inline flight-data bootstrap scripts included — carries the response's
    // own nonce, so hydration is authorized under 'strict-dynamic'.
    expect(body).toContain(`nonce="${nonce}"`);
    for (const match of body.matchAll(/<script([^>]*)>/g)) {
      const tag = match[1];
      if (!tag.includes("src=")) expect(tag, "inline script carries the nonce").toContain(`nonce="${nonce}"`);
    }
  });

  test("consecutive requests rotate the nonce", async ({ request }) => {
    const first = nonceOf(cspHeaderOf(await request.get("/")));
    const second = nonceOf(cspHeaderOf(await request.get("/")));
    expect(second).not.toEqual(first);
  });
});
