import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { PipelineView } from "@/components/pipeline/pipeline-view";
import {
  ImportRejectionReason,
  parseVerdictReceipt,
  PerArmReason,
  ReceiptWarning,
  TerminalFailureCode,
  type VerdictReceipt,
} from "@/schema/receipt";

const ENUM_CODES = [
  ...TerminalFailureCode.options,
  ...ImportRejectionReason.options,
  ...PerArmReason.options,
  ...ReceiptWarning.options,
];

const fixtureDir = process.env.LPVERDICT_FIXTURE_DIR!;
function load(name: string): VerdictReceipt {
  return parseVerdictReceipt(JSON.parse(readFileSync(path.join(fixtureDir, "receipts", name), "utf8")));
}

/** The codes this receipt itself carries — the scan's positive set. */
function codesIn(receipt: VerdictReceipt): string[] {
  return [
    ...new Set([
      ...Object.values(receipt.perArmReasons).flat(),
      ...Object.values(receipt.arms).flatMap((arm) => [...arm.reasons, ...arm.warnings]),
    ]),
  ];
}

/** Layer 1 = the whole verdict view with every disclosure subtree removed. */
function layer1Text(): string {
  const body = document.body.cloneNode(true) as HTMLElement;
  for (const d of Array.from(body.querySelectorAll("details"))) d.remove();
  return body.textContent ?? "";
}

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

describe("verdict view layer 1 (SPEC-UIUX §1c)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(["per-arm-infeasible-receipt.json", "active-share-warnings-receipt.json"] as const)(
    "renders no enum code string in layer 1 (%s)",
    (fixture) => {
      const receipt = load(fixture);
      render(composed(receipt));
      const layer1 = layer1Text();
      for (const code of ENUM_CODES) expect(layer1).not.toContain(code);
    },
  );

  it.each(["per-arm-infeasible-receipt.json", "active-share-warnings-receipt.json"] as const)(
    "carries its own codes verbatim once the disclosures open (%s)",
    (fixture) => {
      const receipt = load(fixture);
      render(composed(receipt));
      for (const summary of Array.from(document.querySelectorAll("details:not([open]) > summary"))) {
        fireEvent.click(summary);
      }
      for (const code of codesIn(receipt)) {
        // A code legitimately repeats once per arm that carries it (per-arm
        // states render inside each arm's row); the scan asserts presence.
        expect(screen.getAllByText(code).length).toBeGreaterThan(0);
      }
    },
  );
});
