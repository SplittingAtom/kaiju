import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { kaijuMetrics, metrics } from "./catalog.js";
import { countNodeRequest, honoMetrics } from "./http.js";

describe("honoMetrics (KOBE-854)", () => {
  const app = new Hono();
  app.use("*", honoMetrics());
  app.get("/v1/threads/:id", (c) => c.text("ok"));
  app.get("/boom", () => {
    throw new Error("x");
  });

  it("counts by method, route template and status; never the raw path", async () => {
    const labels = { method: "GET", route: "/v1/threads/:id", status: "200" };
    const before = await metrics.value("kaiju_http_requests_total", labels);
    await app.request("/v1/threads/0f8fad5b-d9cb-469f-a165-70867728950e?q=secret");
    expect(await metrics.value("kaiju_http_requests_total", labels)).toBe(before + 1);
    expect(
      await metrics.value("kaiju_http_request_duration_seconds", {
        method: "GET",
        route: "/v1/threads/:id",
      }),
    ).toBeGreaterThan(0);
    const text = await metrics.text();
    expect(text).not.toContain("0f8fad5b");
    expect(text).not.toContain("secret");
  });

  it("labels unmatched requests and server errors", async () => {
    await app.request("/nowhere/abc");
    await app.request("/boom");
    expect(
      await metrics.value("kaiju_http_requests_total", { route: "unmatched", status: "404" }),
    ).toBeGreaterThan(0);
    expect(
      await metrics.value("kaiju_http_requests_total", { route: "/boom", status: "500" }),
    ).toBe(1);
  });
});

describe("countNodeRequest", () => {
  it("counts a node:http response under the handler's fixed route label", async () => {
    const server = createServer((req, res) => {
      countNodeRequest(req, res, "chat_completions");
      res.writeHead(201).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    await fetch(`http://127.0.0.1:${port}/v1/chat/completions?x=1`, { method: "POST" });
    await new Promise<void>((r) => server.close(() => r()));
    expect(
      await metrics.value("kaiju_http_requests_total", {
        method: "POST",
        route: "chat_completions",
        status: "201",
      }),
    ).toBe(1);
    expect(kaijuMetrics.httpRequests).toBeDefined();
  });
});
