import { describe, expect, it } from "vitest";
import type { KaijuDb } from "@kaiju/db";
import { loadTracingHelm } from "../tracing/settings.js";
import { createInternalTelemetryRoutes } from "./internal-telemetry.js";

const KEYS = ["m".repeat(40), "e".repeat(40), "g".repeat(40)];
const noRows = { execute: () => Promise.resolve({ rows: [] }) } as unknown as KaijuDb;
const app = createInternalTelemetryRoutes({
  db: noRows,
  envelope: undefined,
  helm: loadTracingHelm(
    { KAIJU_OTEL_ENDPOINT: "http://otel:4318", KAIJU_OTEL_HEADERS: "a=b" },
    "server",
  ),
  keys: KEYS,
});

describe("internal tracing configuration route (KOBE-643)", () => {
  it("answers each caller's own key with the configuration in force", async () => {
    for (const key of KEYS) {
      const res = await app.request("/config", { headers: { authorization: `Bearer ${key}` } });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        enabled: true,
        endpoint: "http://otel:4318",
        headers: { a: "b" },
        captureContent: false,
        restricted: false,
      });
    }
  });

  it("refuses without a key, with another key, and through a forwarding proxy", async () => {
    expect((await app.request("/config")).status).toBe(401);
    const wrong = await app.request("/config", {
      headers: { authorization: `Bearer ${"x".repeat(40)}` },
    });
    expect(wrong.status).toBe(401);
    const forwarded = await app.request("/config", {
      headers: { authorization: `Bearer ${KEYS[0]}`, "x-forwarded-for": "1.2.3.4" },
    });
    expect(forwarded.status).toBe(404);
  });
});
