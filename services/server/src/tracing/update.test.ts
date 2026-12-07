import { describe, expect, it } from "vitest";
import { Envelope } from "@kaiju/db";
import {
  TRACING_HEADERS_CONTEXT,
  effectiveTracing,
  loadTracingHelm,
  schedulerTracing,
  telemetryConfigOf,
  type StoredTracing,
} from "./settings.js";
import { endpointHost, parseHeaderInput, planTracingUpdate } from "./update.js";

const envelope = new Envelope("e".repeat(48));
const LIST = JSON.stringify([{ cidr: "192.168.1.0/24", ports: [4318, 443] }]);
const resolve = (host: string) =>
  host === "otel.lan"
    ? Promise.resolve(["192.168.1.20"])
    : host === "elsewhere.example"
      ? Promise.resolve(["198.51.100.7"])
      : Promise.reject(new Error("ENOTFOUND"));

const helmOf = (extra: Record<string, string> = {}) =>
  loadTracingHelm(
    {
      KAIJU_OTEL_ENDPOINT: "http://otel-collector.observability:4318",
      KAIJU_OTEL_HEADERS: "authorization=Basic helm-secret",
      KAIJU_OTEL_ALLOWED_EGRESS: LIST,
      ...extra,
    },
    "server",
  );

describe("tracing setting in force (KOBE-643)", () => {
  it("is the Helm values until the first save, and always when Helm locks it", () => {
    const helm = helmOf();
    const e = effectiveTracing(helm, undefined, envelope);
    expect(e).toMatchObject({
      source: "helm",
      enabled: true,
      endpoint: "http://otel-collector.observability:4318",
      headers: { authorization: "Basic helm-secret" },
      restricted: false,
    });
    const stored: StoredTracing = {
      enabled: false,
      endpoint: null,
      captureContent: false,
      headers: { source: "none" },
    };
    expect(effectiveTracing(helm, stored, envelope)).toMatchObject({
      source: "site",
      enabled: false,
    });
    const locked = helmOf({ KAIJU_OTEL_LOCKED: "true" });
    expect(effectiveTracing(locked, stored, envelope)).toMatchObject({
      source: "helm",
      enabled: true,
    });
  });

  it("opens sealed headers, and is off when they cannot be opened", () => {
    const helm = helmOf();
    const stored: StoredTracing = {
      enabled: true,
      endpoint: "http://otel.lan:4318",
      captureContent: true,
      headers: {
        source: "site",
        sealed: envelope.seal(JSON.stringify({ "x-key": "v" }), TRACING_HEADERS_CONTEXT),
        names: ["x-key"],
      },
    };
    const e = effectiveTracing(helm, stored, envelope);
    expect(e).toMatchObject({ enabled: true, headers: { "x-key": "v" }, restricted: true });
    expect(telemetryConfigOf(e, helm).restrictTo).toEqual(helm.allowedEgress);
    expect(effectiveTracing(helm, stored, undefined)).toMatchObject({
      enabled: false,
      headersUnavailable: true,
      headers: {},
    });
    // The scheduler cannot open them: off rather than exporting without them.
    expect(schedulerTracing(helm, stored).enabled).toBe(false);
  });

  it("lets the scheduler follow a setting on the Helm endpoint with the Helm headers", () => {
    const helm = helmOf();
    const stored: StoredTracing = {
      enabled: true,
      endpoint: "http://otel-collector.observability:4318",
      captureContent: true,
      headers: { source: "helm" },
    };
    expect(schedulerTracing(helm, stored)).toEqual({
      enabled: true,
      endpoint: "http://otel-collector.observability:4318",
      headers: { authorization: "Basic helm-secret" },
      captureContent: true,
      restricted: false,
    });
    expect(schedulerTracing(helm, { ...stored, enabled: false }).enabled).toBe(false);
  });

  it("rejects a bad lock value", () => {
    expect(() => helmOf({ KAIJU_OTEL_LOCKED: "yes" })).toThrow(/KAIJU_OTEL_LOCKED/);
  });
});

