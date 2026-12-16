import { describe, expect, it } from "vitest";
import { MAX_PARAM_HEADER_BYTES, buildParamHeaders, paramHeadersSchema } from "./param-headers.js";

const decl = (name: string, ...argument: string[]) => ({ argument, name });

describe("paramHeadersSchema (KOBE-1013)", () => {
  it("accepts the server's declarations", () => {
    expect(paramHeadersSchema.safeParse([decl("Region", "scope", "region")]).success).toBe(true);
  });

  it.each([
    ["a name with CR/LF", [decl("A\r\nX-Evil", "a")]],
    ["a name with a space", [decl("A B", "a")]],
    ["an empty name", [decl("", "a")]],
    ["a reserved name", [decl("Authorization", "a")]],
    ["a reserved name in another case", [decl("mcp-SESSION-id", "a")]],
    ["an empty argument path", [decl("A")]],
    ["too many declarations", Array.from({ length: 17 }, (_, i) => decl(`H${i}`, `a${i}`))],
  ])("refuses %s", (_label, value) => {
    expect(paramHeadersSchema.safeParse(value).success).toBe(false);
  });
});

describe("buildParamHeaders", () => {
  it("copies each declared argument from the canonical arguments", () => {
    const built = buildParamHeaders(
      [decl("Region", "scope", "region"), decl("Dry-Run", "dry"), decl("Limit", "limit")],
      { scope: { region: "eu-west-1" }, dry: false, limit: 20, other: "never sent" },
    );
    expect(built).toEqual({
      ok: true,
      headers: {
        "Mcp-Param-Region": "eu-west-1",
        "Mcp-Param-Dry-Run": "false",
        "Mcp-Param-Limit": "20",
      },
    });
  });

  it("omits arguments that are absent, null, or not a primitive", () => {
    const built = buildParamHeaders(
      [decl("A", "a"), decl("B", "b"), decl("C", "c"), decl("D", "d", "e")],
      { b: null, c: { nested: 1 }, d: "not an object" },
    );
    expect(built).toEqual({ ok: true, headers: {} });
  });

  it("never sends CR/LF, control characters or non-ASCII raw: base64 sentinel instead", () => {
    const built = buildParamHeaders([decl("A", "a"), decl("B", "b"), decl("C", "c")], {
      a: "x\r\nX-Injected: 1",
      b: "Zürich",
      c: " padded ",
    });
    if (!built.ok) throw new Error("expected headers");
    const b64 = (s: string) => `=?base64?${Buffer.from(s, "utf8").toString("base64")}?=`;
    expect(built.headers).toEqual({
      "Mcp-Param-A": b64("x\r\nX-Injected: 1"),
      "Mcp-Param-B": b64("Zürich"),
      "Mcp-Param-C": b64(" padded "),
    });
    for (const v of Object.values(built.headers)) expect(v).toMatch(/^[\x21-\x7e]+$/);
  });

  it("encodes a value that already looks like the sentinel, and an empty string", () => {
    const built = buildParamHeaders([decl("A", "a"), decl("B", "b")], {
      a: "=?base64?eA==?=",
      b: "",
    });
    if (!built.ok) throw new Error("expected headers");
    expect(built.headers["Mcp-Param-A"]).toMatch(/^=\?base64\?.+\?=$/);
    expect(built.headers["Mcp-Param-A"]).not.toBe("=?base64?eA==?=");
    expect(built.headers["Mcp-Param-B"]).toBe("=?base64??=");
  });

  it("omits non-finite and unsafe integers", () => {
    expect(buildParamHeaders([decl("A", "a")], { a: Number.MAX_SAFE_INTEGER + 2 })).toEqual({
      ok: true,
      headers: {},
    });
  });

  it("refuses a call whose header values would be too large", () => {
    const big = "a".repeat(MAX_PARAM_HEADER_BYTES + 1);
    expect(buildParamHeaders([decl("A", "a")], { a: big })).toEqual({ ok: false });
  });

  it("does not read inherited properties", () => {
    const args = JSON.parse('{"__proto__": {"x": "polluted"}}') as Record<string, unknown>;
    expect(buildParamHeaders([decl("X", "x")], args)).toEqual({ ok: true, headers: {} });
    expect(buildParamHeaders([decl("T", "toString")], {})).toEqual({ ok: true, headers: {} });
  });
});
