import { describe, expect, it } from "vitest";
import { WIRE_DEFAULTS } from "./constants.js";
import { frameSizeOk, prefixTypeMatches } from "./connection-limits.js";

const max = WIRE_DEFAULTS.frameMaxBytes;

describe("frame prefix type (KOBE-946)", () => {
  it("accepts a frame whose decoded type is the one its prefix names", () => {
    const raw = Buffer.from('{"v":1,"type":"file.edit_propose","request_id":"r"}');
    expect(prefixTypeMatches(raw, "file.edit_propose")).toBe(true);
  });

  it("refuses a decoded type other than the one the prefix sized it by", () => {
    const raw = Buffer.from('{"v":1,"type":"file.edit_propose","type":"pi.event"}');
    expect(prefixTypeMatches(raw, "pi.event")).toBe(false);
  });

  it("has nothing to compare when the frame has no readable prefix (small frames only)", () => {
    const raw = Buffer.from('{"type":"ping","v":1,"nonce":"n"}');
    expect(prefixTypeMatches(raw, "ping")).toBe(true);
    expect(frameSizeOk(Buffer.concat([raw, Buffer.alloc(max.small)]), true, max)).toBe(false);
  });
});
