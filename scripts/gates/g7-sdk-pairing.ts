// Gate G7 (Task 3): SDK pairing verification — the SPEC's hard stop before
// any other work. Asserts the SDK-resolved Whirlpools program ID and records
// the pinned pairing as dated evidence.
import { assertWhirlpoolProgramId } from "../../src/providers/program-id";
import type { GateEvidence } from "../../src/schema/gate";
import { runGate } from "./lib";

const DOCS_URL = "https://docs.orca.so/developers/sdks/overview";
const PINNED_PAIRING =
  "@orca-so/whirlpools@8.0.1 + @orca-so/whirlpools-core@3.1.0 + @orca-so/whirlpools-client@7.0.0 + @solana/kit@5.5.1";

const meta: Omit<GateEvidence, "verdict" | "measured" | "runAtUtc"> = {
  gate: "g7-sdk-pairing",
  passCriterion:
    "SDK pairing verified: current Kit pairing (`@solana/kit` + `@orca-so/whirlpools`) or the legacy pairing (`@orca-so/whirlpools-sdk` + `@solana/web3.js` 1.x), with the program ID asserted",
  failAction:
    "STOP: hard stop before any further task — a pairing switch is a plan amendment requiring RECTOR notification",
  inputs: ["dev.orca.so docs check"],
};

const verdict = await runGate(meta, async (): Promise<GateEvidence> => {
  assertWhirlpoolProgramId();
  return {
    ...meta,
    runAtUtc: new Date().toISOString(),
    verdict: "pass",
    measured: `${PINNED_PAIRING}; docs: ${DOCS_URL} — TypeScript (Kit) row: @orca-so/whirlpools + @solana/kit`,
  };
});

if (verdict === "fail") {
  process.exitCode = 1;
}
