import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import LandingPage from "@/app/page";
import LegendPage from "@/app/legend/page";
import { RejectionLegendLink } from "@/components/landing/rejection-legend-link";
import { DisclaimerFooter } from "@/components/layout/disclaimer-footer";
import {
  DEMO_CHIP_AVAILABLE,
  DEMO_CHIP_UNAVAILABLE,
  DEMO_CHIP_UNREACHABLE,
  TECHNICAL_DETAIL_SUMMARY,
} from "@/components/landing/mint-input";
import {
  ImportRejectionReason,
  PerArmReason,
  ReceiptWarning,
  TerminalFailureCode,
} from "@/schema/receipt";

const FIXTURE_MINT = "4Nd1mBQTrMJkzeOSVGvKZDLpTnsjWTF9DnVFfVBYpLT";

function demoCandidateResponse(found: boolean): Response {
  return {
    ok: true,
    json: async () =>
      found
        ? {
            ok: true,
            candidate: {
              poolAddress: "GpOaHAAaE8LXEMpqvTmCvVMTiRpNggUQWqLPwqSXkqLp",
              positionMint: FIXTURE_MINT,
              activeShare: "0.5",
            },
            rejections: [],
          }
        : {
            ok: false,
            failure: { code: "DISCOVERY_UNSUPPORTED", detail: "no candidate this hour" },
          },
  } as unknown as Response;
}

describe("landing", () => {
  beforeEach(() => {
    // Plain render tests care nothing about the chip; give the discovery
    // walk a typed no-candidate answer so no test races a live fetch.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(false)));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("states what the product is and what it is not", () => {
    render(<LandingPage />);
    expect(
      screen.getByText(
        "Action verdicts with reproducible receipts for Orca Whirlpools liquidity positions.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/not a planner, not a screener/i)).toBeInTheDocument();
  });

  it("states in plain words that nothing is evaluated before a position is loaded", () => {
    render(<LandingPage />);
    expect(
      screen.getByText(
        "Nothing is evaluated until you load a position — the verdict is computed for the position you choose, with its evidence.",
      ),
    ).toBeInTheDocument();
  });

  it("wires the mint input into the run view", () => {
    render(<LandingPage />);
    expect(screen.getByRole("textbox", { name: /position mint/i })).toHaveAttribute(
      "name",
      "positionMint",
    );
    const form = screen.getByRole("form", { name: /position mint entry/i });
    expect(form).toHaveAttribute("action", "/run");
    expect(form).toHaveAttribute("method", "get");
  });

  it("keeps the mint input and landing controls keyboard-reachable", () => {
    render(<LandingPage />);
    for (const el of [
      screen.getByRole("textbox", { name: /position mint/i }),
      screen.getByRole("button", { name: /get verdict/i }),
      screen.getByRole("link", { name: /load the deterministic demo candidate/i }),
      screen.getByRole("link", { name: /plain-language legend/i }),
    ]) {
      el.focus();
      expect(el).toHaveFocus();
    }
  });

  it("links the demo candidate into the run view", () => {
    render(<LandingPage />);
    const demo = screen.getByRole("link", { name: /load the deterministic demo candidate/i });
    // Default state before the chip resolves: the original demo=1 hand-off.
    expect(demo).toHaveAttribute("href", "/run?demo=1");
  });

  it("links the chip's rendered mint into the run view once available", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(true)));
    render(<LandingPage />);
    const demo = await screen.findByRole("link", { name: /load the deterministic demo candidate/i });
    expect(demo).toHaveAttribute("href", `/run?positionMint=${encodeURIComponent(FIXTURE_MINT)}`);
  });

  it("falls back to the demo=1 hand-off when the chip is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(false)));
    render(<LandingPage />);
    const demo = await screen.findByRole("link", { name: /load the deterministic demo candidate/i });
    expect(demo).toHaveAttribute("href", "/run?demo=1");
  });

  it("links the plain-language legend", () => {
    render(<RejectionLegendLink />);
    const legend = screen.getByRole("link", { name: /plain-language legend/i });
    expect(legend).toHaveAttribute("href", "/legend");
  });

  function demoCandidate503Response(): Response {
    return {
      ok: false,
      status: 503,
      json: async () => ({ error: "rpc transport failure", method: "getAccountInfo", code: -1 }),
    } as unknown as Response;
  }

  it("prints the plain available label and keeps the mint one click down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(true)));
    render(<LandingPage />);
    expect(await screen.findByText(DEMO_CHIP_AVAILABLE)).toBeInTheDocument();
    const mintLine = screen.getByText(`Demo candidate: ${FIXTURE_MINT}`);
    expect(mintLine.closest("details")).not.toHaveAttribute("open");
  });

  it("prints the plain unavailable label with the typed reason one click down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(false)));
    render(<LandingPage />);
    expect(await screen.findByText(DEMO_CHIP_UNAVAILABLE)).toBeInTheDocument();
    const disclosure = document.querySelector("[data-slot='demo-chip-detail']");
    expect(disclosure).not.toHaveAttribute("open");
    expect(disclosure?.textContent).toContain("DISCOVERY_UNSUPPORTED");
    expect(disclosure?.textContent).toContain("no candidate this hour");
  });

  function demoCandidateCodeOnlyFailure(): Response {
    return {
      ok: true,
      json: async () => ({ ok: false, failure: { code: "DISCOVERY_UNSUPPORTED" } }),
    } as unknown as Response;
  }

  it("keeps the code-only typed failure the walk really produces one click down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateCodeOnlyFailure()));
    render(<LandingPage />);
    expect(await screen.findByText(DEMO_CHIP_UNAVAILABLE)).toBeInTheDocument();
    const disclosure = document.querySelector("[data-slot='demo-chip-detail']");
    expect(disclosure?.textContent).toContain("DISCOVERY_UNSUPPORTED");
    expect(disclosure?.textContent).not.toContain(DEMO_CHIP_UNREACHABLE);
  });

  it("carries the structured typed-503 reason one click down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidate503Response()));
    render(<LandingPage />);
    expect(await screen.findByText(DEMO_CHIP_UNAVAILABLE)).toBeInTheDocument();
    const disclosure = document.querySelector("[data-slot='demo-chip-detail']");
    expect(disclosure?.textContent).toContain("rpc transport failure");
    expect(disclosure?.textContent).toContain("getAccountInfo");
  });

  it("stays honest-plain with an unreachable walk and no structured reason", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("network down")));
    render(<LandingPage />);
    expect(await screen.findByText(DEMO_CHIP_UNAVAILABLE)).toBeInTheDocument();
    const disclosure = document.querySelector("[data-slot='demo-chip-detail']");
    expect(disclosure?.textContent).toContain(DEMO_CHIP_UNREACHABLE);
  });
});

