/**
 * Demo-candidate freshness window (milliseconds) — `DEMO_CANDIDATE_TTL_MS`.
 *
 * Doctrine of record: the chip serves the walked candidate from the L2 row
 * for this long before falling back to the typed-unavailable state. The
 * 10-minute default preserves the pre-extension behavior; environments apply
 * the RECTOR-ratified extension via env (production sets it for the freeze
 * window; disclosed in the submission checklist).
 */

export const DEMO_CANDIDATE_TTL_DEFAULT_MS = 10 * 60 * 1000;

export function demoCandidateTtlMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.DEMO_CANDIDATE_TTL_MS;
  if (raw === undefined || raw === "") return DEMO_CANDIDATE_TTL_DEFAULT_MS;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : DEMO_CANDIDATE_TTL_DEFAULT_MS;
}
