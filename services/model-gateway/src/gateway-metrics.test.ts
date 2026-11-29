import { describe, expect, it } from "vitest";
import { metrics } from "@kaiju/telemetry";
import { modelLabels } from "./gateway/metrics.js";
import { bearer, call, records, team, useGatewayHarness } from "./testing/gateway-harness.js";

useGatewayHarness();

describe("model gateway metrics (KOBE-854 ac-3)", () => {
  it("counts a forwarded call by provider, catalog model id and outcome, with its tokens", async () => {
    const ok = { provider: "openai", model: "openai/m", outcome: "ok" };
    const before = await metrics.value("kaiju_model_calls_total", ok);
    const http = await metrics.value("kaiju_http_requests_total", {
      route: "/v1/chat/completions",
      status: "200",
    });
    const r = await call("/v1/chat/completions", { headers: bearer() });
    expect(r.status).toBe(200);
    await expect.poll(() => metrics.value("kaiju_model_calls_total", ok)).toBe(before + 1);
    expect(
      await metrics.value("kaiju_http_requests_total", {
        route: "/v1/chat/completions",
        status: "200",
      }),
    ).toBe(http + 1);
    expect(
      await metrics.value("kaiju_model_call_duration_seconds", {
        provider: "openai",
        model: "openai/m",
      }),
    ).toBeGreaterThan(0);
    const usage = records.at(-1)?.usage;
    if (usage) {
      expect(
        await metrics.value("kaiju_model_tokens_total", { model: "openai/m", direction: "in" }),
      ).toBeGreaterThanOrEqual(usage.counts.input);
    }
    // The team is never a label unless the install turns it on.
    expect(await metrics.text()).not.toContain(team);
  });

  it("never labels a model id Bifrost did not accept", () => {
    expect(modelLabels("anything the sandbox typed", false)).toEqual({
      provider: "unknown",
      model: "unlisted",
    });
    expect(modelLabels("anthropic/claude", true)).toEqual({
      provider: "anthropic",
      model: "anthropic/claude",
    });
    expect(modelLabels("x", true)).toEqual({ provider: "unknown", model: "x" });
  });
});
