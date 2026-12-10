"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { z } from "zod";

import { CgAttribution } from "@/components/attribution";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * The landing input cluster (SPEC-UIUX §4 screen 1): the position-mint form
 * that hands off to the run view, the deterministic demo candidate entry, and
 * the demo-candidate chip fed by GET /api/demo-candidate — the run view
 * (Task 45) performs every POST; this screen only navigates.
 */

type DemoCandidate =
  | { status: "loading" }
  | { status: "available"; positionMint: string }
  | { status: "unavailable"; detail?: string[] };

export const DEMO_CHIP_LOADING = "Checking for a demo position…";
export const DEMO_CHIP_AVAILABLE = "A demo position is ready — one click gives its verdict";
export const DEMO_CHIP_UNAVAILABLE =
  "No demo position is ready right now — paste a position mint to evaluate your own.";
export const DEMO_CHIP_UNREACHABLE = "The demo walk could not be reached just now.";
export const TECHNICAL_DETAIL_SUMMARY = "Technical detail";

/**
 * Render-only view of the demo-candidate route's responses — the plain chip
 * line speaks the state, and the machine lines (typed failure codes/details,
 * typed-503 transport fields) stay verbatim one click down in the detail
 * disclosure. A transport failure leaves the chip honest-plain.
 */
const DemoCandidateResponse = z.union([
  z.object({
    ok: z.literal(true),
    candidate: z.object({ positionMint: z.string().min(1) }),
  }),
  z.object({
    ok: z.literal(false),
    // GateFailure (econ/verdict.ts §8.1 class (ii)) is { code, measured?,
    // threshold? }; the discovery walk's DISCOVERY_UNSUPPORTED carries only
    // the code. detail is tolerated for richer payloads but never required —
    // the route passes result.failure through verbatim (route.ts:120).
    failure: z
      .object({
        code: z.string(),
        detail: z.string().optional(),
        measured: z.string().optional(),
        threshold: z.string().optional(),
      })
      .optional(),
  }),
]);
const TypedTransportBody = z.object({
  error: z.string().min(1),
  method: z.string().optional(),
  code: z.number().optional(),
  status: z.number().optional(),
});

export function MintInput() {
  const [demoCandidate, setDemoCandidate] = useState<DemoCandidate>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const response = await fetch("/api/demo-candidate", { signal: controller.signal });
        let body: unknown = null;
        try {
          body = await response.json();
        } catch {
          body = null;
        }
        if (!response.ok) {
          const transport = TypedTransportBody.safeParse(body);
          setDemoCandidate({
            status: "unavailable",
            detail: transport.success
              ? [
                  transport.data.error,
                  ...(transport.data.method !== undefined ? [`method ${transport.data.method}`] : []),
                  ...(transport.data.code !== undefined ? [`code ${transport.data.code}`] : []),
                  ...(transport.data.status !== undefined ? [`status ${transport.data.status}`] : []),
                ]
              : undefined,
          });
          return;
        }
        const parsed = DemoCandidateResponse.safeParse(body);
        setDemoCandidate(
          parsed.success && parsed.data.ok
            ? { status: "available", positionMint: parsed.data.candidate.positionMint }
            : {
                status: "unavailable",
                detail:
                  parsed.success && !parsed.data.ok && parsed.data.failure
                    ? [
                        parsed.data.failure.code,
                        parsed.data.failure.detail,
                        parsed.data.failure.measured,
                        parsed.data.failure.threshold,
                      ].filter((line): line is string => line !== undefined)
                    : undefined,
              },
        );
      } catch {
        if (!controller.signal.aborted) setDemoCandidate({ status: "unavailable" });
      }
    })();
    return () => controller.abort();
  }, []);

  return (
    <section aria-label="Position input" className="flex flex-col items-stretch gap-3">
      <form action="/run" method="get" aria-label="Position mint entry" className="flex flex-col gap-2">
        <label htmlFor="position-mint" className="text-sm font-medium">
          Position mint
        </label>
        <div className="flex items-center gap-2">
          <Input
            id="position-mint"
            name="positionMint"
            type="text"
            required
            autoComplete="off"
            spellCheck={false}
            placeholder="Base58 position mint"
            className="font-mono"
          />
          <Button type="submit">Get verdict</Button>
        </div>
      </form>
      <div className="flex flex-col items-start gap-1">
        <Button asChild variant="outline">
          {/* The demo click hands the chip's own rendered mint to the run
              view when the chip is available: the mint is the deterministic
              candidate the landing already fetched and displayed, so the run
              POST carries positionMint (a fixed-position read set) instead
              of re-running the discovery fan-out inside the request. When
              the chip is unavailable, the original demo=1 hand-off stands —
              the run view re-discovers, and honest typed failures surface
              per the transport doctrine. The chip's mint is the exact one
              the landing displayed; a later demo=1 re-walk over drifted
              chain state could legitimately pick another candidate. */}
          <Link
            href={
              demoCandidate.status === "available"
                ? `/run?positionMint=${encodeURIComponent(demoCandidate.positionMint)}`
                : "/run?demo=1"
            }
          >
            Load the deterministic demo candidate
          </Link>
        </Button>
        <p data-slot="demo-candidate" aria-live="polite" className="text-xs text-subtle">
          {demoCandidate.status === "available"
            ? DEMO_CHIP_AVAILABLE
            : demoCandidate.status === "unavailable"
              ? DEMO_CHIP_UNAVAILABLE
              : DEMO_CHIP_LOADING}
        </p>
        {demoCandidate.status === "loading" ? null : (
          <details data-slot="demo-chip-detail">
            <summary className="text-xs text-subtle">{TECHNICAL_DETAIL_SUMMARY}</summary>
            {demoCandidate.status === "available" ? (
              <p className="font-mono text-xs text-subtle">
                {`Demo candidate: ${demoCandidate.positionMint}`}
              </p>
            ) : demoCandidate.detail?.length ? (
              demoCandidate.detail.map((line, i) => (
                <p key={`${i}-${line}`} className="font-mono text-xs text-subtle">
                  {line}
                </p>
              ))
            ) : (
              <p className="text-xs text-subtle">{DEMO_CHIP_UNREACHABLE}</p>
            )}
          </details>
        )}
        {demoCandidate.status === "available" ? <CgAttribution /> : null}
      </div>
    </section>
  );
}
