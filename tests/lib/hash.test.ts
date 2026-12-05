import fc from "fast-check";
import { expect, it } from "vitest";
import { canonicalJson } from "@/lib/canonical";
import { hashScope } from "@/lib/hash";

it("sorts keys at every level and emits no whitespace", () => {
  expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
});

it("serializes absent fields as null, never omits them", () => {
  expect(canonicalJson({ a: undefined })).toBe('{"a":null}');
});

it("key reordering changes nothing", () => {
  expect(hashScope({ p: "1.5", q: 7 })).toBe(hashScope({ q: 7, p: "1.5" }));
});

it("converts bigint to a canonical integer string", () => {
  expect(canonicalJson({ a: BigInt(42) })).toBe('{"a":"42"}');
});

it("throws on non-integer numbers instead of emitting a float", () => {
  expect(() => canonicalJson({ a: 1.5 })).toThrow(TypeError);
});

it("sorts keys inside array elements and preserves element order", () => {
  expect(canonicalJson([{ z: 1, y: 2 }, null, true])).toBe('[{"y":2,"z":1},null,true]');
});

it("property: no whitespace and re-parses to an equal object", () => {
  fc.assert(
    fc.property(
      fc.dictionary(fc.stringMatching(/^[^\s]*$/), fc.integer()),
      (record) => {
        const out = canonicalJson(record);
        expect(out).not.toMatch(/\s/);
        expect(JSON.parse(out)).toEqual(record);
      },
    ),
  );
});
