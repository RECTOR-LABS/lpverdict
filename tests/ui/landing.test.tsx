import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import LandingPage from "@/app/page";
import LegendPage from "@/app/legend/page";
import { RejectionLegendLink } from "@/components/landing/rejection-legend-link";
import { DisclaimerFooter } from "@/components/layout/disclaimer-footer";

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

  it("prints the demo candidate mint from the discovery walk", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(true)));
    render(<LandingPage />);
    expect(await screen.findByText(`Demo candidate: ${FIXTURE_MINT}`)).toBeInTheDocument();
  });

  it("falls back to the unavailable chip on a typed no-candidate failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(demoCandidateResponse(false)));
    render(<LandingPage />);
    expect(await screen.findByText("demo candidate unavailable")).toBeInTheDocument();
  });

  it("falls back to the unavailable chip when the request fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("network down")));
    render(<LandingPage />);
    expect(await screen.findByText("demo candidate unavailable")).toBeInTheDocument();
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
