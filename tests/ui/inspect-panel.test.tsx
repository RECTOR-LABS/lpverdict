import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { CommandPalette } from "@/components/layout/command-palette";
import { PipelineView } from "@/components/pipeline/pipeline-view";
import { InspectPanel } from "@/components/inspect/inspect-panel";
import { parseInspectReceipt, parseVerdictReceipt, type VerdictReceipt } from "@/schema/receipt";

import { makeReceipt } from "./helpers/receipt";

/**
 * The inspection panel and the managed shortcut registry (SPEC-FE §1, §6.3,
 * §9): the panel fires the one-per-run simulation exactly once, renders the
 * receipt or the typed 409 rejection inline (never toast-only), honors the
 * Task 54 freshness rule, and the registry's `/` binding opens the command
 * palette whose rows fire the same bindings the keys do.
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

/** Minimal Response stub — the panel reads ok/status/json only. */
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

const inspectExit = parseInspectReceipt(
  JSON.parse(
    readFileSync(path.join(fixtureDir, "receipts", "inspect-exit-receipt.json"), "utf8"),
  ),
);

/** makeReceipt's freshness window sits in the past against a real clock; fresh cases pin one ahead. */
const freshReceipt: VerdictReceipt = makeReceipt({ freshUntilUtc: "2099-01-01T00:01:30.000Z" });
const exitTargetReceipt: VerdictReceipt = makeReceipt({
  freshUntilUtc: "2099-01-01T00:01:30.000Z",
  selectedAction: "WAIT",
  outcome: "WAIT",
  inspectTarget: "EXIT",
});

/** The palette tests render the full run view: the robust fixture carries the core cells the arm legend needs. */
const populatedReceipt: VerdictReceipt = {
  ...parseVerdictReceipt(
    JSON.parse(
      readFileSync(path.join(fixtureDir, "receipts", "robust-rebalance-receipt.json"), "utf8"),
    ),
  ),
  freshUntilUtc: "2099-01-01T00:01:30.000Z",
};

function composed(receipt: VerdictReceipt) {
  return (
    <>
      <PipelineView
        state={{ phase: "verdict", receipt }}
        replay={false}
        onRerun={() => {}}
        onReset={() => {}}
      />
      <CommandPalette />
    </>
  );
}

/** jsdom ships neither: Radix's layers need ResizeObserver, reveals need scrollIntoView. */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const originalResizeObserver = globalThis.ResizeObserver;

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  if (originalResizeObserver === undefined) {
    globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  }
});

afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("inspection panel (SPEC-FE §6.3, §9)", () => {
  it("carries the verbatim disclaimer and the INSPECT_EXIT label before anything fires", () => {
    render(<InspectPanel receipt={exitTargetReceipt} />);
    expect(
      screen.getByText(
        "Simulated only. Nothing was sent on-chain. Inspection does not prove execution, landing, or profitability.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("inspection only: not a recommendation")).toBeInTheDocument();
  });

  it("renders the inspect-exit receipt with its fields and the INSPECT_EXIT label", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(stubResponse(inspectExit));
    render(<InspectPanel receipt={exitTargetReceipt} />);

    fireEvent.click(screen.getByRole("button", { name: "Inspect EXIT" }));

    expect(await screen.findByText("Program log: decrease_liquidity")).toBeInTheDocument();
    expect(screen.getByText("48,135")).toBeInTheDocument();
    expect(screen.getByText("5,000 lamports")).toBeInTheDocument();
    expect(screen.getByText("-4,038,000,000,000,000")).toBeInTheDocument();
    expect(screen.getByText("765")).toBeInTheDocument();
    expect(screen.getByText(inspectExit.inspectReceiptHash)).toBeInTheDocument();
    expect(screen.getByText("inspection only: not a recommendation")).toBeInTheDocument();
    // the one POST carried the snapshot id and the server-selected target
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, request] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/api/inspect");
    expect((request as RequestInit).method).toBe("POST");
    expect(JSON.parse((request as RequestInit).body as string)).toEqual({
      snapshotId: exitTargetReceipt.snapshotId,
      action: "EXIT",
    });
  });

  it("carries the run's scenario as the query so a fixture-mode inspection re-reads the run's world", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(stubResponse(inspectExit));
    render(<InspectPanel receipt={exitTargetReceipt} scenario="robust-rebalance" />);

    fireEvent.click(screen.getByRole("button", { name: "Inspect EXIT" }));

    expect(await screen.findByText("Program log: decrease_liquidity")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, request] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/api/inspect?scenario=robust-rebalance");
    expect(JSON.parse((request as RequestInit).body as string)).toEqual({
      snapshotId: exitTargetReceipt.snapshotId,
      action: "EXIT",
    });
  });

  it("renders empty tokenDeltas as the getFeeForMessage evidence note, never zeros", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(stubResponse({ ...inspectExit, tokenDeltas: [] }));
    render(<InspectPanel receipt={exitTargetReceipt} />);

    fireEvent.click(screen.getByRole("button", { name: "Inspect EXIT" }));

    expect(
      await screen.findByText("log evidence unavailable: fee derived from getFeeForMessage"),
    ).toBeInTheDocument();
  });

  it("fires exactly once per run: after the receipt returns the control is spent and re-firing dispatches nothing", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(stubResponse(inspectExit));
    render(<InspectPanel receipt={exitTargetReceipt} />);

    fireEvent.click(screen.getByRole("button", { name: "Inspect EXIT" }));
    await screen.findByText("765");
    expect(fetch).toHaveBeenCalledTimes(1);

    const spent = screen.getByRole("button", { name: /inspect/i });
    expect(spent).toBeDisabled();
    fireEvent.click(spent);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText("inspection spent: one simulation per run")).toBeInTheDocument();
  });

  it("renders the 409 typed rejection inline, never toast-only", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      stubResponse({ code: "INSPECT_ALREADY_RUN", snapshotId: freshReceipt.snapshotId }, { status: 409 }),
    );
    render(<InspectPanel receipt={freshReceipt} />);

    fireEvent.click(screen.getByRole("button", { name: "Inspect REBALANCE" }));

    const code = await screen.findByText("INSPECT_ALREADY_RUN");
    expect(code.closest('[data-slot="inspect-rejected"]')).not.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    // the rejection spends the run's one inspection too: no re-fire
    fireEvent.click(screen.getByRole("button", { name: /inspect/i }));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("renders a typed inspection failure inline as evidence, and the budget is spent", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      stubResponse({
        code: "STALE_SOURCE",
        measured: "120",
        threshold: "90",
        next: "Re-run the position for a fresh snapshot.",
      }),
    );
    render(<InspectPanel receipt={freshReceipt} />);

    fireEvent.click(screen.getByRole("button", { name: "Inspect REBALANCE" }));

    expect(await screen.findByText("STALE_SOURCE")).toBeInTheDocument();
    expect(screen.getByText("measured 120 vs threshold 90")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /inspect/i }));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("disables the inspect control with the expired note when the receipt is stale", () => {
    render(<InspectPanel receipt={makeReceipt({ freshUntilUtc: "2020-01-01T00:00:00.000Z" })} />);

    const fire = screen.getByRole("button", { name: "Inspect REBALANCE" });
    expect(fire).toBeDisabled();
    expect(screen.getByText("verdict expired: re-verify")).toBeInTheDocument();
    fireEvent.click(fire);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("renders a request the server never received as retryable, without spending the run", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("network down"));
    vi.mocked(fetch).mockResolvedValueOnce(stubResponse(inspectExit));
    render(<InspectPanel receipt={exitTargetReceipt} />);

    fireEvent.click(screen.getByRole("button", { name: "Inspect EXIT" }));
    expect(await screen.findByText("The inspection request could not be delivered.")).toBeInTheDocument();

    // a request the server never saw did not spend the one-per-run budget
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(await screen.findByText("765")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("shortcut registry and command palette (SPEC-FE §1)", () => {
  it("pressing / opens the command palette and its action rows fire the registered bindings", async () => {
    render(composed(populatedReceipt));

    fireEvent.keyDown(document, { key: "/" });
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Reveal inspect")).toBeInTheDocument();
    expect(within(dialog).getByText("Open legend")).toBeInTheDocument();
    expect(within(dialog).getByText("Open evidence")).toBeInTheDocument();

    // a palette row fires the same binding its key does: the WAIT arm toggles off
    fireEvent.click(within(dialog).getByRole("option", { name: /toggle wait arm/i }));
    expect(screen.getByRole("button", { name: "WAIT" })).toHaveAttribute("aria-pressed", "false");
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("digits toggle the arms through the registry, typing in an input is ignored, and i reveals the panel", () => {
    render(composed(populatedReceipt));

    fireEvent.keyDown(document, { key: "1" });
    expect(screen.getByRole("button", { name: "WAIT" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.keyDown(document, { key: "1" });
    expect(screen.getByRole("button", { name: "WAIT" })).toHaveAttribute("aria-pressed", "true");

    // typing inside an input (the open palette's search field) never fires bindings
    fireEvent.keyDown(document, { key: "/" });
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "1" });
    // the open dialog aria-hides the page, so the query allows hidden
    expect(screen.getByRole("button", { name: "WAIT", hidden: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyDown(document, { key: "i" });
    expect(screen.getByRole("button", { name: "Inspect EXIT" })).toHaveFocus();
  });

  it("frames the inspection mutation with sonner loading and success", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(stubResponse(inspectExit));
    render(<InspectPanel receipt={exitTargetReceipt} />);

    fireEvent.click(screen.getByRole("button", { name: "Inspect EXIT" }));
    await screen.findByText("765");

    expect(toastMock.loading).toHaveBeenCalled();
    expect(toastMock.dismiss).toHaveBeenCalledWith("toast-id");
    expect(toastMock.success).toHaveBeenCalled();
  });
});
