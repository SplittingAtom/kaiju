import { describe, expect, it } from "vitest";
import {
  MAX_PARAM_HEADERS,
  PARAM_HEADER_PREFIX,
  excludedToolSchema,
  paramHeaderName,
  parseExcludedTools,
  scanParamHeaders,
} from "./param-headers.js";

const schema = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: "object",
  properties,
  ...extra,
});

describe("scanParamHeaders", () => {
  it("finds no headers in a schema without x-mcp-header", () => {
    expect(scanParamHeaders(schema({ q: { type: "string" } }))).toEqual({ ok: true, headers: [] });
  });

  it("collects declarations on properties at any depth, with their argument path", () => {
    const scan = scanParamHeaders(
      schema({
        region: { type: "string", "x-mcp-header": "Region" },
        options: {
          type: "object",
          properties: { dryRun: { type: "boolean", "x-mcp-header": "Dry-Run" } },
        },
        limit: { type: "integer", "x-mcp-header": "Limit" },
      }),
    );
    expect(scan).toEqual({
      ok: true,
      headers: [
        { argument: ["region"], name: "Region" },
        { argument: ["options", "dryRun"], name: "Dry-Run" },
        { argument: ["limit"], name: "Limit" },
      ],
    });
  });

  it.each([
    ["an empty name", { type: "string", "x-mcp-header": "" }, "invalid_name"],
    ["a name that is not a string", { type: "string", "x-mcp-header": 7 }, "invalid_name"],
    ["a name with CR/LF", { type: "string", "x-mcp-header": "A\r\nX-Evil: 1" }, "invalid_name"],
    ["a name with a space", { type: "string", "x-mcp-header": "A B" }, "invalid_name"],
    ["a name with a colon", { type: "string", "x-mcp-header": "A:B" }, "invalid_name"],
    ["a non-ASCII name", { type: "string", "x-mcp-header": "Régión" }, "invalid_name"],
    [
      "a name over 64 characters",
      { type: "string", "x-mcp-header": "A".repeat(65) },
      "invalid_name",
    ],
    ["Authorization", { type: "string", "x-mcp-header": "Authorization" }, "reserved_name"],
    ["cookie (any case)", { type: "string", "x-mcp-header": "COOKIE" }, "reserved_name"],
    ["Host", { type: "string", "x-mcp-header": "host" }, "reserved_name"],
    ["Mcp-Session-Id", { type: "string", "x-mcp-header": "Mcp-Session-Id" }, "reserved_name"],
    ["a number property", { type: "number", "x-mcp-header": "N" }, "unsupported_type"],
    ["an object property", { type: "object", "x-mcp-header": "O" }, "unsupported_type"],
    ["an untyped property", { "x-mcp-header": "U" }, "unsupported_type"],
    ["a type list", { type: ["string", "null"], "x-mcp-header": "T" }, "unsupported_type"],
  ])("refuses %s", (_label, property, reason) => {
    const scan = scanParamHeaders(schema({ p: property }));
    expect(scan).toEqual({ ok: false, reason, argument: "p" });
  });

  it("refuses two declarations that differ only in case", () => {
    const scan = scanParamHeaders(
      schema({
        a: { type: "string", "x-mcp-header": "Region" },
        b: { type: "string", "x-mcp-header": "REGION" },
      }),
    );
    expect(scan).toEqual({ ok: false, reason: "duplicate_name", argument: "b" });
  });

  it.each([
    ["items", schema({ list: { type: "array", items: { type: "string", "x-mcp-header": "I" } } })],
    [
      "anyOf",
      schema({}, { anyOf: [{ properties: { a: { type: "string", "x-mcp-header": "A" } } }] }),
    ],
    ["$defs", schema({}, { $defs: { d: { type: "string", "x-mcp-header": "D" } } })],
    [
      "additionalProperties",
      schema({}, { additionalProperties: { type: "string", "x-mcp-header": "X" } }),
    ],
    ["the root", { type: "object", "x-mcp-header": "Root" }],
  ])("refuses a declaration under %s (not reachable through properties only)", (_k, s) => {
    const scan = scanParamHeaders(s);
    expect(scan.ok).toBe(false);
    expect(scan.ok ? undefined : scan.reason).toBe("not_reachable");
  });

  it(`refuses more than ${MAX_PARAM_HEADERS} declarations`, () => {
    const properties = Object.fromEntries(
      Array.from({ length: MAX_PARAM_HEADERS + 1 }, (_, i) => [
        `p${i}`,
        { type: "string", "x-mcp-header": `H${i}` },
      ]),
    );
    expect(scanParamHeaders(schema(properties))).toMatchObject({ ok: false, reason: "too_many" });
  });

  it("refuses a property name that could not be named as an argument", () => {
    const scan = scanParamHeaders(
      schema({ ["a".repeat(200)]: { type: "string", "x-mcp-header": "A" } }),
    );
    expect(scan).toMatchObject({ ok: false, reason: "invalid_argument" });
  });
});

describe("paramHeaderName", () => {
  it("prefixes the declared name", () => {
    expect(PARAM_HEADER_PREFIX).toBe("Mcp-Param-");
    expect(paramHeaderName("Region")).toBe("Mcp-Param-Region");
  });
});

describe("parseExcludedTools", () => {
  it("keeps entries that parse and drops the rest", () => {
    expect(
      parseExcludedTools([
        { name: "ok_tool", reason: "reserved_name", argument: "auth" },
        { name: "bad name", reason: "reserved_name" },
        { name: "x", reason: "made_up" },
        "nope",
      ]),
    ).toEqual([{ name: "ok_tool", reason: "reserved_name", argument: "auth" }]);
    expect(parseExcludedTools("not an array")).toEqual([]);
  });

  it("caps the argument it keeps", () => {
    expect(
      excludedToolSchema.safeParse({ name: "t", reason: "invalid_name", argument: "a".repeat(300) })
        .success,
    ).toBe(false);
  });
});
