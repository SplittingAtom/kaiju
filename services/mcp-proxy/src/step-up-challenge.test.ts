import { describe, expect, it } from "vitest";
import { insufficientScope } from "./upstream-wire.js";

describe("403 insufficient_scope challenges (KOBE-1014)", () => {
  it("returns the challenged scope-tokens", () => {
    expect(insufficientScope('Bearer error="insufficient_scope", scope="a b a"')).toBe("a b");
    expect(insufficientScope('Bearer realm="r", error=insufficient_scope')).toBe("");
    expect(insufficientScope('DPoP x="1", Bearer error="insufficient_scope", scope="s"')).toBe("s");
  });
  it("ignores other challenges, junk and oversized headers", () => {
    expect(insufficientScope(null)).toBeUndefined();
    expect(insufficientScope('Bearer error="invalid_token"')).toBeUndefined();
    expect(insufficientScope('Basic error="insufficient_scope"')).toBeUndefined();
    expect(
      insufficientScope(`Bearer error="insufficient_scope", scope="${"a".repeat(9000)}"`),
    ).toBe(undefined);
    expect(insufficientScope('Bearer error="insufficient_scope", scope="ok \\"bad"')).toBe("ok");
  });
});
