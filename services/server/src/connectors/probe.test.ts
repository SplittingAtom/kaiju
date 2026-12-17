import { describe, expect, it } from "vitest";
import { PROBE_MAX_ANSWER_BYTES, createProxyProbe } from "./probe.js";

const ID = "11111111-1111-4111-8111-111111111111";

const make = (respond: () => Response | Promise<Response>) => {
  const seen: { url: string; init: RequestInit }[] = [];
  const probe = createProxyProbe({
    baseUrl: "http://proxy",
    internalKey: "k".repeat(40),
    timeoutMs: 1000,
    fetch: ((url: string, init: RequestInit) => {
      seen.push({ url, init });
      return Promise.resolve(respond());
    }) as typeof fetch,
  });
  return { probe, seen };
};

describe("createProxyProbe", () => {
  it("asks for skills only when told, and passes the listing on (KOBE-1017)", async () => {
    const skills = [{ uri: "skill://a/SKILL.md" }];
    const { probe, seen } = make(() =>
      Response.json({
        ok: true,
        tools: [],
        skills,
        skills_invalid: [{ index: 1, reason: "dynamic" }],
        skills_truncated: true,
      }),
    );
    expect(await probe.probe("https://x", undefined, ID, "api_key", { skills: true })).toEqual({
      ok: true,
      tools: [],
      skills: { entries: skills, invalid: [{ index: 1, reason: "dynamic" }], truncated: true },
    });
    expect(JSON.parse(String(seen[0]?.init.body))).toMatchObject({ skills: true });
    await probe.probe("https://x", undefined, ID);
    expect(JSON.parse(String(seen[1]?.init.body))).not.toHaveProperty("skills");
    // Without the option, a listing is not passed on.
    expect(await probe.probe("https://x", undefined, ID)).not.toHaveProperty("skills");
  });

  it("passes the proxy's skills skip on, and retries without skills on an older proxy", async () => {
    const skipped = make(() => Response.json({ ok: true, tools: [], skills_skipped: "rpc_error" }));
    expect(
      await skipped.probe.probe("https://x", undefined, ID, "api_key", { skills: true }),
    ).toEqual({ ok: true, tools: [], skillsSkipped: "rpc_error" });
    let calls = 0;
    const old = make(() => {
      calls += 1;
      return calls === 1
        ? new Response("", { status: 400 })
        : Response.json({ ok: true, tools: [] });
    });
    expect(await old.probe.probe("https://x", undefined, ID, "api_key", { skills: true })).toEqual({
      ok: true,
      tools: [],
      skillsSkipped: "proxy_outdated",
    });
    expect(JSON.parse(String(old.seen[1]?.init.body))).toEqual({
      connector_id: ID,
      url: "https://x",
      ui_resources: true,
    });
  });

  it("checks a missing skill with skills/get and no files (KOBE-1017)", async () => {
    const answers = [
      Response.json({ ok: true, skill: {}, files: [] }),
      Response.json({ ok: false, failure: "skill_not_found" }),
      Response.json({ ok: false, failure: "timeout" }),
      new Response("", { status: 503 }),
    ];
    const { probe, seen } = make(() => answers.shift() ?? new Response("", { status: 500 }));
    const check = (uri: string) => probe.checkSkill?.("https://x", "sk-1", ID, "access_token", uri);
    expect(await check("skill://a/SKILL.md")).toBe("present");
    expect(await check("skill://b/SKILL.md")).toBe("gone");
    expect(await check("skill://c/SKILL.md")).toBe("unknown");
    expect(await check("skill://d/SKILL.md")).toBe("unknown");
    expect(seen[0]?.url).toBe("http://proxy/internal/v1/skill-files");
    expect(JSON.parse(String(seen[0]?.init.body))).toEqual({
      connector_id: ID,
      url: "https://x",
      uri: "skill://a/SKILL.md",
      files: [],
      access_token: "sk-1",
    });
  });

  it("posts the URL with the internal key and returns the tools", async () => {
    const { probe, seen } = make(() => Response.json({ ok: true, tools: [{ name: "a" }] }));
    expect(await probe.probe("https://mcp.example/x", undefined, ID)).toEqual({
      ok: true,
      tools: [{ name: "a" }],
    });
    expect(seen[0]?.url).toBe("http://proxy/internal/v1/probe");
    expect(seen[0]?.init.body).toBe(
      // The connector is named: the proxy probes only its registered URL (KOBE-693).
      JSON.stringify({ connector_id: ID, url: "https://mcp.example/x", ui_resources: true }),
    );
    expect((seen[0]?.init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${"k".repeat(40)}`,
    );
  });

  it("sends a user's API key to the proxy in the body only when given (KOBE-108)", async () => {
    const { probe, seen } = make(() => Response.json({ ok: true, tools: [] }));
    await probe.probe("https://mcp.example/x", "sk-live-0123456789", ID);
    expect(seen[0]?.init.body).toBe(
      JSON.stringify({
        connector_id: ID,
        url: "https://mcp.example/x",
        api_key: "sk-live-0123456789",
        ui_resources: true,
      }),
    );
    expect(seen[0]?.url).not.toContain("sk-live");
  });

  it("returns the negotiated protocol and ignores one it cannot read (KOBE-1012)", async () => {
    const protocol = { era: "modern", version: "2026-07-28", discover: { ttlMs: 1 } };
    const { probe } = make(() => Response.json({ ok: true, tools: [], protocol }));
    expect(await probe.probe("https://x", undefined, ID)).toEqual({
      ok: true,
      tools: [],
      protocol,
    });
    const odd = make(() =>
      Response.json({ ok: true, tools: [], protocol: { era: "2030", version: "x" } }),
    );
    expect(await odd.probe.probe("https://x", undefined, ID)).toEqual({ ok: true, tools: [] });
  });

  it("asks for the ui:// templates and returns them as reported (KOBE-433)", async () => {
    const ui = [
      { uri: "ui://c/app", mimeType: "text/html;profile=mcp-app", text: "<p/>", meta: {} },
    ];
    const { probe } = make(() => Response.json({ ok: true, tools: [], ui_resources: ui }));
    expect(await probe.probe("https://x", undefined, ID)).toEqual({
      ok: true,
      tools: [],
      uiResources: ui,
    });
    const bad = make(() => Response.json({ ok: true, tools: [], ui_resources: "x" }));
    expect(await bad.probe.probe("https://x", undefined, ID)).toEqual({
      ok: false,
      failure: "proxy_unavailable",
    });
  });

  it("passes a skipped template part on, retries without templates on an older proxy, caps the answer", async () => {
    const skipped = make(() =>
      Response.json({ ok: true, tools: [], ui_resources_skipped: "rpc_error" }),
    );
    expect(await skipped.probe.probe("https://x", undefined, ID)).toEqual({
      ok: true,
      tools: [],
      uiSkipped: "rpc_error",
    });
    let calls = 0;
    const old = make(() =>
      ++calls === 1
        ? Response.json({ code: "invalid_request" }, { status: 400 })
        : Response.json({ ok: true, tools: [] }),
    );
    expect(await old.probe.probe("https://x", undefined, ID)).toEqual({
      ok: true,
      tools: [],
      uiSkipped: "proxy_outdated",
    });
    expect(old.seen.map((s) => JSON.parse(String(s.init.body)))).toEqual([
      { connector_id: ID, url: "https://x", ui_resources: true },
      { connector_id: ID, url: "https://x" },
    ]);
    const huge = make(
      () => new Response(`{"ok":true,"tools":[],"pad":"${"x".repeat(PROBE_MAX_ANSWER_BYTES)}"}`),
    );
    expect(await huge.probe.probe("https://x", undefined, ID)).toEqual({
      ok: false,
      failure: "too_large",
    });
  });

  it("reads an answer with the proxy's full template budget and a large tool list (KOBE-884)", async () => {
    // The proxy passes on at most 12 MiB of template text, JSON-escaped (four 3 MiB templates).
    const MiB = 1024 * 1024;
    expect(PROBE_MAX_ANSWER_BYTES).toBe(20 * MiB);
    const ui = Array.from({ length: 4 }, (_, i) => ({
      uri: `ui://c/${i}`,
      mimeType: "text/html;profile=mcp-app",
      text: "x".repeat(3 * MiB),
      meta: {},
    }));
    const tools = [
      { name: "t", inputSchema: { type: "object" }, description: "d".repeat(7 * MiB) },
    ];
    const { probe } = make(() => Response.json({ ok: true, tools, ui_resources: ui }));
    const res = await probe.probe("https://x", undefined, ID);
    expect(res.ok && res.uiResources?.length).toBe(4);
  });

  it("passes the proxy's failure code through", async () => {
    const { probe } = make(() => Response.json({ ok: false, failure: "auth_required" }));
    expect(await probe.probe("https://x", undefined, ID)).toEqual({
      ok: false,
      failure: "auth_required",
    });
  });

  it("fails closed on a bad status, a bad answer or a network error", async () => {
    const unavailable = { ok: false, failure: "proxy_unavailable" };
    expect(
      await make(() => new Response("no", { status: 401 })).probe.probe("https://x", undefined, ID),
    ).toEqual(unavailable);
    expect(
      await make(() => Response.json({ ok: true, tools: "x" })).probe.probe(
        "https://x",
        undefined,
        ID,
      ),
    ).toEqual(unavailable);
    expect(
      await make(() => {
        throw new Error("down");
      }).probe.probe("https://x", undefined, ID),
    ).toEqual(unavailable);
  });
});
