import { describe, expect, it } from "vitest";
import { normalizeOpenAi } from "./usage/normalize.js";
import {
  base,
  bearer,
  hits,
  principal,
  records,
  setPrincipal,
  useGatewayHarness,
} from "./testing/gateway-harness.js";

/**
 * KOBE-1185: the catalog holds one price for a prompt cache write, the one of the provider's
 * shortest lifetime. A request for a longer lifetime, which costs more, is refused before Bifrost.
 */
useGatewayHarness();

const CHAT = "/v1/chat/completions";
const RESPONSES = "/v1/responses";
const MESSAGES = "/anthropic/v1/messages";
const user = { role: "user", content: "hi" };
const schema = { type: "object", properties: {} };
const text = (extra: object) => ({
  role: "user",
  content: [{ type: "text", text: "hi", ...extra }],
});
const messages = (body: object) => ({
  model: "openai/m",
  max_tokens: 10,
  messages: [user],
  ...body,
});
const chat = (body: object) => ({ model: "openai/m", messages: [user], ...body });
const responses = (body: object) => ({ model: "openai/m", input: "hi", ...body });

/** Every place a lifetime can stand, as [name, path, body with `ttl` there]. */
const places = (
  control: object,
  openai: object,
): readonly (readonly [string, string, object])[] => {
  const cc = { cache_control: control };
  const bp = { prompt_cache_breakpoint: { mode: "explicit", ...openai } };
  return [
    ["Messages: the request", MESSAGES, messages(cc)],
    ["Messages: system", MESSAGES, messages({ system: [{ type: "text", text: "s", ...cc }] })],
    ["Messages: a block", MESSAGES, messages({ messages: [text(cc)] })],
    [
      "Messages: a tool",
      MESSAGES,
      messages({ tools: [{ name: "t", input_schema: schema, ...cc }] }),
    ],
    [
      "Messages: inside a tool result",
      MESSAGES,
      messages({
        messages: [
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "a",
                content: [{ type: "text", text: "r", ...cc }],
              },
            ],
          },
        ],
      }),
    ],
    ["chat: the request", CHAT, chat(cc)],
    ["chat: a message", CHAT, chat({ messages: [{ ...user, ...cc }] })],
    ["chat: a block", CHAT, chat({ messages: [text(cc)] })],
    ["chat: a cache point", CHAT, chat({ messages: [text({ cachePoint: control })] })],
    [
      "chat: a tool call",
      CHAT,
      chat({
        messages: [
          {
            role: "assistant",
            tool_calls: [
              { id: "a", type: "function", function: { name: "t", arguments: "{}" }, ...cc },
            ],
          },
          { role: "tool", tool_call_id: "a", content: "r" },
        ],
      }),
    ],
    [
      "chat: a tool",
      CHAT,
      chat({ tools: [{ type: "function", function: { name: "t", parameters: schema }, ...cc }] }),
    ],
    ["chat: OpenAI's options", CHAT, chat({ prompt_cache_options: openai })],
    ["chat: OpenAI's breakpoint", CHAT, chat({ messages: [text(bp)] })],
    ["Responses: the request", RESPONSES, responses(cc)],
    [
      "Responses: an item",
      RESPONSES,
      responses({ input: [{ type: "function_call_output", call_id: "a", output: "r", ...cc }] }),
    ],
    [
      "Responses: a tool",
      RESPONSES,
      responses({ tools: [{ type: "function", name: "t", parameters: schema, ...cc }] }),
    ],
    ["Responses: OpenAI's options", RESPONSES, responses({ prompt_cache_options: openai })],
    [
      "Responses: OpenAI's breakpoint",
      RESPONSES,
      responses({
        input: [{ role: "user", content: [{ type: "input_text", text: "hi", ...bp }] }],
      }),
    ],
  ];
};

async function post(path: string, body: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { ...bearer(), "content-type": "application/json" },
    body,
  });
  return { status: res.status, text: await res.text() };
}

