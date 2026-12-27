import { describe, expect, it } from "vitest";
import { BUILTIN_TOOLS, builtinToolDescriptor, kaijuToolsRequestSchema } from "./index.js";
import { decodeSandboxFrame, decodeServerFrame } from "./sandbox-wire/index.js";

// KOBE-606 removed the built-in web search; KOBE-1112 removed the frames kept for images from
// before it (the server supports only images with the pinned Pi minor or a previous one).
describe("retired web_search", () => {
  it("is no longer a built-in tool or a kaiju-tools op", () => {
    expect(Object.keys(BUILTIN_TOOLS)).not.toContain("web_search");
    expect(builtinToolDescriptor("web_search")).toBeUndefined();
    const req = { id: "k1", op: "web_search", tool_call_id: "c", tool: "web_search", input: {} };
    expect(kaijuToolsRequestSchema.safeParse(req).success).toBe(false);
  });

  it("has no frames on the sandbox wire any more", () => {
    const query = {
      v: 1,
      type: "web_search.query",
      request_id: "r1",
      run_id: "11111111-1111-4111-8111-111111111111",
      thread_id: "22222222-2222-4222-8222-222222222222",
      tool_call_id: "call-1",
      tool: "web_search",
      input: { query: "q" },
    };
    expect(decodeSandboxFrame(JSON.stringify(query)).ok).toBe(false);
    const result = {
      v: 1,
      type: "web_search.result",
      request_id: "r1",
      ok: true,
      available: false,
      reason: "not_configured",
      message: "m",
    };
    expect(decodeServerFrame(JSON.stringify(result)).ok).toBe(false);
  });
});
