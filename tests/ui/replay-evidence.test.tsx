import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import EvidencePage from "@/app/evidence/[snapshotId]/page";
import ReplayPage from "@/app/replay/[snapshotId]/page";
import { parseVerdictReceipt, type VerdictReceipt } from "@/schema/receipt";

import { makeReceipt } from "./helpers/receipt";

/**
 * Screens 9–10 (SPEC-UIUX §4, Task 54): the replay page renders the stored
 * receipt under the hash-stability banner with the ADR-12.3 verdict-expired
 * honesty pattern; the evidence page renders the recorded provenance with
 * no credential material. Both pages server-render by fetching this app's
 * own Task 39 routes, so every test stubs that fetch and parses the
 * committed fixture through the shared zod schema — a schema drift fails
 * loudly here.
 */

const fixtureDir = process.env.LPVERDICT_FIXTURE_DIR!;

const replayReceipt: VerdictReceipt = parseVerdictReceipt(
  JSON.parse(readFileSync(path.join(fixtureDir, "receipts", "replay-receipt.json"), "utf8")),
);

const REPLAY_ID = replayReceipt.snapshotId;

vi.mock("next/headers", () => ({
  // The pages resolve their self-fetch base from the request headers; the
  // stub pins a fixture host so fetch assertions match on pathname alone.
  headers: async () => ({ get: (name: string) => (name === "host" ? "fixture.test" : null) }),
}));

function okResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function statusResponse(status: number): Response {
  return { ok: false, status, json: async () => ({ error: "stub" }) } as unknown as Response;
}

/** Routes the pages' self-fetches by pathname onto per-path stub specs. */
function stubFetchByPath(paths: Record<string, { status?: number; body?: unknown }>): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const spec = paths[new URL(String(input)).pathname];
      if (spec === undefined) throw new TypeError(`unexpected fetch: ${String(input)}`);
      return spec.status === undefined || spec.status === 200
        ? okResponse(spec.body)
        : statusResponse(spec.status);
    }),
  );
}

function verdictBody(receipt: VerdictReceipt): unknown {
  return { class: "receipt", receipt };
}

async function renderReplay(snapshotId: string) {
  return render(await ReplayPage({ params: Promise.resolve({ snapshotId }) }));
}

async function renderEvidence(snapshotId: string) {
  return render(await EvidencePage({ params: Promise.resolve({ snapshotId }) }));
}

/** One hour ahead of the test clock — a receipt still inside its 90s-freshness envelope. */
const FRESH_UNTIL = new Date(Date.now() + 3_600_000).toISOString();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
});