describe("plain-language legend", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders all ten section 5 rows", () => {
    render(<LegendPage />);
    expect(screen.getAllByRole("term")).toHaveLength(10);
    for (const term of [
      "UNCERTAIN",
      "robust",
      "conditional",
      "not supportable",
      "REBALANCE_INFEASIBLE_FUNDS",
      "REBALANCE_INFEASIBLE_RESIDUAL",
      "ACTIVE_SHARE_WARNING / ACTIVE_SHARE_UNSUPPORTED",
      "SINGLE_TOKEN_RANGE_EXPOSURE",
      "Rewards line (per arm)",
      "REWARD_VALUATION_UNSUPPORTED",
    ]) {
      expect(screen.getByText(term)).toBeInTheDocument();
    }
  });

  it("renders the plain-language sentences verbatim", () => {
    render(<LegendPage />);
    expect(screen.getByText("We can't prove the numbers — no recommendation.")).toBeInTheDocument();
    expect(
      screen.getByText(
        "A pool reward token has no usable price right now — no income is invented for it, so no verdict is issued.",
      ),
    ).toBeInTheDocument();
  });
});

describe("disclaimer footer", () => {
  afterEach(() => {
    cleanup();
  });

  it("carries the persistent disclaimer", () => {
    render(<DisclaimerFooter />);
    expect(
      screen.getByText(
        "Analytical tool, not investment advice. No funds are moved. Inspection is not execution.",
      ),
    ).toBeInTheDocument();
  });
});

const ENUM_CODES = [
  ...TerminalFailureCode.options,
  ...ImportRejectionReason.options,
  ...PerArmReason.options,
  ...ReceiptWarning.options,
];

describe("front-door layer 1 (SPEC-UIUX §1c)", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  /** Layer-1 text = main's textContent with every disclosure subtree removed. */
  function layer1Text(): string {
    const main = document.querySelector("main")!.cloneNode(true) as HTMLElement;
    for (const d of Array.from(main.querySelectorAll("details"))) d.remove();
    return main.textContent ?? "";
  }

  it.each([true, false])("renders no enum code string in layer 1 (chip available=%s)", async (found) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(found)));
    render(<LandingPage />);
    await screen.findByText(found ? DEMO_CHIP_AVAILABLE : DEMO_CHIP_UNAVAILABLE);
    const layer1 = layer1Text();
    for (const code of ENUM_CODES) expect(layer1).not.toContain(code);
  });

  it("carries the typed reason verbatim once the disclosure opens", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(false)));
    render(<LandingPage />);
    await screen.findByText(DEMO_CHIP_UNAVAILABLE);
    fireEvent.click(screen.getByText(TECHNICAL_DETAIL_SUMMARY));
    expect(screen.getByText("DISCOVERY_UNSUPPORTED")).toBeInTheDocument();
  });

  it("keeps call budgets and counts off the front door", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(true)));
    render(<LandingPage />);
    await screen.findByText(DEMO_CHIP_AVAILABLE);
    expect(document.querySelector("main")!.textContent).not.toMatch(/quota|RPM|call budget/i);
  });
});
