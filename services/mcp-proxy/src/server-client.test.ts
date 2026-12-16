import { describe, expect, it } from "vitest";
import { builtinPath, createPolicyServer } from "./server-client.js";

describe("the built-in connectors' internal paths (KOBE-826)", () => {
  it("keeps calling the Kaiju connector's pre-rename path for one release", async () => {
    const urls: string[] = [];
    const server = createPolicyServer({
      baseUrl: "http://server:8082",
      internalKey: "k".repeat(40),
      timeoutMs: 1_000,
      fetch: (async (url: unknown) => {
        urls.push(String(url));
        return new Response("{}", { status: 404 });
      }) as typeof fetch,
    });
    await server.kaijuList("tok");
    await server.kaijuCall("tok", { tool: "docs_index", arguments: {} }, "kaiju");
    await server.kaijuList("tok", "git");
    // Servers of the release before the rename serve only `kobe`; this release's serve both.
    expect(urls.map((u) => new URL(u).pathname)).toEqual([
      "/internal/v1/mcp/kobe/list",
      "/internal/v1/mcp/kobe/calls",
      "/internal/v1/mcp/git/list",
    ]);
    expect(builtinPath("kaiju")).toBe("kobe");
    expect(builtinPath("git")).toBe("git");
  });
});

describe("the allow's param_headers (KOBE-1013)", () => {
  const decideWith = async (tool: Record<string, unknown>) => {
    const server = createPolicyServer({
      baseUrl: "http://server:8082",
      internalKey: "k".repeat(40),
      timeoutMs: 1_000,
      fetch: (async () =>
        Response.json({
          decision: "allow",
          connector: { id: "c", name: "jira", url: "https://x.example/mcp", auth_kind: "none" },
          tool: { name: "find", pi_name: "mcp__jira__find", model_visible: true, ...tool },
          input_sha256: "0".repeat(64),
          reason: "risk_read",
        })) as typeof fetch,
    });
    return server.decide("tok", { connectorId: "c", tool: "find", arguments: {} });
  };

  it("reads valid declarations", async () => {
    const answer = await decideWith({ param_headers: [{ argument: ["region"], name: "Region" }] });
    expect(answer).toMatchObject({
      ok: true,
      value: { tool: { param_headers: [{ argument: ["region"], name: "Region" }] } },
    });
  });

  it("refuses an allow whose declarations are not valid headers (nothing is called)", async () => {
    for (const name of ["Authorization", "A\r\nB", "Host"]) {
      const answer = await decideWith({ param_headers: [{ argument: ["a"], name }] });
      expect(answer, name).toEqual({ ok: false, failure: "unavailable" });
    }
  });
});
