import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { ImportRejectionScreen } from "@/components/failures/import-rejection-screen";
import { TerminalFailureScreen } from "@/components/failures/terminal-failure-screen";
import { RunView } from "@/components/pipeline/run-view";
import {
  ImportRejectionReason,
  TerminalFailureCode,
  parseTypedFailure,
  type ImportRejectionReason as RejectionReason,
  type TerminalFailureCode as FailureCode,
} from "@/schema/receipt";

/**
 * The failure screens (Task 47, SPEC-UIUX §4 screens 2 and 4, SPEC-FE §5.1–5.2):
 * every class-(i) rejection reason and every class-(ii) terminal failure code
 * renders its own screen from the committed fixtures, parsed by the shared
 * zod schemas. The internal snapshot-loop states never render as screens.
 */

const RECEIPTS_DIR = path.resolve(import.meta.dirname, "../../fixtures/receipts");

/** §5.2: internal loop states have no screen — the pipeline shows loop progress. */
const INTERNAL_LOOP_STATES = ["STALE_RPC_RETRY", "SNAPSHOT_CHANGED"] as const;

function readRejection(reason: RejectionReason): { reason: RejectionReason } {
  const file = path.join(RECEIPTS_DIR, "import-rejections", `${reason}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as { reason: RejectionReason };
}

function readFailure(code: FailureCode) {
  const file = path.join(RECEIPTS_DIR, "typed-failures", `${code}.json`);
  return parseTypedFailure(JSON.parse(readFileSync(file, "utf8")));
}

/** No screen of this class ever names an internal loop state. */
function expectNoInternalLoopStates() {
  const text = document.body.textContent ?? "";
  for (const internal of INTERNAL_LOOP_STATES) {
    expect(text, internal).not.toContain(internal);
  }
}

/** Minimal Response stub — the run view reads ok/status/json only here. */
function stubResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => body,
  } as unknown as Response;
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("import rejection screens (taxonomy class i)", () => {
  it.each(ImportRejectionReason.options.map((reason) => [reason] as const))(
    "%s renders its own screen from the fixture",
    (reason) => {
      render(
        <ImportRejectionScreen reason={readRejection(reason).reason} onBackToInput={() => {}} />,
      );

      // The typed reason is named on the screen.
      expect(screen.getByText(reason)).toBeInTheDocument();
      // §5.1 content: what was rejected, the protocol rule violated, what a
      // valid input looks like, and a link back to input.
      expect(screen.getByText(/^What was rejected/)).toBeInTheDocument();
      expect(screen.getByText(/^Protocol rule/)).toBeInTheDocument();
      expect(screen.getByText(/^What a valid input looks like/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /back to input/i })).toBeInTheDocument();

      expectNoInternalLoopStates();
    },
  );

  it("back to input hands control back to the caller", () => {
    const onBackToInput = vi.fn();
    render(<ImportRejectionScreen reason="OWNER_MISMATCH" onBackToInput={onBackToInput} />);

    fireEvent.click(screen.getByRole("button", { name: /back to input/i }));
    expect(onBackToInput).toHaveBeenCalledTimes(1);
  });
});

describe("terminal failure screens (taxonomy class ii)", () => {
  it.each(TerminalFailureCode.options.map((code) => [code] as const))(
    "%s renders its own screen from the fixture",
    (code) => {
      const failure = readFailure(code);
      render(<TerminalFailureScreen failure={failure} />);

      // The gate is named on the screen.
      expect(screen.getByText(code)).toBeInTheDocument();

      // The measured-vs-threshold line renders only from receipt fields.
      const line =
        failure.threshold !== undefined
          ? `measured ${failure.measured} vs threshold ${failure.threshold}`
          : `measured ${failure.measured}`;
      expect(screen.getByText(line)).toBeInTheDocument();

      // The `next` sentence is a receipt field, rendered verbatim.
      expect(screen.getByText(failure.next)).toBeInTheDocument();

      expectNoInternalLoopStates();
    },
  );

  it("a failure without a threshold states the measured value without one", () => {
    const failure = readFailure("CURSOR_FAILURE");
    expect(failure.threshold).toBeUndefined();
    render(<TerminalFailureScreen failure={failure} />);

    expect(screen.getByText(`measured ${failure.measured}`)).toBeInTheDocument();
    expect(screen.queryByText(/vs threshold/)).not.toBeInTheDocument();
  });

  it("routes measured/threshold through the single formatValue pair", () => {
    // Plain decimal magnitudes arrive grouped (precision never rounded);
    // the raw ungrouped string must not reach the screen.
    const failure = parseTypedFailure({
      code: "INSUFFICIENT_HISTORY",
      measured: "1234567",
      threshold: "8",
      next: "Re-run later; the pool lacks enough completed bars for the horizon.",
    });
    render(<TerminalFailureScreen failure={failure} />);

    expect(screen.getByText("measured 1,234,567 vs threshold 8")).toBeInTheDocument();
    expect(screen.queryByText(/1234567/)).not.toBeInTheDocument();
  });
});

describe("run view mounts the failure screens", () => {
  it("a rejection response renders the rejection screen and back returns to input", async () => {
    vi.mocked(fetch).mockResolvedValue(stubResponse({ class: "rejection", reason: "OWNER_MISMATCH" }));

    render(<RunView demo />);

    expect(await screen.findByText("OWNER_MISMATCH")).toBeInTheDocument();
    expect(screen.getByText(/^Protocol rule/)).toBeInTheDocument();
    expectNoInternalLoopStates();

    // Back to input clears the rejection; the input stage remains.
    fireEvent.click(screen.getByRole("button", { name: /back to input/i }));
    await waitFor(() => {
      expect(screen.queryByText("OWNER_MISMATCH")).not.toBeInTheDocument();
    });
    expect(screen.getByLabelText("Position mint")).toBeInTheDocument();
  });

  it("a typed-failure response renders the terminal failure screen", async () => {
    const failure = readFailure("STALE_SOURCE");
    vi.mocked(fetch).mockResolvedValue(stubResponse({ class: "typed_failure", failure }));

    render(<RunView snapshotId="snap-47" />);

    expect(await screen.findByText("STALE_SOURCE")).toBeInTheDocument();
    expect(
      screen.getByText(`measured ${failure.measured} vs threshold ${failure.threshold}`),
    ).toBeInTheDocument();
    expect(screen.getByText(failure.next)).toBeInTheDocument();
    expectNoInternalLoopStates();
  });
});
