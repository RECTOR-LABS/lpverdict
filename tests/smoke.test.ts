import path from "node:path";
import { expect, it } from "vitest";

it("harness wires the fixture dir", () => {
  expect(process.env.LPVERDICT_FIXTURE_DIR).toBe(path.resolve("fixtures"));
});
