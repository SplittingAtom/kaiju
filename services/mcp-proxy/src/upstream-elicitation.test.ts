import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import type { UpstreamPolicy } from "./config.js";
import { SdkUpstream } from "./testing/sdk-upstream.js";
import {
  createUpstreamClient,
  MAX_INPUT_ROUNDS,
  type InputOutcome,
  type UpstreamCall,
  type UpstreamClient,
} from "./upstream.js";

/**
 * KOBE-986 (MCP-4): a modern (2026-07-28) upstream asks for the member's input with a multi
 * round-trip request: the proxy's client declares elicitation on that `tools/call` only, hands the
 * `input_required` requests to the caller, and retries with `inputResponses` and the echoed
 * `requestState`. A legacy-era session never declares it (D-5).
 */
const LOCAL = withTestLoopback();
const modern = new SdkUpstream("modern");
const legacy = new SdkUpstream("legacy");
let client: UpstreamClient;

beforeAll(async () => {
  await Promise.all([modern.start(), legacy.start()]);
  const policy: UpstreamPolicy = {
    allowInsecureHttp: true,
    allowedPorts: [modern.url, legacy.url].map((u) => Number(new URL(u).port)),
    allowedInternalCidrs: [],
    deniedCidrs: [],
  };
  client = createUpstreamClient({
    policy,
    maxResponseBytes: 1 << 20,
    addresses: LOCAL,
    legacyVerdictTtlMs: 0,
  });
});

afterAll(async () => {
  await client.close();
  await Promise.all([modern.stop(), legacy.stop()]);
});

beforeEach(() => {
  for (const s of [modern, legacy]) {
    s.received.length = 0;
    s.input.rounds.length = 0;
  }
});

const call = (s: SdkUpstream, extra: Partial<UpstreamCall>) =>
  client.callTool({
    url: s.url,
    headers: {},
    signal: AbortSignal.timeout(10_000),
    tool: "confirm",
    arguments: {},
    ...extra,
  });

const answering =
  (answer: Record<string, unknown>, seen: unknown[] = []) =>
  (requests: Readonly<Record<string, unknown>>): Promise<InputOutcome> => {
    seen.push(requests);
    return Promise.resolve({
      ok: true,
      responses: Object.fromEntries(Object.keys(requests).map((k) => [k, answer])),
    });
  };

const capabilitiesOf = (s: SdkUpstream, index: number) => {
  const calls = s.received.filter((r) => r.method === "tools/call");
  const meta = (calls[index]?.body?.params as { _meta?: Record<string, unknown> })?._meta;
  return meta?.["io.modelcontextprotocol/clientCapabilities"];
};

describe("multi round-trip input (modern era)", () => {
  it("declares elicitation on the call, hands the request over and retries with the answer", async () => {
    const seen: unknown[] = [];
    const res = await call(modern, {
      onInput: answering({ action: "accept", content: { ok: true } }, seen),
    });
    expect(res).toEqual({
      ok: true,
      result: expect.objectContaining({
        content: [{ type: "text", text: 'answer:accept:{"ok":true}' }],
      }),
    });
    expect(seen).toEqual([
      {
        ok: {
          method: "elicitation/create",
          params: expect.objectContaining({
            message: "Sure?",
            requestedSchema: expect.objectContaining({ type: "object" }),
          }),
        },
      },
    ]);
    // Two tools/call requests: the first asked, the retry carried the answer and the state.
    expect(modern.methods().filter((m) => m === "tools/call")).toHaveLength(2);
    expect(capabilitiesOf(modern, 0)).toMatchObject({ elicitation: { form: {}, url: {} } });
    expect(modern.input.rounds).toEqual([
      { responses: undefined, state: undefined },
      { responses: { ok: { action: "accept", content: { ok: true } } }, state: "round-1" },
    ]);
  });

  it("passes a decline back, and URL-mode requests too", async () => {
    expect(await call(modern, { onInput: answering({ action: "decline" }) })).toMatchObject({
      ok: true,
      result: { content: [{ type: "text", text: "answer:decline:null" }] },
    });
    const seen: unknown[] = [];
    const signed = await call(modern, {
      tool: "sign",
      arguments: { url: "https://example.test/sign" },
      onInput: answering({ action: "accept" }, seen),
    });
    expect(signed).toMatchObject({ ok: true, result: { content: [{ text: "signed:accept" }] } });
    expect(seen).toEqual([
      {
        page: {
          method: "elicitation/create",
          params: { mode: "url", message: "Sign the form", url: "https://example.test/sign" },
        },
      },
    ]);
  });

  it("ends the call with the caller's own failure (a stopped run)", async () => {
    const res = await call(modern, {
      onInput: () => Promise.resolve({ ok: false, result: { ok: false, failure: "timeout" } }),
    });
    expect(res).toEqual({ ok: false, failure: "timeout" });
    expect(modern.methods().filter((m) => m === "tools/call")).toHaveLength(1);
  });

  it(`refuses an upstream that keeps asking past ${MAX_INPUT_ROUNDS} rounds`, async () => {
    // No answers: the server asks again every round.
    const res = await call(modern, {
      onInput: () => Promise.resolve({ ok: true, responses: {} }),
    });
    expect(res).toEqual({ ok: false, failure: "unsupported_result" });
    expect(modern.methods().filter((m) => m === "tools/call")).toHaveLength(MAX_INPUT_ROUNDS + 1);
  });

  it("declares nothing without a caller taking input (-32021 from the SDK server)", async () => {
    expect(await call(modern, {})).toEqual({ ok: false, failure: "missing_capability" });
    expect(capabilitiesOf(modern, 0)).toEqual({});
  });
});

describe("legacy era (D-5: no SSE elicitation)", () => {
  it("never declares elicitation in initialize and never asks the caller", async () => {
    let asked = false;
    await call(legacy, {
      onInput: () => {
        asked = true;
        return Promise.resolve({ ok: true, responses: {} });
      },
    });
    expect(asked).toBe(false);
    const init = legacy.received.find((r) => r.method === "initialize");
    const capabilities = (init?.body?.params as { capabilities?: Record<string, unknown> })
      ?.capabilities;
    expect(capabilities?.elicitation).toBeUndefined();
  });
});
