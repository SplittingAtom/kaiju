import { describe, expect, it } from "vitest";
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
 * KOBE-1181: a sandbox request is served at the provider's standard tier, the one Kaiju's prices
 * are for. A field that asks for another tier, speed or region is refused before Bifrost.
 */
useGatewayHarness();

const messages = [{ role: "user", content: "hi" }];
const ROUTES: Readonly<Record<string, readonly [path: string, body: object]>> = {
  chat: ["/v1/chat/completions", { model: "openai/m", messages }],
  responses: ["/v1/responses", { model: "openai/m", input: "hi" }],
  messages: ["/anthropic/v1/messages", { model: "openai/m", max_tokens: 10, messages }],
  gemini: [
    "/genai/v1beta/models/gemini/g:generateContent",
    { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
  ],
};
const routes = Object.keys(ROUTES);

async function send(route: string, extra: string): Promise<{ status: number; text: string }> {
  const [path, body] = ROUTES[route] as readonly [string, object];
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { ...bearer(), "content-type": "application/json" },
    body: `${JSON.stringify(body).slice(0, -1)},${extra}}`,
  });
  return { status: res.status, text: await res.text() };
}

const REFUSED = [
  '"service_tier":"priority"',
  '"service_tier":"fast"',
  '"service_tier":"flex"',
  '"service_tier":"scale"',
  '"service_tier":"a-later-tier"',
  '"service_tier":1',
  '"service_tier":{"type":"priority"}',
  '"serviceTier":"priority"',
  '"SERVICE_TIER":"priority"',
  '"service\\u005ftier":"priority"',
  '"service_tier":"pri\\u006frity"',
  '"service_tier":"priority","service_tier":"default"',
  '"service_tier":"default","service_tier":"priority"',
  '"speed":"fast"',
  '"Speed":"fast"',
  '"speed":2',
  '"inference_geo":"us"',
  '"inferenceGeo":"us"',
];

const PASSED = [
  '"service_tier":null',
  '"service_tier":"auto"',
  '"service_tier":"default"',
  '"service_tier":"standard"',
  '"service_tier":"standard_only"',
  '"speed":null',
  '"speed":"standard"',
  '"inference_geo":null',
  '"inference_geo":"global"',
  '"metadata":{"service_tier":"priority","speed":"fast","inference_geo":"us"}',
];

describe("the service tier on the sandbox model routes (KOBE-1181)", () => {
  describe.each(routes)("%s", (route) => {
    it.each(REFUSED)("refuses %s before Bifrost", async (extra) => {
      setPrincipal(principal);
      const r = await send(route, extra);
      expect(hits.map((h) => h.body)).toEqual([]);
      expect(r.status).toBe(400);
      expect(r.text).toContain("service_tier_not_supported");
      expect(records).toEqual([]);
    });

    it.each(PASSED)("forwards %s", async (extra) => {
      const r = await send(route, extra);
      expect(r.status, r.text).toBe(200);
      expect(hits).toHaveLength(1);
      expect(hits[0]?.body).toContain(extra);
    });
  });
});
