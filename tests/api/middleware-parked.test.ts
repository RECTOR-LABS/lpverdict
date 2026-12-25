import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

function req(path: string): NextRequest {
  return new NextRequest(`https://lpverdict.rectorspace.com${path}`, { headers: new Headers() });
}

afterEach(() => {
  delete process.env.API_PARKED;
});

describe("parked API gate", () => {
  it("returns 410 with parked body for /api/* when unset (default parked)", async () => {
    const res = middleware(req("/api/demo-candidate"));
    expect(res.status).toBe(410);
    expect(res.headers.get("Content-Type")).toContain("application/json");
    expect(await res.json()).toEqual({
      status: "parked",
      reason: "project parked — hackathon wind-down 2026-12-25",
    });
  });

  it("gates nested API paths", () => {
    expect(middleware(req("/api/verdict/abc123")).status).toBe(410);
    expect(middleware(req("/api/evidence/abc123")).status).toBe(410);
  });

  it("passes page routes through ungated", () => {
    expect(middleware(req("/")).status).not.toBe(410);
    expect(middleware(req("/replay/abc123")).status).not.toBe(410);
  });

  it("API_PARKED=0 disables the gate", () => {
    process.env.API_PARKED = "0";
    expect(middleware(req("/api/demo-candidate")).status).not.toBe(410);
  });
});
