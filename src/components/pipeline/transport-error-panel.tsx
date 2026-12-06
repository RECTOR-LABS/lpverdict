"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * The transport-error panel (SPEC-FE §2): a network/server failure is not a
 * data result, so it renders as this panel — never as a verdict, never as a
 * typed-failure screen. The retry control honors the server's `Retry-After`:
 * it stays disabled until the stated delay has passed, and it re-posts only
 * for 429/5xx/network — a 4xx (unknown snapshot, rejected request) offers no
 * retry because re-sending the same request cannot succeed.
 */
export function TransportErrorPanel({
  message,
  retryable,
  retryAfter,
  onRetry,
  onReset,
}: {
  message: string;
  retryable: boolean;
  retryAfter?: number;
  onRetry: () => void;
  /** Navigation only: a non-retryable failure still gets back to input. */
  onReset: () => void;
}) {
  const [secondsLeft, setSecondsLeft] = useState(retryAfter ?? 0);

  useEffect(() => {
    setSecondsLeft(retryAfter ?? 0);
  }, [retryAfter]);

  const waiting = secondsLeft > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      setSecondsLeft((seconds) => Math.max(0, seconds - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [waiting]);

  return (
    <section
      aria-label="Transport error"
      className="flex flex-col gap-3 rounded-md border border-border bg-card p-4"
    >
      <h2 className="font-mono text-sm font-semibold tracking-tight">Transport error</h2>
      <p className="text-sm text-subtle">
        {message} The run did not complete: no receipt and no typed failure were produced.
      </p>
      {retryable ? (
        <div>
          <Button onClick={onRetry} disabled={waiting}>
            {waiting ? `Retry available in ${secondsLeft}s` : "Retry"}
          </Button>
          {retryAfter !== undefined ? (
            <p className="mt-2 text-xs text-subtle">
              Server asked for {retryAfter}s before a retry (Retry-After).
            </p>
          ) : null}
        </div>
      ) : (
        // A re-send cannot succeed (4xx / malformed payload), so the only
        // control offered is navigation: start over from the input stage.
        <div>
          <Button variant="outline" onClick={onReset}>
            Start a new run
          </Button>
        </div>
      )}
    </section>
  );
}
