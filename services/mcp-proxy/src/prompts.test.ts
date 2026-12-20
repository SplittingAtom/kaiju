import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { createInternalApp } from "./app.js";
import type { UpstreamPolicy } from "./config.js";
import { MAX_PROMPTS_LISTED, PROMPT_TEXT_MAX_BYTES, promptText } from "./prompts.js";
import { FakePromptsUpstream } from "./testing/fake-prompts-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

/**
 * KOBE-988 (MCP-6): `/internal/v1/prompts` against a scripted modern upstream with prompts:
 * listing with paging and caps, one prompt's text (text only), argument completion.
 */
const KEY = "k".repeat(40);
const CONNECTOR = "11111111-1111-4111-8111-111111111111";
const fake = new FakePromptsUpstream();
let upstream: UpstreamClient;

const SUMMARIZE = {
  name: "summarize",
  title: "Summarize",
  description: "Summarize a table",
  arguments: [{ name: "table", required: true }],
};

beforeAll(async () => {
  await fake.start();
  const policy: UpstreamPolicy = {
    allowInsecureHttp: true,
    allowedPorts: [Number(new URL(fake.url).port)],
    allowedInternalCidrs: [],
    deniedCidrs: [],
  };
  upstream = createUpstreamClient({
    policy,
    maxResponseBytes: 4 * 1024 * 1024,
    addresses: withTestLoopback(),
    legacyVerdictTtlMs: 0,
  });
});
afterAll(async () => {
  await upstream.close();
  await fake.stop();
});
beforeEach(() => fake.reset({ prompts: [SUMMARIZE] }));

const deps = () => ({
  internalKey: KEY,
  upstream,
  timeoutMs: 10_000,
  registeredUrl: (id: string) => Promise.resolve(id === CONNECTOR ? fake.url : undefined),
});
const app = () => createInternalApp(undefined, undefined, undefined, undefined, deps());

async function post(body: Record<string, unknown>, auth = `Bearer ${KEY}`) {
  const res = await app().request("/internal/v1/prompts", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: auth },
    body: JSON.stringify({ connector_id: CONNECTOR, url: fake.url, ...body }),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe("prompts/list", () => {
  it("lists every page with the Mcp-Method header", async () => {
    fake.reset({
      prompts: Array.from({ length: 5 }, (_, i) => ({ name: `p${i}`, arguments: [] })),
      pageSize: 2,
    });
    const { status, json } = await post({ method: "prompts/list" });
    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: true, invalid: 0, truncated: false });
    expect((json.prompts as unknown[]).length).toBe(5);
    expect(fake.methods()).toEqual([
      "server/discover",
      "prompts/list",
      "prompts/list",
      "prompts/list",
    ]);
    expect(fake.received[1]?.headers["mcp-method"]).toBe("prompts/list");
  });

  it("caps the listing and counts entries it cannot pass on", async () => {
    fake.reset({
      prompts: [
        { name: "big", description: "x".repeat(70 * 1024) },
        { name: "big2", description: "y".repeat(70 * 1024) },
        ...Array.from({ length: MAX_PROMPTS_LISTED + 3 }, (_, i) => ({ name: `p${i}` })),
      ],
    });
    const { json } = await post({ method: "prompts/list" });
    expect(json).toMatchObject({ ok: true, invalid: 2, truncated: true });
    expect((json.prompts as unknown[]).length).toBe(MAX_PROMPTS_LISTED);
  });

  it("fails a listing the SDK cannot read (an entry that is no prompt)", async () => {
    fake.reset({ prompts: [{ title: "no name" }] });
    const { json } = await post({ method: "prompts/list" });
    expect(json).toEqual({ ok: false, failure: "protocol_error" });
  });

  it("passes on an upstream without prompts as its RPC error", async () => {
    fake.reset({ errors: { "prompts/list": -32601 } });
    const { json } = await post({ method: "prompts/list" });
    expect(json).toMatchObject({ ok: false, failure: "rpc_error", code: -32601 });
  });

  it("refuses without the routes key, and an unregistered URL", async () => {
    expect((await post({ method: "prompts/list" }, "Bearer wrong")).status).toBe(401);
    const res = await app().request("/internal/v1/prompts", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify({
        connector_id: CONNECTOR,
        url: "http://elsewhere.test/mcp",
        method: "prompts/list",
      }),
    });
    expect(res.status).toBe(403);
    expect(fake.received).toEqual([]);
  });

  it("is not served on the sandbox-facing listener", async () => {
    const { createApp } = await import("./app.js");
    const res = await createApp().request("/internal/v1/prompts", { method: "POST" });
    expect(res.status).toBe(404);
  });
});

