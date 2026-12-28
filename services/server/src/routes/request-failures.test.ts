import { Hono } from "hono";
import { metrics } from "@kaiju/telemetry";
import { describe, expect, it, vi } from "vitest";
import type { AuthVariables } from "../auth/session.js";
import { createRateLimiter } from "../sandbox/rate-limit.js";
import { apiAreaOf, requestFailureRoutes, REQUEST_FAILURES_MAX_BODY } from "./request-failures.js";

const USER = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

function mount(
  log = { warn: vi.fn(), info: vi.fn() },
  limit = { capacity: 100, refillPerSecond: 1 },
) {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.use(async (c, next) => {
    c.set("user", { id: USER, email: "a@b.test", name: "A", twoFactorEnabled: false });
    await next();
  });
  app.route(
    "/v1/telemetry",
    requestFailureRoutes({ limiter: createRateLimiter(limit), log: log as never }),
  );
  return { app, log };
}

const post = (app: Hono<{ Variables: AuthVariables }>, body: unknown) =>
  app.request("/v1/telemetry/request-failures", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const report = {
  kind: "network",
  method: "GET",
  route: "/v1/threads/[id]/messages",
  page: "/",
  online: true,
  visible: true,
  ms: 812,
};

describe("POST /v1/telemetry/request-failures (KOBE-1155)", () => {
  it("counts each report by kind, method and API area, and logs it without ids", async () => {
    const value = (kind: string, method: string, route: string) =>
      metrics.value("kaiju_web_request_failures_total", { kind, method, route });
    const before = await value("network", "GET", "/v1/threads");
    const recovered = await value("recovered", "POST", "/v1/runs");
    const other = await value("network", "GET", "other");
    const { app, log } = mount();
    const res = await post(app, {
      reports: [
        report,
        { ...report, kind: "recovered", method: "POST", route: "/v1/runs/[id]/approvals" },
        { ...report, route: "/v1/0b6f1c2e-6d1a-4c56-9a43-1f0e2d3c4b5a/x" },
      ],
    });
    expect(res.status).toBe(204);
    expect(await value("network", "GET", "/v1/threads")).toBe(before + 1);
    expect(await value("recovered", "POST", "/v1/runs")).toBe(recovered + 1);
    expect(await value("network", "GET", "other")).toBe(other + 1);
    expect(await metrics.text()).not.toContain("0b6f1c2e");
    // A failure the member saw is a warning; a recovered one is information.
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.info).toHaveBeenCalledTimes(1);
    const [fields, msg] = log.warn.mock.calls[0] as [Record<string, unknown>, string];
    expect(msg).toMatch(/no answer/);
    expect(fields).toMatchObject({
      kind: "network",
      method: "GET",
      apiRoute: "/v1/threads/[id]/messages",
      page: "/",
      online: true,
      visible: true,
      ms: 812,
    });
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain("0b6f1c2e");
  });

  it("bounds the area label to Kaiju's own API areas", () => {
    expect(apiAreaOf("/v1/threads/[id]")).toBe("/v1/threads");
    expect(apiAreaOf("/v1/workspace/files")).toBe("/v1/workspace");
    expect(apiAreaOf("/v1/whatever")).toBe("other");
    expect(apiAreaOf("/api/auth/x")).toBe("/api/auth");
    expect(apiAreaOf("/x")).toBe("other");
  });

  it("refuses bad bodies, caps the size and rate-limits per member", async () => {
    const { app } = mount();
    expect((await post(app, { reports: [{ ...report, kind: "bogus" }] })).status).toBe(400);
    expect((await post(app, { reports: [{ ...report, extra: 1 }] })).status).toBe(400);
    expect((await post(app, { reports: [] })).status).toBe(400);
    expect(
      (await post(app, { reports: [report], pad: "x".repeat(REQUEST_FAILURES_MAX_BODY) })).status,
    ).toBe(413);
    const limited = mount(undefined, { capacity: 1, refillPerSecond: 0.001 }).app;
    expect((await post(limited, { reports: [report] })).status).toBe(204);
    expect((await post(limited, { reports: [report] })).status).toBe(429);
  });
});
