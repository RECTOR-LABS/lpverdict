/**
 * Task 62 carry (T41 review): the program row's boot-assertion catch must
 * record WHY the assertion failed, not only the boolean — a submission
 * evidence harness that logs `bootAssertionPassed: false` with no reason
 * hides the one fact a reviewer needs. This suite injects a throwing boot
 * assertion (module mock) and pins the captured message in the row detail.
 */
import { describe, expect, it, vi } from "vitest";
import type * as ProgramId from "@/providers/program-id";

vi.mock("@/providers/program-id", async (importOriginal) => {
  const actual = await importOriginal<typeof ProgramId>();
  return {
    ...actual,
    assertWhirlpoolProgramId: () => {
      throw new Error("boot assertion boom (test injection)");
    },
  };
});

import { compareFixture } from "../../scripts/sdk-comparison/run";

describe("program row boot-assertion failure evidence", () => {
  it("records the assertion error message beside the boolean", async () => {
    const report = await compareFixture();
    const row = report.rows.find((candidate) => candidate.id === "program-id-and-deployment");
    expect(row).toBeDefined();
    expect(row?.pass).toBe(false);
    expect(row?.detail.bootAssertionPassed).toBe(false);
    expect(row?.detail.bootAssertionError).toBe("boot assertion boom (test injection)");
    expect(report.allPass).toBe(false);
  });
});