describe("prompts/get", () => {
  it("expands a prompt into text with Mcp-Name naming it", async () => {
    const { json } = await post({
      method: "prompts/get",
      name: "summarize",
      arguments: { table: "sales" },
    });
    expect(json).toEqual({ ok: true, text: 'Run summarize with {"table":"sales"}' });
    const get = fake.received.find((r) => r.method === "prompts/get");
    expect(get?.params).toMatchObject({ name: "summarize", arguments: { table: "sales" } });
    expect(get?.headers["mcp-name"]).toBe("summarize");
  });

  it("refuses embedded resources, images and assistant messages with a reason", async () => {
    fake.reset({
      messages: {
        res: [
          {
            role: "user",
            content: { type: "resource", resource: { uri: "file:///x", text: "x" } },
          },
        ],
        link: [{ role: "user", content: { type: "resource_link", uri: "file:///x", name: "x" } }],
        img: [{ role: "user", content: { type: "image", data: "AA==", mimeType: "image/png" } }],
        asst: [{ role: "assistant", content: { type: "text", text: "I will" } }],
      },
    });
    const reasons: Record<string, unknown> = {};
    for (const name of ["res", "link", "img", "asst"]) {
      reasons[name] = (await post({ method: "prompts/get", name, arguments: {} })).json.reason;
    }
    expect(reasons).toEqual({
      res: "embedded_resource",
      link: "embedded_resource",
      img: "unsupported_content",
      asst: "not_user_message",
    });
  });

  it("refuses unknown body fields and oversized arguments", async () => {
    expect((await post({ method: "prompts/get", name: "s", arguments: {}, extra: 1 })).status).toBe(
      400,
    );
    expect(
      (await post({ method: "prompts/get", name: "s", arguments: { a: "x".repeat(5000) } })).status,
    ).toBe(400);
  });
});

describe("completion/complete", () => {
  it("asks with the prompt reference and passes on bounded values", async () => {
    fake.reset({ completions: ["sales", "salaries", "x".repeat(2000)] });
    const { json } = await post({
      method: "completion/complete",
      name: "summarize",
      argument: { name: "table", value: "sa" },
      context: { style: "short" },
    });
    expect(json).toEqual({ ok: true, values: ["sales", "salaries"], has_more: true });
    const c = fake.received.find((r) => r.method === "completion/complete");
    expect(c?.params).toMatchObject({
      ref: { type: "ref/prompt", name: "summarize" },
      argument: { name: "table", value: "sa" },
      context: { arguments: { style: "short" } },
    });
  });
});

describe("promptText", () => {
  it("joins user text messages and caps the size", () => {
    const msg = (text: string) => ({ role: "user", content: { type: "text", text } });
    expect(promptText({ messages: [msg("a"), msg("b")] })).toEqual({ ok: true, text: "a\n\nb" });
    expect(promptText({ messages: [msg(" ")] })).toEqual({ ok: false, reason: "empty" });
    expect(promptText({ messages: [msg("x".repeat(PROMPT_TEXT_MAX_BYTES + 1))] })).toEqual({
      ok: false,
      reason: "too_large",
    });
    expect(promptText({})).toEqual({ ok: false, reason: "invalid" });
  });
});
