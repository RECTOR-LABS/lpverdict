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
  | { status: "unavailable" };

/**
 * Render-only view of the demo-candidate route's 200 responses — a typed
 * no-candidate failure and a transport failure both leave the chip honest.
 */
const DemoCandidateResponse = z.union([
  z.object({
    ok: z.literal(true),
    candidate: z.object({ positionMint: z.string().min(1) }),
  }),
  z.object({ ok: z.literal(false) }),
]);

export function MintInput() {
  const [demoCandidate, setDemoCandidate] = useState<DemoCandidate>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const response = await fetch("/api/demo-candidate", { signal: controller.signal });
        const payload: unknown = await response.json();
        const parsed = DemoCandidateResponse.safeParse(payload);
        setDemoCandidate(
          parsed.success && parsed.data.ok
            ? { status: "available", positionMint: parsed.data.candidate.positionMint }
            : { status: "unavailable" },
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
        <p
          data-slot="demo-candidate"
          aria-live="polite"
          className="font-mono text-xs text-subtle"
        >
          {demoCandidate.status === "available"
            ? `Demo candidate: ${demoCandidate.positionMint}`
            : demoCandidate.status === "unavailable"
              ? "demo candidate unavailable"
              : "Demo candidate: loading…"}
        </p>
        {demoCandidate.status === "available" ? <CgAttribution /> : null}
      </div>
    </section>
  );
}
