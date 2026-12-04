import { describe, it, expect } from "vitest";
import { assertWhirlpoolProgramId } from "@/providers/program-id";

describe("program id boot assertion", () => {
  it("accepts the pinned Whirlpools mainnet program", () => {
    expect(() => assertWhirlpoolProgramId()).not.toThrow();
  });
});
