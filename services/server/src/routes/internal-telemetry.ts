import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { Envelope, KaijuDb } from "@kaiju/db";
import type { RemoteTelemetry } from "@kaiju/telemetry";
import { readEffectiveTracing, type TracingHelm } from "../tracing/settings.js";

/**
 * `GET /internal/v1/telemetry/config` on the server's internal listener (KOBE-643): the tracing
 * configuration in force, header values included, for the MCP proxy, the egress proxy and the
 * model gateway, each presenting its own internal key. The listener admits only those pods
 * (NetworkPolicy); sandboxes never reach it, and no sandbox holds one of the keys.
 */
export interface InternalTelemetryDeps {
  readonly db: KaijuDb;
  readonly envelope: Envelope | undefined;
  readonly helm: TracingHelm;
  /** The callers' keys (each at least 32 characters). */
  readonly keys: readonly string[];
}

const digest = (value: string) => createHash("sha256").update(value).digest();
const FORWARDED_HEADERS = ["x-forwarded-for", "x-forwarded-host", "x-real-ip", "forwarded"];

export function createInternalTelemetryRoutes(deps: InternalTelemetryDeps): Hono {
  const keys = deps.keys.filter((k) => k.length >= 32).map((k) => digest(`Bearer ${k}`));
  const app = new Hono();
  app.use(async (c, next) => {
    if (FORWARDED_HEADERS.some((h) => c.req.header(h) !== undefined)) {
      return c.json({ code: "not_found", message: "Not found." }, 404);
    }
    const presented = digest(c.req.header("authorization") ?? "");
    // Compare with every key (no early exit): the time does not say which key nearly matched.
    let ok = false;
    for (const k of keys) ok = timingSafeEqual(presented, k) || ok;
    if (!ok) return c.json({ code: "unauthorized", message: "Internal key required." }, 401);
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.get("/config", async (c) => {
    const e = await readEffectiveTracing(deps.db, deps.helm, deps.envelope);
    const body: RemoteTelemetry = {
      enabled: e.enabled,
      endpoint: e.endpoint,
      headers: e.headers,
      captureContent: e.captureContent,
      restricted: e.restricted,
    };
    return c.json(body);
  });
  return app;
}
