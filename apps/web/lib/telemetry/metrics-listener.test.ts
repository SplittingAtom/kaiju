import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { startWebMetrics, webMetricsSettings, webMetricsText } from "./metrics-listener";

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

describe("web metrics listener (KOBE-854)", () => {
  it("is off without a port and refuses a bad port or a short token", () => {
    expect(webMetricsSettings({})).toBeNull();
    expect(() => webMetricsSettings({ KAIJU_METRICS_PORT: "x" })).toThrow(/KAIJU_METRICS_PORT/);
    expect(() =>
      webMetricsSettings({ KAIJU_METRICS_PORT: "9464", KAIJU_METRICS_TOKEN: "s" }),
    ).toThrow(/KAIJU_METRICS_TOKEN/);
  });

  it("names the build number when it is MMDDYY-n (KOBE-1000)", () => {
    expect(webMetricsText({ KAIJU_BUILD_NUMBER: "121226-0" })).toContain('build_number="121226-0"');
    expect(webMetricsText({ KAIJU_BUILD_NUMBER: "1.4.0" })).toContain('build_number="none"');
  });

  it("names the build, with unknown for anything missing or malformed", () => {
    expect(webMetricsText({ KAIJU_BUILD_SHA: "abc123", KAIJU_BUILD_DATE: "a b" })).toContain(
      'kaiju_build_info{component="kaiju-web",version="unknown",build_sha="abc123",build_date="unknown",build_number="none"} 1',
    );
  });

  it("serves /metrics only, behind the bearer token when set", async () => {
    const env = { KAIJU_BUILD_SHA: "abc123" };
    const running = await startWebMetrics({ port: 0, token: "0123456789abcdef-token" }, env);
    server = running.server;
    const base = `http://127.0.0.1:${running.port}`;
    expect((await fetch(`${base}/metrics`)).status).toBe(401);
    expect((await fetch(`${base}/`)).status).toBe(404);
    const ok = await fetch(`${base}/metrics`, {
      headers: { authorization: "Bearer 0123456789abcdef-token" },
    });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('build_sha="abc123"');
  });
});
