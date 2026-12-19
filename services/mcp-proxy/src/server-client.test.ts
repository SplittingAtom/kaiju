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

describe("step-up reports (KOBE-1014)", () => {
  it("posts the source and scope with the sandbox token and says whether it was stored", async () => {
    const sent: { url: string; init: RequestInit | undefined }[] = [];
    let status = 204;
    const server = createPolicyServer({
      baseUrl: "http://server:8082",
      internalKey: "k".repeat(40),
      timeoutMs: 1_000,
      fetch: (async (url: unknown, init?: RequestInit) => {
        sent.push({ url: String(url), init });
        return new Response(null, { status });
      }) as typeof fetch,
    });
    expect(await server.reportStepUp?.("tok", "c-1", "member_site", "a b")).toBe(true);
    status = 404;
    expect(await server.reportStepUp?.("tok", "c-1", "member", "")).toBe(false);
    expect(new URL(sent[0]?.url ?? "").pathname).toBe("/internal/v1/mcp/connectors/c-1/step-up");
    expect(JSON.parse(String(sent[0]?.init?.body))).toEqual({
      source: "member_site",
      scope: "a b",
    });
    expect((sent[0]?.init?.headers as Record<string, string>)["kaiju-sandbox-token"]).toBe("tok");
  });
});

describe("progress reports (KOBE-985)", () => {
  it("posts the ticket and progress; 202 goes on, 409 ended, anything else unavailable", async () => {
    const sent: { url: string; body: unknown; token: string | undefined }[] = [];
    let status = 202;
    const server = createPolicyServer({
      baseUrl: "http://server:8082",
      internalKey: "k".repeat(40),
      timeoutMs: 1_000,
      fetch: (async (url: unknown, init?: RequestInit) => {
        sent.push({
          url: String(url),
          body: JSON.parse(String(init?.body)),
          token: (init?.headers as Record<string, string>)["kaiju-sandbox-token"],
        });
        return new Response(null, { status });
      }) as typeof fetch,
    });
    const update = { progress: 2, total: 5, message: "two" };
    expect(await server.reportProgress?.("tok", "c-1", "tkt", update)).toBe("active");
    status = 409;
    expect(await server.reportProgress?.("tok", "c-1", "tkt", undefined)).toBe("ended");
    status = 503;
    expect(await server.reportProgress?.("tok", "c-1", "tkt", undefined)).toBe("unavailable");
    expect(new URL(sent[0]?.url ?? "").pathname).toBe("/internal/v1/mcp/connectors/c-1/progress");
    expect(sent[0]?.body).toEqual({ ticket: "tkt", progress: 2, total: 5, message: "two" });
    expect(sent[1]?.body).toEqual({ ticket: "tkt" });
    expect(sent[0]?.token).toBe("tok");
  });

  it("reads the allow's progress ticket", async () => {
    const server = createPolicyServer({
      baseUrl: "http://server:8082",
      internalKey: "k".repeat(40),
      timeoutMs: 1_000,
      fetch: (async () =>
        Response.json({
          decision: "allow",
          connector: { id: "c", name: "jira", url: "https://x.example/mcp", auth_kind: "none" },
          tool: { name: "find", pi_name: "mcp__jira__find", model_visible: true },
          input_sha256: "0".repeat(64),
          reason: "risk_read",
          progress: { ticket: "tkt" },
        })) as typeof fetch,
    });
    const answer = await server.decide("tok", { connectorId: "c", tool: "find", arguments: {} });
    expect(answer).toMatchObject({ ok: true, value: { progress: { ticket: "tkt" } } });
  });
});
