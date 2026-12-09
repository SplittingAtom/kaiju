import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS as T } from "../../thresholds.js";
import { healthzProbe, tlsProbe } from "../sources-build.js";
import { rateBreakGlass, rateTls, ssoCheck } from "./index.js";

// KOBE-930 (SH-3 ac-3): the Security card's ratings and the probes behind them.
const NOW = new Date("2026-12-08T12:00:00Z");
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000);

describe("tls_expiry", () => {
  it("rates the days left and an invalid certificate", () => {
    expect(rateTls(undefined, NOW, T)).toEqual({
      status: "not_configured",
      label: "Public address is not HTTPS",
    });
    expect(rateTls({ ok: false, reason: "unreachable" }, NOW, T).status).toBe("unknown");
    expect(rateTls({ ok: false, reason: "invalid" }, NOW, T).status).toBe("red");
    expect(rateTls({ ok: true, validTo: inDays(60.5) }, NOW, T)).toEqual({
      status: "green",
      label: "Certificate valid for 60 days",
      value: "60 days",
    });
    expect(rateTls({ ok: true, validTo: inDays(20) }, NOW, T).status).toBe("yellow");
    expect(rateTls({ ok: true, validTo: inDays(6) }, NOW, T).status).toBe("red");
    expect(rateTls({ ok: true, validTo: inDays(-1) }, NOW, T)).toEqual({
      status: "red",
      label: "Certificate expired",
    });
  });

  it("has no probe for an http public URL; an unreachable host is unreachable", async () => {
    expect(tlsProbe("http://kaiju.example.test")).toBeUndefined();
    const server = createServer((s) => s.destroy());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const probe = tlsProbe(`https://127.0.0.1:${port}`, 1_000);
      expect(await probe?.()).toEqual({ ok: false, reason: "unreachable" });
    } finally {
      server.close();
    }
  });
});

describe("proxy /healthz probe", () => {
  it("is true on a 2xx only, false on any failure", async () => {
    const urls: string[] = [];
    const ok = healthzProbe("http://kaiju-mcp-proxy:8081", (async (u: string) => {
      urls.push(u);
      return new Response("{}", { status: 200 });
    }) as typeof fetch);
    expect(await ok()).toBe(true);
    expect(urls).toEqual(["http://kaiju-mcp-proxy:8081/healthz"]);
    const down = healthzProbe(
      "http://x:1",
      (async () => new Response("", { status: 503 })) as typeof fetch,
    );
    expect(await down()).toBe(false);
    const throws = healthzProbe("http://x:1", (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch);
    expect(await throws()).toBe(false);
  });
});

describe("break_glass and sso", () => {
  it("break-glass is informational: yellow while a grant is open, never red", () => {
    expect(rateBreakGlass(0)).toEqual({ status: "green", label: "No break-glass access open" });
    expect(rateBreakGlass(2)).toEqual({
      status: "yellow",
      label: "2 break-glass grants open",
      value: "2",
    });
  });

  it("sso is stubbed not configured until KOBE-626/631, in words true with or without SSO", async () => {
    expect(await ssoCheck.run({} as never)).toEqual({
      status: "not_configured",
      label: "Single sign-on check not available yet",
    });
  });
});
