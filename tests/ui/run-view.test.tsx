import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { RunView } from "@/components/pipeline/run-view";

import { makeReceipt } from "./helpers/receipt";

/** Minimal Response stub — the run view reads ok/status/Retry-After/json only. */
function stubResponse(
  body: unknown,
  init: { status?: number; retryAfter?: string } = {},
): Response {
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "retry-after" ? (init.retryAfter ?? null) : null,
    },
    json: async () => body,
  } as unknown as Response;
}

const receiptResponse = { class: "receipt", receipt: makeReceipt() };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("run view (SPEC-FE §2–§5)", () => {
  it("posts the demo body for ?demo=1 and renders the manifest breadcrumbs from the receipt", async () => {
    vi.mocked(fetch).mockResolvedValue(stubResponse(receiptResponse));

    const { container } = render(<RunView demo />);

    // The single blocking POST carries the demo flag.
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
      const [url, request] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("/api/verdict");
      expect((request as RequestInit).method).toBe("POST");
      expect(JSON.parse((request as RequestInit).body as string)).toEqual({ demo: true });
    });

    // After the receipt: the manifest breadcrumb slot number is on screen.
    expect(await screen.findByText("12345")).toBeInTheDocument();
    expect(screen.getByText("getAccountInfo")).toBeInTheDocument();
    // No verdict-placeholder section fabricates data; placeholders are labeled.
    expect(screen.getByText("Current economics")).toBeInTheDocument();
    expect(screen.getByText("Scenario economics")).toBeInTheDocument();
    // Task 52 mounts the comparison section in place of its placeholder.
    expect(screen.getByLabelText("Comparison")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="placeholder-comparison"]')).toBeNull();
    // Task 55 mounts the inspection panel in place of its placeholder; the
    // request-EXIT flow is absent from the tree with the flag unset.
    expect(container.querySelector('[data-slot="placeholder-inspection"]')).toBeNull();
    expect(container.querySelector('[data-slot="inspect-panel"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="request-exit"]')).toBeNull();
  });

  it("fetches GET /api/verdict/{snapshotId} in replay mode and renders the stored receipt", async () => {
    vi.mocked(fetch).mockResolvedValue(stubResponse(receiptResponse));

    render(<RunView snapshotId="snap-1" />);

    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledWith("/api/verdict/snap-1", expect.anything());
    });
    expect(await screen.findByText("12345")).toBeInTheDocument();
    // The replay provenance is named, never disguised as a fresh run.
    expect(screen.getByText(/replay/i)).toBeInTheDocument();
  });

  it("renders the transport panel with a retry control honoring Retry-After on a 500", async () => {
    vi.mocked(fetch).mockResolvedValue(
      stubResponse({ error: "internal_error" }, { status: 500, retryAfter: "30" }),
    );

    const { unmount } = render(<RunView demo />);

    const retry = await screen.findByRole("button", { name: /retry/i });
    expect(screen.getByText(/transport/i)).toBeInTheDocument();
    expect(retry).toBeDisabled(); // The server's Retry-After is being honored.
    expect(screen.getByText(/Retry available in 30s/)).toBeInTheDocument();
    unmount();

    // Without Retry-After the retry is available immediately.
    vi.mocked(fetch).mockResolvedValue(stubResponse({ error: "internal_error" }, { status: 500 }));
    render(<RunView demo />);
    expect(await screen.findByRole("button", { name: /retry/i })).toBeEnabled();
  });

  it("re-runs the same input carrying the chosen overrides", async () => {
    vi.mocked(fetch).mockResolvedValue(stubResponse(receiptResponse));

    render(<RunView demo />);

    await screen.findByText("Current economics");
    expect(fetch).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("Volume quantile"), { target: { value: "0.75" } });
    fireEvent.change(screen.getByLabelText("Cost level"), { target: { value: "high" } });
    fireEvent.click(screen.getByRole("button", { name: /re-run/i }));

    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(2);
      const [, second] = vi.mocked(fetch).mock.calls[1];
      expect(JSON.parse((second as RequestInit).body as string)).toEqual({
        demo: true,
        overrides: { volumeQ: "0.75", costLevel: "high" },
      });
    });
  });

  it("renders a run started from the replay view's input stage as a fresh run", async () => {
    vi.mocked(fetch).mockResolvedValue(stubResponse(receiptResponse));

    const { container } = render(<RunView snapshotId="snap-1" />);
    await screen.findByText("12345");
    expect(container.querySelector('[data-slot="replay-banner"]')).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /start a new run/i }));
    fireEvent.click(screen.getByRole("button", { name: /deterministic demo candidate/i }));

    await screen.findByText("12345");
    // The fresh POST must not inherit the replay provenance: banner off,
    // re-run controls back on.
    expect(container.querySelector('[data-slot="replay-banner"]')).toBeNull();
    expect(screen.getByLabelText("Volume quantile")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    const [secondUrl, secondRequest] = vi.mocked(fetch).mock.calls[1];
    expect(secondUrl).toBe("/api/verdict");
    expect((secondRequest as RequestInit).method).toBe("POST");
  });

  it("shows the bounded stage skeleton while the run is in flight", async () => {
    vi.mocked(fetch).mockReturnValue(new Promise<Response>(() => {}));

    render(<RunView demo />);

    expect(await screen.findByText(/90s/)).toBeInTheDocument();
    // The pipeline's own stage order, not a spinner-only dead end.
    expect(screen.getByText("snapshot")).toBeInTheDocument();
    expect(screen.getByText("economics")).toBeInTheDocument();
  });

  it("keeps every manifest rpc read visible when same-pass reads share method and slot", async () => {
    const receipt = makeReceipt({
      manifest: {
        ...makeReceipt().manifest,
        rpcReads: [
          { method: "getAccountInfo", contextSlot: 12345, fetchedAtUtc: "2026-12-05T00:00:01.000Z" },
          { method: "getAccountInfo", contextSlot: 12345, fetchedAtUtc: "2026-12-05T00:00:02.000Z" },
        ],
      },
    });
    vi.mocked(fetch).mockResolvedValue(stubResponse({ class: "receipt", receipt }));

    render(<RunView demo />);

    // Same method + contextSlot must not collide on the list key and drop
    // the second read; the fetch timestamp separates same-pass reads.
    expect(await screen.findByText("2026-12-05T00:00:01.000Z")).toBeInTheDocument();
    expect(screen.getByText("2026-12-05T00:00:02.000Z")).toBeInTheDocument();
  });

  it("gives a non-retryable transport error a path back to input", async () => {
    vi.mocked(fetch).mockResolvedValue(
      stubResponse({ error: "bad_request" }, { status: 400 }),
    );

    render(<RunView demo />);

    // The 4xx offers no retry (a re-send cannot succeed), but it is not a
    // dead end: a new run can be started from the input stage.
    expect(
      await screen.findByText(/rejected before the pipeline ran/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /start a new run/i }));
    expect(screen.getByLabelText("Position mint")).toBeInTheDocument();
    expect(screen.queryByText(/rejected before the pipeline ran/i)).not.toBeInTheDocument();
  });
});
