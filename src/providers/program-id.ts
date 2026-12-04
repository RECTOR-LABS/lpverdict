import { WHIRLPOOL_PROGRAM_ADDRESS } from "@orca-so/whirlpools-client";

/**
 * The Whirlpools mainnet program the whole verdict pipeline is pinned to
 * (SPEC-BE §1, §10.2). Asserted at boot via {@link assertWhirlpoolProgramId};
 * G7 (Task 3) verifies the SDK pairing behind this constant.
 */
export const PINNED_WHIRLPOOL_PROGRAM_ID = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";

/**
 * Hard-stop boot assertion: the program ID resolved from the installed SDK's
 * constants export must equal the pinned mainnet program. Any difference —
 * a wrong SDK version, a devnet/test deployment, a repointed constant —
 * throws so no economics can ever run against a different program.
 */
export function assertWhirlpoolProgramId(): void {
  const resolved = WHIRLPOOL_PROGRAM_ADDRESS;
  if (resolved !== PINNED_WHIRLPOOL_PROGRAM_ID) {
    throw new Error(`whirlpool program id mismatch: ${resolved}`);
  }
}
