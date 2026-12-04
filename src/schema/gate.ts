import { z } from "zod";

/**
 * Evidence recorded by a gate run (Task 2). Plain strings everywhere so the
 * canonical-hash scope (Task 4) can be layered on without reshaping fields.
 */
export const GateEvidenceSchema = z.object({
  gate: z.string(),
  runAtUtc: z.string(),
  verdict: z.enum(["pass", "fail"]),
  passCriterion: z.string(),
  measured: z.string(),
  failAction: z.string(),
  inputs: z.array(z.string()),
});

export type GateEvidence = z.infer<typeof GateEvidenceSchema>;
