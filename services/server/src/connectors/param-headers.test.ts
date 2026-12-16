import { describe, expect, it } from "vitest";
import { paramHeadersOf } from "./param-headers.js";

describe("paramHeadersOf (KOBE-1013)", () => {
  it("names each declared argument and its header", () => {
    expect(
      paramHeadersOf({
        type: "object",
        properties: { region: { type: "string", "x-mcp-header": "Region" } },
      }),
    ).toEqual({ param_headers: [{ argument: ["region"], name: "Region" }] });
  });

  it("is empty without declarations, and for invalid ones", () => {
    expect(paramHeadersOf({ type: "object", properties: { q: { type: "string" } } })).toEqual({});
    expect(
      paramHeadersOf({
        type: "object",
        properties: { a: { type: "string", "x-mcp-header": "Cookie" } },
      }),
    ).toEqual({});
  });
});
