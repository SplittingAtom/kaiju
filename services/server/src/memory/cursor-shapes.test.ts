import { describe, expect, it } from "vitest";
import { itemCursor } from "./items/read.js";
import { MemoryItemError } from "./items/errors.js";
import { afterCursor } from "./proposals/page-cursor.js";
import { BAD_MEMORY_CURSORS } from "../testing/bad-memory-cursors.js";

/**
 * KOBE-1102 (review CR-12): a memory list cursor holds a change or creation stamp (µs, cast to
 * `bigint`) and an id (cast to `uuid`). Each value the casts would refuse is refused at decode,
 * so a crafted cursor is a 400, never a database error (500).
 */
const ID = "3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b";
const token = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

describe("memory cursors are strict (KOBE-1102)", () => {
  it("decode a stamp and a UUID the list handed out", () => {
    expect(itemCursor.decode(itemCursor.encode({ us: "1759370000123456", id: ID }))).toEqual({
      us: "1759370000123456",
      id: ID,
    });
    expect(() => afterCursor(token({ us: "1759370000123456", id: ID }), true)).not.toThrow();
  });

  it.each(BAD_MEMORY_CURSORS)("item cursor refuses %s", (_name, raw) => {
    expect(itemCursor.decode(raw)).toBeUndefined();
  });

  it.each(BAD_MEMORY_CURSORS)("proposal cursor refuses %s with a 400", (_name, raw) => {
    let thrown: unknown;
    try {
      afterCursor(raw, true);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(MemoryItemError);
    expect((thrown as MemoryItemError).status).toBe(400);
    expect((thrown as MemoryItemError).code).toBe("invalid_request");
  });
});
