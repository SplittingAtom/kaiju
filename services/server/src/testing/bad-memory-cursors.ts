/**
 * KOBE-1102 (review CR-12): memory list cursors (items, proposals) a client could craft that the
 * old checks (`[0-9a-f-]{36}`, `\d{1,20}`) let through to the `::uuid` and `::bigint` casts, or
 * that break the shape outright. Each must be a 400 `invalid_request`, never a 500.
 */
const ID = "3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b";
const token = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

export const BAD_MEMORY_CURSORS: readonly (readonly [string, string])[] = [
  ["dashes only", token({ us: "1", id: "-".repeat(36) })],
  ["hex without dashes", token({ us: "1", id: "a".repeat(36) })],
  ["dashes in the wrong places", token({ us: "1", id: `${"0".repeat(32)}----` })],
  ["above the bigint range", token({ us: "99999999999999999999", id: ID })],
  ["just above the bigint maximum", token({ us: "9223372036854775808", id: ID })],
  ["a negative stamp", token({ us: "-1", id: ID })],
  ["a numeric stamp", token({ us: 1, id: ID })],
  ["no id", token({ us: "1" })],
];
