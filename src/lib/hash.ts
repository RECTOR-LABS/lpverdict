import { createHash } from "node:crypto";
import { canonicalJson, type JsonValue } from "./canonical";

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function hashScope(scope: Record<string, JsonValue>): string {
  return sha256Hex(canonicalJson(scope));
}