describe("planTracingUpdate", () => {
  const body = { enabled: true, endpoint: "http://otel.lan:4318", captureContent: false };

  it("refuses while Helm locks the setting", async () => {
    const r = await planTracingUpdate(
      helmOf({ KAIJU_OTEL_LOCKED: "true" }),
      undefined,
      body,
      envelope,
      resolve,
    );
    expect(r.ok ? "ok" : r.refusal.code).toBe("tracing_locked");
  });

  it("refuses an endpoint outside telemetry.allowedEgress, but never Helm's own", async () => {
    const outside = await planTracingUpdate(
      helmOf(),
      undefined,
      { ...body, endpoint: "https://elsewhere.example" },
      envelope,
      resolve,
    );
    expect(outside.ok ? "ok" : outside.refusal).toMatchObject({
      code: "address_not_allowed",
      status: 422,
    });
    const helmOwn = await planTracingUpdate(
      helmOf(),
      undefined,
      { ...body, endpoint: "http://otel-collector.observability:4318/" },
      envelope,
      resolve,
    );
    expect(helmOwn.ok && helmOwn.plan.next.headers).toEqual({ source: "helm" });
  });

  it("seals new headers, records names only, and drops headers when the endpoint moves", async () => {
    const helm = helmOf();
    const set = await planTracingUpdate(
      helm,
      undefined,
      { ...body, headers: "Authorization=Bearer s3cret\nx-team=7" },
      envelope,
      resolve,
    );
    if (!set.ok) throw new Error("refused");
    expect(set.plan.headers).toBe("set");
    expect(set.plan.headerNames).toEqual(["Authorization", "x-team"]);
    expect(JSON.stringify(set.plan.next)).not.toContain("s3cret");
    const stored = set.plan.next;

    const kept = await planTracingUpdate(
      helm,
      stored,
      { ...body, captureContent: true },
      envelope,
      resolve,
    );
    expect(kept.ok && kept.plan.headers).toBe("kept");
    expect(kept.ok && kept.plan.next.headers).toEqual(stored.headers);

    const moved = await planTracingUpdate(
      helm,
      stored,
      { ...body, endpoint: "https://otel.lan" },
      envelope,
      resolve,
    );
    expect(moved.ok && moved.plan.headers).toBe("cleared");
    expect(moved.ok && moved.plan.next.headers).toEqual({ source: "none" });

    const cleared = await planTracingUpdate(
      helm,
      stored,
      { ...body, headers: null },
      envelope,
      resolve,
    );
    expect(cleared.ok && cleared.plan.next.headers).toEqual({ source: "none" });
  });

  it("needs an endpoint to turn on, valid headers, and the envelope key to store them", async () => {
    const helm = helmOf();
    const noEndpoint = await planTracingUpdate(
      helm,
      undefined,
      { ...body, endpoint: null },
      envelope,
      resolve,
    );
    expect(noEndpoint.ok ? "ok" : noEndpoint.refusal.code).toBe("endpoint_required");
    const off = await planTracingUpdate(
      helm,
      undefined,
      { ...body, enabled: false, endpoint: null },
      envelope,
      resolve,
    );
    expect(off.ok).toBe(true);
    const bad = await planTracingUpdate(
      helm,
      undefined,
      { ...body, headers: "no-equals-secretvalue" },
      envelope,
      resolve,
    );
    expect(bad.ok ? "ok" : bad.refusal.code).toBe("invalid_headers");
    expect(bad.ok ? "" : bad.refusal.message).not.toContain("secretvalue");
    const noKey = await planTracingUpdate(
      helm,
      undefined,
      { ...body, headers: "a=b" },
      undefined,
      resolve,
    );
    expect(noKey.ok ? "ok" : noKey.refusal.code).toBe("credentials_unavailable");
  });
});

describe("helpers", () => {
  it("parses header input one per line or comma-separated", () => {
    expect(parseHeaderInput("a=1\nb=2,c=3")).toEqual({
      ok: true,
      headers: { a: "1", b: "2", c: "3" },
    });
    expect(parseHeaderInput("bad name=1").ok).toBe(false);
  });

  it("records the collector's host and port only", () => {
    expect(endpointHost("https://lf.example:8443/api/public/otel")).toBe("lf.example:8443");
    expect(endpointHost(null)).toBeNull();
  });
});
