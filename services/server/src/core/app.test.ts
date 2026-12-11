import { InMemorySpanExporter, initTelemetry } from "@kaiju/telemetry";
import { CommitOutcomeUnknownError, recordPossibleCommit } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createSandboxApp, type SandboxRoutesDeps } from "../routes/sandbox.js";

describe("server health endpoints", () => {
  const app = createApp();

  it("GET /healthz reports the service as alive", async () => {
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", service: "server" });
  });

  it("GET /readyz reports the service as ready", async () => {
    const res = await app.request("/readyz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ready", service: "server" });
  });

  it("returns 404 for unknown routes", async () => {
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
  });

  it("sends nosniff and X-Frame-Options DENY on every response (KOBE-695)", async () => {
    for (const path of ["/healthz", "/nope"]) {
      const res = await app.request(path);
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(res.headers.get("x-frame-options"), path).toBe("DENY");
      // No public URL known (health-only app): no HSTS.
      expect(res.headers.get("strict-transport-security"), path).toBeNull();
    }
  });
});

describe("database switchover (KOBE-967)", () => {
  it("answers a request cut by a switchover with 503 and Retry-After, not 500", async () => {
    const app = createApp();
    const lost = Object.assign(new Error("terminating connection"), { code: "57P01" });
    app.get("/v1/test-switchover", () => {
      throw new Error("Failed query: select 1", { cause: lost });
    });
    const res = await app.request("/v1/test-switchover");
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("2");
    expect(await res.json()).toEqual({
      code: "database_unavailable",
      message: "The database is switching over; try again in a few seconds.",
    });
  });

  it("never invites a retry once something in the request may have committed", async () => {
    const app = createApp();
    const lost = Object.assign(new Error("terminating connection"), { code: "57P01" });
    app.post("/v1/test-switchover-after-write", async () => {
      await Promise.resolve();
      recordPossibleCommit(); // what a committed write in the handler records
      throw new Error("Failed query: select 1", { cause: lost });
    });
    const res = await app.request("/v1/test-switchover-after-write", { method: "POST" });
    expect(res.status).toBe(500);
    expect(res.headers.get("retry-after")).toBeNull();
    expect(await res.json()).toEqual({
      code: "database_outcome_unknown",
      message:
        "The database connection was lost after part of this request may have been saved. Check before trying again.",
    });
  });

  it("never invites a retry for a commit whose outcome is unknown", async () => {
    const app = createApp();
    app.post("/v1/test-commit-unknown", () => {
      throw new CommitOutcomeUnknownError(
        Object.assign(new Error("terminating connection"), { code: "57P01" }),
      );
    });
    const res = await app.request("/v1/test-commit-unknown", { method: "POST" });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { code: string }).code).toBe("database_outcome_unknown");
  });

  it("keeps 500 for other failures", async () => {
    const app = createApp();
    app.get("/v1/test-boom", () => {
      throw new Error("boom");
    });
    expect((await app.request("/v1/test-boom")).status).toBe(500);
  });
});

describe("server tracing (KOBE-10)", () => {
  it("emits a metadata-only span in a trace of its own, never the caller's (KOBE-274)", async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = initTelemetry(
      {
        enabled: true,
        endpoint: "http://x:4318",
        headers: {},
        captureContent: false,
        serviceName: "t",
      },
      { exporter },
    );
    try {
      await createApp().request("/healthz?token=s3cret", {
        headers: { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" },
      });
      const [span] = exporter.getFinishedSpans();
      expect(span?.spanContext().traceId).not.toBe("0af7651916cd43dd8448eb211c80319c");
      expect(span?.parentSpanContext).toBeUndefined();
      expect(span?.attributes["http.response.status_code"]).toBe(200);
      expect(JSON.stringify(span?.attributes)).not.toContain("s3cret");
    } finally {
      await telemetry.shutdown();
    }
  });
});

describe("sandbox listener tracing (KOBE-274)", () => {
  it("the sandbox-facing app never joins a caller's trace", async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = initTelemetry(
      {
        enabled: true,
        endpoint: "http://x:4318",
        headers: {},
        captureContent: false,
        serviceName: "t",
      },
      { exporter },
    );
    try {
      const app = createSandboxApp({
        provider: { identifyBootstrapToken: () => Promise.resolve(undefined) },
        sessionKeys: {} as SandboxRoutesDeps["sessionKeys"],
      } as unknown as SandboxRoutesDeps);
      await app.request("/healthz", {
        headers: { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" },
      });
      const [span] = exporter.getFinishedSpans();
      expect(span).toBeDefined();
      expect(span?.spanContext().traceId).not.toBe("0af7651916cd43dd8448eb211c80319c");
      expect(span?.parentSpanContext).toBeUndefined();
    } finally {
      await telemetry.shutdown();
    }
  });
});