const expectRefused = (r: { status: number; text: string }) => {
  expect(hits.map((h) => h.body)).toEqual([]);
  expect(r.status).toBe(400);
  expect(r.text).toContain("cache_lifetime_not_supported");
  expect(records).toEqual([]);
};

describe("prompt cache lifetimes on the sandbox model routes (KOBE-1185)", () => {
  it.each(places({ type: "ephemeral", ttl: "1h" }, { ttl: "12h" }))(
    "refuses a long lifetime: %s",
    async (_name, path, body) => {
      setPrincipal(principal);
      expectRefused(await post(path, JSON.stringify(body)));
    },
  );

  it.each(places({ type: "ephemeral", ttl: "5m" }, { ttl: "30m" }))(
    "forwards the standard lifetime: %s",
    async (_name, path, body) => {
      const r = await post(path, JSON.stringify(body));
      expect(r.status, r.text).toBe(200);
      expect(hits).toHaveLength(1);
    },
  );

  it.each(places({ type: "ephemeral" }, {}))(
    "forwards caching without a lifetime: %s",
    async (_name, path, body) => {
      const r = await post(path, JSON.stringify(body));
      expect(r.status, r.text).toBe(200);
      expect(hits).toHaveLength(1);
    },
  );

  it.each([
    '"cache_control":{"type":"ephemeral","ttl":"a-later-one"}',
    '"cache_control":{"type":"ephemeral","ttl":3600}',
    '"cache_control":{"type":"ephemeral","TTL":"1h"}',
    '"Cache_Control":{"type":"ephemeral","ttl":"1h"}',
    '"cache\\u005fcontrol":{"type":"ephemeral","t\\u0074l":"1\\u0068"}',
    '"cache_control":{"ttl":"1h","ttl":"5m"}',
    '"cache_control":{"ttl":"1h"},"cache_control":{"ttl":"5m"}',
  ])("refuses %s", async (extra) => {
    setPrincipal(principal);
    expectRefused(await post(MESSAGES, `${JSON.stringify(messages({})).slice(0, -1)},${extra}}`));
  });

  it("forwards an unset lifetime, and the words in text, tool input and schemas", async () => {
    const words = { cache_control: { ttl: "1h" }, prompt_cache_options: { ttl: "12h" } };
    const r = await post(
      MESSAGES,
      JSON.stringify(
        messages({
          cache_control: { type: "ephemeral", ttl: null },
          metadata: words,
          tools: [{ name: "t", input_schema: { ...schema, properties: words } }],
          messages: [
            { role: "user", content: JSON.stringify(words) },
            {
              role: "assistant",
              content: [{ type: "tool_use", id: "a", name: "t", input: words }],
            },
            { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "r" }] },
          ],
        }),
      ),
    );
    expect(r.status, r.text).toBe(200);
  });
});

describe("cache writes in an OpenAI-style usage report (KOBE-1185)", () => {
  it("Chat Completions: counted once, as cache writes", () => {
    expect(
      normalizeOpenAi({
        prompt_tokens: 1_000,
        completion_tokens: 5,
        prompt_tokens_details: { cached_tokens: 600, cache_write_tokens: 300 },
      }),
    ).toEqual({ input: 100, cacheRead: 600, cacheWrite: 300, output: 5 });
  });

  it("Responses, and Bifrost's own name for the field", () => {
    expect(
      normalizeOpenAi({
        input_tokens: 1_000,
        output_tokens: 5,
        input_tokens_details: { cached_tokens: 0, cached_write_tokens: 900 },
      }),
    ).toEqual({ input: 100, cacheRead: 0, cacheWrite: 900, output: 5 });
  });

  it("never counts more than the prompt", () => {
    expect(
      normalizeOpenAi({
        prompt_tokens: 100,
        completion_tokens: 5,
        prompt_tokens_details: { cached_tokens: 80, cache_write_tokens: 90 },
      }),
    ).toEqual({ input: 0, cacheRead: 80, cacheWrite: 20, output: 5 });
  });
});