describe("replay page (SPEC-UIUX §4 screen 9)", () => {
  it("renders replay-receipt.json under the replay banner with both hashes and the model version verbatim", async () => {
    stubFetchByPath({ [`/api/verdict/${REPLAY_ID}`]: { body: verdictBody(replayReceipt) } });
    const { container } = await renderReplay(REPLAY_ID);

    expect(container.querySelector('[data-slot="replay-banner"]')).not.toBeNull();
    expect(screen.getByText(/Replay: the stored receipt for/)).toBeInTheDocument();
    // Unchanged hashes displayed verbatim: full strings, never truncated.
    // (Scoped to the identity block — the hero's provenance line repeats them.)
    const identity = screen.getByLabelText("Receipt identity");
    expect(within(identity).getByText(replayReceipt.evaluationHash)).toBeInTheDocument();
    expect(within(identity).getByText(replayReceipt.verdictHash)).toBeInTheDocument();
    expect(within(identity).getByText(replayReceipt.modelVersion)).toBeInTheDocument();
    // The verdict surface (Tasks 51–52) mounts in replay mode.
    expect(screen.getByLabelText("Verdict outcome")).toBeInTheDocument();
    expect(screen.getByLabelText("Comparison")).toBeInTheDocument();
  });

  it("renders the expired honesty state for a past freshUntilUtc and disables the inspect follow-on", async () => {
    // makeReceipt's base freshUntilUtc is already in the past.
    stubFetchByPath({
      [`/api/verdict/${REPLAY_ID}`]: { body: verdictBody(makeReceipt({ snapshotId: REPLAY_ID })) },
    });
    const { container } = await renderReplay(REPLAY_ID);

    expect(screen.getByText("verdict expired: re-verify")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="verdict-expired"]')).not.toBeNull();
    const inspect = container.querySelector('[data-slot="follow-on-inspect"]');
    expect(inspect).toHaveAttribute("aria-disabled", "true");
    expect(inspect?.tagName).toBe("SPAN");
    expect(screen.getByRole("link", { name: "Re-run" })).toHaveAttribute("href", "/run");
  });

  it("fails closed into the expired state when freshUntilUtc is not parseable", async () => {
    // The receipt schema pins freshUntilUtc only as a string, so a
    // schema-valid receipt can carry a value Date.parse rejects; the page
    // must treat an undecidable freshness claim as stale, never fresh.
    stubFetchByPath({
      [`/api/verdict/${REPLAY_ID}`]: {
        body: verdictBody(makeReceipt({ snapshotId: REPLAY_ID, freshUntilUtc: "not-a-timestamp" })),
      },
    });
    const { container } = await renderReplay(REPLAY_ID);

    expect(screen.getByText("verdict expired: re-verify")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="follow-on-inspect"]')).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("renders a fresh receipt as normal replay: no expired state and an enabled inspect follow-on", async () => {
    const fresh = makeReceipt({ snapshotId: REPLAY_ID, freshUntilUtc: FRESH_UNTIL });
    stubFetchByPath({ [`/api/verdict/${REPLAY_ID}`]: { body: verdictBody(fresh) } });
    const { container } = await renderReplay(REPLAY_ID);

    expect(container.querySelector('[data-slot="verdict-expired"]')).toBeNull();
    expect(screen.queryByText(/verdict expired/)).not.toBeInTheDocument();
    const inspect = screen.getByRole("link", { name: "Inspect this verdict" });
    expect(inspect).toHaveAttribute("href", `/run/${REPLAY_ID}`);
    expect(inspect).not.toHaveAttribute("aria-disabled");
  });

  it("renders RECEIPT_INVALID for a payload that fails the receipt schema — never a partial page", async () => {
    stubFetchByPath({
      [`/api/verdict/${REPLAY_ID}`]: { body: { class: "receipt", receipt: { snapshotId: REPLAY_ID } } },
    });
    const { container } = await renderReplay(REPLAY_ID);

    expect(screen.getByText("RECEIPT_INVALID")).toBeInTheDocument();
    expect(screen.queryByLabelText("Verdict outcome")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Comparison")).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot="replay-banner"]')).toBeNull();
  });

  it("renders the not-found state for an unknown snapshot id", async () => {
    stubFetchByPath({ [`/api/verdict/${REPLAY_ID}`]: { status: 404 } });
    await renderReplay(REPLAY_ID);
    expect(screen.getByText(/No stored receipt/)).toBeInTheDocument();
  });
});

describe("evidence page (SPEC-UIUX §4 screen 10)", () => {
  /** Stubs both Task 39 routes the page consumes, defaulting to the fixture pair. */
  function stubEvidence(receipt: VerdictReceipt = replayReceipt, manifest: unknown = replayReceipt.manifest): void {
    stubFetchByPath({
      [`/api/evidence/${REPLAY_ID}`]: { body: manifest },
      [`/api/verdict/${REPLAY_ID}`]: { body: verdictBody(receipt) },
    });
  }

  it("renders the endpoint ledger rows and the attribution block with the excluded components", async () => {
    stubEvidence();
    await renderEvidence(REPLAY_ID);

    // Endpoint ledger rows: the two discovery pages share one endpoint path,
    // and each pool's day-OHLCV row carries the same param set.
    expect(screen.getAllByText("onchain/networks/solana/dexes/orca/pools")).toHaveLength(2);
    expect(
      screen.getAllByText(
        "aggregate=1 before_timestamp=1796515200 currency=usd include_empty_intervals=true limit=8",
      ),
    ).toHaveLength(2);
    expect(screen.getAllByText(/fetched 2026-12-06T01:00:01/).length).toBeGreaterThan(40);
    // RPC context slots, including the slot-less reads recorded as null.
    expect(screen.getByText("getTokenLargestAccounts")).toBeInTheDocument();
    expect(screen.getAllByText("200").length).toBeGreaterThan(0);
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    // Quota start/end pair.
    expect(screen.getByText("499,000 → 499,000 remaining")).toBeInTheDocument();
    // The receipt's excluded components, verbatim.
    expect(screen.getByText("MEV not captured by LVR")).toBeInTheDocument();
    expect(screen.getByText(/Original-deposit HODL/)).toBeInTheDocument();
    // Attribution metadata.
    expect(screen.getByRole("link", { name: /CoinGecko API/ })).toBeInTheDocument();
  });

  it("renders RECEIPT_INVALID when the manifest fails its schema — never a partial ledger", async () => {
    stubEvidence(replayReceipt, { endpoints: "not-a-list" });
    await renderEvidence(REPLAY_ID);

    expect(screen.getByText("RECEIPT_INVALID")).toBeInTheDocument();
    expect(screen.queryByLabelText("Endpoint ledger")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("RPC reads")).not.toBeInTheDocument();
  });

  it("renders the not-found state when either consumed route 404s", async () => {
    stubFetchByPath({
      [`/api/evidence/${REPLAY_ID}`]: { body: replayReceipt.manifest },
      [`/api/verdict/${REPLAY_ID}`]: { status: 404 },
    });
    await renderEvidence(REPLAY_ID);
    expect(screen.getByText(/No stored receipt/)).toBeInTheDocument();
  });

  it("carries no credential material in the rendered output of either page", async () => {
    stubEvidence(makeReceipt());
    const evidence = await renderEvidence(REPLAY_ID);
    expect(evidence.container.innerHTML).not.toMatch(/TURSO_|COINGECKO_/i);
    cleanup();

    stubFetchByPath({ [`/api/verdict/${REPLAY_ID}`]: { body: verdictBody(makeReceipt()) } });
    const replay = await renderReplay(REPLAY_ID);
    expect(replay.container.innerHTML).not.toMatch(/TURSO_|COINGECKO_/i);
  });

  it("sends the Vercel protection-bypass header only when the automation bypass secret is provisioned", async () => {
    // Under Vercel Authentication the edge challenges the cookie-less
    // self-fetch; the platform's sanctioned bypass secret rides along only
    // when provisioned, and an empty value counts as unset (repo env rule).
    stubFetchByPath({
      [`/api/verdict/${REPLAY_ID}`]: { body: verdictBody(makeReceipt({ snapshotId: REPLAY_ID, freshUntilUtc: FRESH_UNTIL })) },
    });

    const bypassHeader = (call: number): string | undefined => {
      const [, init] = vi.mocked(fetch).mock.calls[call] as [RequestInfo, RequestInit];
      return (init.headers as Record<string, string>)["x-vercel-protection-bypass"];
    };

    // Absent: zero behavior change — no bypass header on the self-fetch.
    await renderReplay(REPLAY_ID);
    expect(bypassHeader(0)).toBeUndefined();
    expect((vi.mocked(fetch).mock.calls[0] as [RequestInfo, RequestInit])[1].headers).toHaveProperty("accept");
    cleanup();

    // Empty string is unset.
    process.env.VERCEL_AUTOMATION_BYPASS_SECRET = "";
    await renderReplay(REPLAY_ID);
    expect(bypassHeader(1)).toBeUndefined();
    cleanup();

    // Provisioned: the bypass header carries the secret verbatim.
    process.env.VERCEL_AUTOMATION_BYPASS_SECRET = "test-bypass-secret";
    await renderReplay(REPLAY_ID);
    expect(bypassHeader(2)).toBe("test-bypass-secret");
  });
});
