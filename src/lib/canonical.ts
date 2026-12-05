/**
 * Canonical JSON serialization (SPEC-BE §4): keys sorted lexicographically at
 * every level, UTF-8, no whitespace, absent fields as `null`, bigint as a
 * canonical integer string. Non-integer `number` values are rejected — the
 * kernel passes fixed-precision decimal strings for non-integers, so hashed
 * structures never contain floats.
 */

export type JsonValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue | undefined };

export function canonicalJson(value: JsonValue): string {
  return serialize(value);
}

function serialize(value: JsonValue): string {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "bigint":
      return JSON.stringify(value.toString());
    case "number":
      if (!Number.isInteger(value)) {
        throw new TypeError(
          `canonicalJson: non-integer number ${String(value)} — hash-scoped values must be integers or fixed-precision decimal strings`,
        );
      }
      return String(value);
    case "object":
      if (Array.isArray(value)) {
        return `[${value.map(serialize).join(",")}]`;
      }
      return serializeRecord(value);
  }
  throw new TypeError(`canonicalJson: unsupported value ${String(value)}`);
}

function serializeRecord(record: { [key: string]: JsonValue | undefined }): string {
  const keys = Object.keys(record).sort();
  const parts = keys.map((key) => {
    const entry = record[key];
    return `${JSON.stringify(key)}:${serialize(entry === undefined ? null : entry)}`;
  });
  return `{${parts.join(",")}}`;
}
