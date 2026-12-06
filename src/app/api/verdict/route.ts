/**
 * POST /api/verdict (Task 39): the single blocking pipeline run. The body
 * is zod-validated; the response is the `VerdictResponse` union at 200 —
 * receipt, rejection or typed failure are all honest outcomes of the run —
 * while transport problems (bad body/scenario, unexpected provider throws)
 * map to 4xx/5xx.
 */

import { z } from "zod";

import { computeVerdict } from "@/pipeline/engine";
import { depsForRequest, errorResponse, parseJsonBody } from "../_handler";

export const runtime = "nodejs";
export const maxDuration = 60;

/** A Solana address is base58, 32–44 characters (§7.3 address validation). */
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const VerdictBodySchema = z
  .object({
    positionMint: z.string().regex(BASE58_ADDRESS).optional(),
    demo: z.boolean().optional(),
    overrides: z
      .object({
        volumeQ: z.enum(["0.25", "0.50", "0.75"]).optional(),
        costLevel: z.enum(["low", "base", "high"]).optional(),
      })
      .optional(),
  })
  .refine((body) => body.demo === true || (body.positionMint !== undefined && body.positionMint !== ""), {
    message: "positionMint or demo is required",
    path: ["positionMint"],
  });

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await parseJsonBody(request, VerdictBodySchema);
    const deps = depsForRequest(request);
    return Response.json(await computeVerdict(body, deps));
  } catch (error) {
    return errorResponse(error);
  }
}
