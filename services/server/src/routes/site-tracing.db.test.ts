import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Envelope } from "@kaiju/db";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { loadTracingHelm } from "../tracing/settings.js";

/**
 * KOBE-643: Site console → System → Observability. The Helm values seed the setting; a Site
 * admin changes it within telemetry.allowedEgress; header values are sealed, never returned and
 * never audited; Test connection reports without headers; a Helm lock makes it read-only.
 */
let h: Harness;
let locked: Harness;
let as: { admin: TestBrowser; plain: TestBrowser; lockedAdmin: TestBrowser };
let collector: Server;
let helmEndpoint: string;
const seen: IncomingHttpHeaders[] = [];
let refreshes = 0;

const resolve = (host: string) =>
  host === "otel.lan" ? Promise.resolve(["192.168.1.20"]) : Promise.reject(new Error("ENOTFOUND"));

beforeAll(async () => {
  collector = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push(req.headers);
      res.writeHead(200).end("{}");
    });
  });
  await new Promise<void>((r) => collector.listen(0, "127.0.0.1", r));
  helmEndpoint = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
  const env = {
    KAIJU_OTEL_ENDPOINT: helmEndpoint,
    KAIJU_OTEL_HEADERS: "authorization=Basic helm-only",
    KAIJU_OTEL_ALLOWED_EGRESS: JSON.stringify([{ cidr: "192.168.1.0/24", ports: [4318] }]),
  };
  const envelope = new Envelope("e".repeat(48));
  h = await openHarness({ envelope }, () => ({
    tracing: {
      helm: loadTracingHelm(env, "server"),
      sync: {
        refresh: () => {
          refreshes += 1;
          return Promise.resolve();
        },
        stop: () => undefined,
      },
      resolve,
    },
  }));
  locked = await openHarness({ envelope }, () => ({
    tracing: { helm: loadTracingHelm({ ...env, KAIJU_OTEL_LOCKED: "true" }, "server"), resolve },
  }));
  await h.createUser("admin@tr.test", "admin");
  await h.createUser("plain@tr.test");
  await locked.createUser("admin@trl.test", "admin");
  as = {
    admin: await h.signIn("admin@tr.test"),
    plain: await h.signIn("plain@tr.test"),
    lockedAdmin: await locked.signIn("admin@trl.test"),
  };
}, 180_000);

afterAll(async () => {
  await h?.close();
  await locked?.close();
  await new Promise<void>((r) => collector.close(() => r()));
});

async function audits() {
  const { rows } = await h.admin.query<{ target: Record<string, unknown> }>(
    `SELECT target FROM audit_log WHERE action = 'site.tracing.updated' ORDER BY seq`,
  );
  return rows.map((r) => r.target);
}

describe("site tracing settings (KOBE-643)", () => {
  it("shows the Helm values first, header names only, to Site admins only", async () => {
    const res = await as.admin.get("/v1/site/tracing");
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      locked: false,
      source: "helm",
      enabled: true,
      endpoint: helmEndpoint,
      headers: { source: "helm", names: ["authorization"] },
      allowedEgress: [{ cidr: "192.168.1.0/24", ports: [4318] }],
    });
    expect(JSON.stringify(res.json)).not.toContain("helm-only");
    expect((await as.plain.get("/v1/site/tracing")).status).toBe(403);
    expect((await as.plain.put("/v1/site/tracing", {})).status).toBe(403);
  });

  it("refuses an endpoint outside telemetry.allowedEgress with a clear message", async () => {
    const res = await as.admin.put("/v1/site/tracing", {
      enabled: true,
      endpoint: "http://otel.lan:9999",
      captureContent: false,
    });
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ code: "port_not_allowed" });
    expect(String(res.json.message)).toContain("telemetry.allowedEgress");
  });

  it("stores sealed headers, never returns or audits their values, and applies at once", async () => {
    const before = refreshes;
    const res = await as.admin.put("/v1/site/tracing", {
      enabled: true,
      endpoint: "http://otel.lan:4318/",
      captureContent: true,
      headers: "Authorization=Bearer s3cret-value",
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      source: "site",
      endpoint: "http://otel.lan:4318",
      captureContent: true,
      headers: { source: "site", names: ["Authorization"] },
    });
    expect(refreshes).toBe(before + 1);
    expect(JSON.stringify((await as.admin.get("/v1/site/tracing")).json)).not.toContain("s3cret");
    const { rows } = await h.admin.query<{ value: string }>(
      `SELECT value FROM site_settings WHERE key = 'tracing'`,
    );
    expect(rows[0]?.value).not.toContain("s3cret");
    expect(await audits()).toEqual([
      {
        enabled: true,
        captureContent: true,
        endpointHost: "otel.lan:4318",
        headers: "set",
        headerNames: ["Authorization"],
      },
    ]);
  });

  it("tests a candidate endpoint without echoing headers; stored headers stay with their endpoint", async () => {
    seen.length = 0;
    const res = await as.admin.post("/v1/site/tracing/test", { endpoint: helmEndpoint });
    expect(res.status).toBe(200);
    expect(res.json.test).toMatchObject({ ok: true, outcome: "ok", status: 200 });
    // Neither the site headers (another endpoint's) nor Helm's (not in force) were sent.
    expect(seen[0]?.authorization).toBeUndefined();
    const withHeaders = await as.admin.post("/v1/site/tracing/test", {
      endpoint: helmEndpoint,
      headers: "authorization=Bearer typed",
    });
    expect(seen[1]?.authorization).toBe("Bearer typed");
    expect(JSON.stringify(withHeaders.json)).not.toContain("typed");
  });

  it("turns tracing off", async () => {
    const res = await as.admin.put("/v1/site/tracing", {
      enabled: false,
      endpoint: "http://otel.lan:4318",
      captureContent: false,
    });
    expect(res.json).toMatchObject({ enabled: false, exporting: false });
    expect((await audits()).at(-1)).toMatchObject({ enabled: false, headers: "kept" });
  });

  it("is read-only while Helm locks it", async () => {
    const view = await as.lockedAdmin.get("/v1/site/tracing");
    expect(view.json).toMatchObject({ locked: true, source: "helm" });
    const res = await as.lockedAdmin.put("/v1/site/tracing", {
      enabled: false,
      endpoint: null,
      captureContent: false,
    });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("tracing_locked");
  });
});
