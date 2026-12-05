import { describe, it, expect, vi } from "vitest";

// A valid-looking but different Whirlpools program id (pinned literal minus
// its last character) so the mismatch branch names a realistic resolution.
const MISMATCH_ID = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyC";

describe("program id boot assertion", () => {
  // Dynamic imports + vi.resetModules/doMock below: the mismatch test must
  // import the module under test AFTER installing a mock of the SDK constant
  // (static imports are hoisted ahead of vi.doMock, so only a fresh dynamic
  // import sees the mocked module — a module-loading boundary by design).
  it("accepts the pinned Whirlpools mainnet program", async () => {
    vi.resetModules();
    vi.doUnmock("@orca-so/whirlpools-client");
    const { assertWhirlpoolProgramId } = await import("@/providers/program-id");
    expect(() => assertWhirlpoolProgramId()).not.toThrow();
  });

  it("throws naming the resolved id on any difference", async () => {
    vi.resetModules();
    vi.doMock("@orca-so/whirlpools-client", () => ({
      WHIRLPOOL_PROGRAM_ADDRESS: MISMATCH_ID,
    }));
    const { assertWhirlpoolProgramId } = await import("@/providers/program-id");
    expect(() => assertWhirlpoolProgramId()).toThrow(
      `whirlpool program id mismatch: ${MISMATCH_ID}`,
    );
  });
});
