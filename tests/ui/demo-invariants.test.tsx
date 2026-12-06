import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { PipelineView } from "@/components/pipeline/pipeline-view";
import { parseVerdictReceipt, type VerdictReceipt } from "@/schema/receipt";

import { makeReceipt } from "./helpers/receipt";

/**
 * The demo-build invariants (SPEC-FE §9) as tests: the request-EXIT control
 * exists only when NEXT_PUBLIC_ENABLE_REQUEST_EXIT === "1" (absent from the
 * tree otherwise, never merely disabled); when present it arms through a
 * sonner undo-toast with an explicit Undo button plus document-level
 * Cmd/Ctrl+Z, and the armed step records only after the toast lifetime;
 * CoinGecko attribution renders beside every CoinGecko-derived region
 * (§9.3): pool identity, OHLCV chart, scenario cells, anomaly diagnostics,
 * token risk context.
 */

const toastMock = vi.hoisted(() => {
  const fn = Object.assign(vi.fn(() => 1), {
    loading: vi.fn(() => "toast-id"),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
    promise: vi.fn(),
  });
  return fn;
});
vi.mock("sonner", () => ({ toast: toastMock }));

function stubResponse(body: unknown, init: { status?: number } = {}): Response {
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
  } as unknown as Response;
}

const fixtureDir = process.env.LPVERDICT_FIXTURE_DIR!;
const populated = parseVerdictReceipt(
  JSON.parse(
    readFileSync(path.join(fixtureDir, "receipts", "robust-rebalance-receipt.json"), "utf8"),
  ),
);

const freshReceipt: VerdictReceipt = makeReceipt({
  freshUntilUtc: "2099-01-01T00:01:30.000Z",
  tokenRisk: { address: populated.inputs.pool.mints.a.address, holderContext: "Top holders hold 12%." },
});

/** The attribution test renders every CG-derived region populated: the robust fixture carries the full series and core cells. */
const attributionReceipt: VerdictReceipt = {
  ...populated,
  freshUntilUtc: "2099-01-01T00:01:30.000Z",
  tokenRisk: freshReceipt.tokenRisk,
};

const requestExitReceipt = {
  snapshotId: freshReceipt.snapshotId,
  requestExitReceiptHash: "cc".repeat(32),
  createdAtUtc: "2026-12-07T00:00:00.000Z",
};

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function composed(receipt: VerdictReceipt) {
  return (
    <PipelineView
      state={{ phase: "verdict", receipt }}
      replay={false}
      onRerun={() => {}}
      onReset={() => {}}
    />
  );
}

describe("demo build invariants (SPEC-FE §9)", () => {
  describe("request-EXIT is a flag-gated non-demo flow", () => {
    it("is absent from the tree entirely when NEXT_PUBLIC_ENABLE_REQUEST_EXIT is unset", () => {
      vi.stubEnv("NEXT_PUBLIC_ENABLE_REQUEST_EXIT", "");
      render(composed(freshReceipt));

      expect(screen.queryByText(/request exit/i)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /confirm request/i })).not.toBeInTheDocument();
      expect(document.querySelector('[data-slot="request-exit"]')).toBeNull();
    });

    it("exists with the flag set and arms through the undo-toast wiring", async () => {
      vi.stubEnv("NEXT_PUBLIC_ENABLE_REQUEST_EXIT", "1");
      vi.useFakeTimers();
      render(composed(freshReceipt));

      fireEvent.click(screen.getByRole("button", { name: "Request EXIT" }));
      // the explicit confirmation step gates the arm
      fireEvent.click(screen.getByRole("button", { name: "Confirm request" }));

      // sonner undo-toast with an explicit Undo button; the toast lifetime
      // is the only window in which the armed step is reversible.
      expect(toastMock).toHaveBeenCalledWith(
        expect.stringMatching(/exit request/i),
        expect.objectContaining({
          duration: expect.any(Number),
          action: expect.objectContaining({ label: "Undo" }),
        }),
      );

      // document-level Cmd/Ctrl+Z undoes the armed request: nothing is sent
      fireEvent.keyDown(document, { key: "z", ctrlKey: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(fetch).not.toHaveBeenCalled();

      // the undo returned the control to its pre-request state
      expect(screen.getByRole("button", { name: "Request EXIT" })).toBeInTheDocument();
      expect(toastMock.info).toHaveBeenCalled();
    });

    it("records the request after the undo-toast lifetime when not undone, and renders its receipt", async () => {
      vi.stubEnv("NEXT_PUBLIC_ENABLE_REQUEST_EXIT", "1");
      vi.useFakeTimers();
      vi.mocked(fetch).mockResolvedValueOnce(stubResponse(requestExitReceipt));
      render(composed(freshReceipt));

      fireEvent.click(screen.getByRole("button", { name: "Request EXIT" }));
      fireEvent.click(screen.getByRole("button", { name: "Confirm request" }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      vi.useRealTimers();

      expect(fetch).toHaveBeenCalledTimes(1);
      const [url, request] = vi.mocked(fetch).mock.calls[0];
      expect(url).toBe("/api/request-exit");
      expect((request as RequestInit).method).toBe("POST");
      expect(JSON.parse((request as RequestInit).body as string)).toEqual({
        snapshotId: freshReceipt.snapshotId,
      });
      expect(await screen.findByText(requestExitReceipt.requestExitReceiptHash)).toBeInTheDocument();
      // the receipt states it changed no verdict hash
      const requestExit = screen.getByLabelText("Request EXIT");
      expect(within(requestExit).getByText(requestExitReceipt.requestExitReceiptHash)).toBeInTheDocument();
      expect(within(requestExit).getByText(freshReceipt.verdictHash)).toBeInTheDocument();
      expect(toastMock.success).toHaveBeenCalled();
    });
  });

  describe("attribution beside every CoinGecko-derived dataset (§9.3)", () => {
    it("renders CgAttribution in pool identity, OHLCV chart, scenario cells, anomaly diagnostics and token risk context", () => {
      render(composed(attributionReceipt));

      for (const region of [
        "Pool identity",
        "Price and TIR chart",
        "Core scenario cells",
        "Anomaly sample provenance",
        "Token risk context",
      ]) {
        const link = within(screen.getByLabelText(region)).getByRole("link", { name: "CoinGecko API" });
        expect(link).toHaveAttribute("href", "https://www.coingecko.com/en/api/");
      }
    });
  });

  describe("inspect fires exactly once per run (§9.2)", () => {
    it("the spent control stays disabled after the receipt returns", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        stubResponse({
          snapshotId: freshReceipt.snapshotId,
          action: "REBALANCE",
          slot: 42,
          logs: ["Program log: success"],
          unitsConsumed: 100,
          feeLamports: "5000",
          tokenDeltas: [],
          inspectReceiptHash: "dd".repeat(32),
        }),
      );
      render(composed(freshReceipt));

      fireEvent.click(screen.getByRole("button", { name: "Inspect REBALANCE" }));
      expect(await screen.findByText("42")).toBeInTheDocument();

      const spent = screen.getAllByRole("button", { name: /inspect/i });
      for (const button of spent) expect(button).toBeDisabled();
      fireEvent.click(spent[0]);
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });
});
