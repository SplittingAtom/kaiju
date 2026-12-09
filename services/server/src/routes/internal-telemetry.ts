import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Envelope, KaijuDb } from "@kaiju/db";
import type { RemoteTelemetry, Resolve } from "@kaiju/telemetry";
import { createRateLimiter, type RateLimiter } from "../sandbox/rate-limit.js";
import { postOtlp } from "../tracing/probe.js";
import { readEffectiveTracing, telemetryConfigOf, type TracingHelm } from "../tracing/settings.js";

/**
 * The server's internal listener, tracing (KOBE-643), each caller with its own internal key; the
 * listener admits only the MCP proxy, the egress proxy, the model gateway and the scheduler
 * (KOBE-932) (NetworkPolicy), and no sandbox holds one of the keys.
 *
 * - `GET /internal/v1/telemetry/config`: the configuration in force. Header values go only to the
 *   callers that dial the collector themselves (MCP proxy, model gateway, scheduler); a relay caller gets
 *   none.
 * - `POST /internal/v1/telemetry/relay/v1/traces`: relay callers only (the egress proxy, which
 *   carries sandbox traffic and so gets no NetworkPolicy route to any collector). The server
 *   forwards the OTLP export to the collector in force with its headers, inside the allowed list
 *   for a console endpoint. Size and rate are capped; nothing of the body is logged.
 */
export interface InternalTelemetryDeps {
  readonly db: KaijuDb;
  readonly envelope: Envelope | undefined;
  readonly helm: TracingHelm;
  /** Keys of callers that export to the collector themselves (each at least 32 characters). */
  readonly keys: readonly string[];
  /** Keys of callers that export through the relay route only. */
  readonly relayKeys?: readonly string[];
  readonly relayLimiter?: RateLimiter;
  /** Tests: the DNS answers. */
  readonly resolve?: Resolve;
}

/** One OTLP export at most (the SDK batches up to 512 spans). */
export const RELAY_BODY_LIMIT = 4 * 1024 * 1024;
/** Exports per second per server replica (the SDK sends a batch every 5 s per process). */
export const RELAY_RATE = { capacity: 40, refillPerSecond: 10 } as const;
const OTLP_TYPES = new Set(["application/json", "application/x-protobuf"]);

const digest = (value: string) => createHash("sha256").update(value).digest();
const FORWARDED_HEADERS = ["x-forwarded-for", "x-forwarded-host", "x-real-ip", "forwarded"];

type Caller = "direct" | "relay";

export function createInternalTelemetryRoutes(deps: InternalTelemetryDeps): Hono<{
  Variables: { caller: Caller };
}> {
  const usable = (keys: readonly string[] | undefined) =>
    (keys ?? []).filter((k) => k.length >= 32).map((k) => digest(`Bearer ${k}`));
  const keys: { digest: Buffer; caller: Caller }[] = [
    ...usable(deps.keys).map((d) => ({ digest: d, caller: "direct" as const })),
    ...usable(deps.relayKeys).map((d) => ({ digest: d, caller: "relay" as const })),
  ];
  const limiter = deps.relayLimiter ?? createRateLimiter(RELAY_RATE);
  const app = new Hono<{ Variables: { caller: Caller } }>();
  app.use(async (c, next) => {
    if (FORWARDED_HEADERS.some((h) => c.req.header(h) !== undefined)) {
      return c.json({ code: "not_found", message: "Not found." }, 404);
    }
    const presented = digest(c.req.header("authorization") ?? "");
    // Compare with every key (no early exit): the time does not say which key nearly matched.
    let caller: Caller | undefined;
    for (const k of keys) if (timingSafeEqual(presented, k.digest)) caller ??= k.caller;
    if (caller === undefined) {
      return c.json({ code: "unauthorized", message: "Internal key required." }, 401);
    }
    c.set("caller", caller);
    c.header("Cache-Control", "no-store");
    await next();
  });

  app.get("/config", async (c) => {
    const e = await readEffectiveTracing(deps.db, deps.helm, deps.envelope);
    const body: RemoteTelemetry = {
      enabled: e.enabled,
      endpoint: e.endpoint,
      headers: c.get("caller") === "relay" ? {} : e.headers,
      captureContent: e.captureContent,
      restricted: e.restricted,
    };
    return c.json(body);
  });

  app.post(
    "/relay/v1/traces",
    bodyLimit({
      maxSize: RELAY_BODY_LIMIT,
      onError: (c) => c.json({ code: "invalid_request", message: "Body too large." }, 413),
    }),
    async (c) => {
      if (c.get("caller") !== "relay") {
        return c.json({ code: "forbidden", message: "Not a relay caller." }, 403);
      }
      const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      if (!OTLP_TYPES.has(type)) {
        return c.json({ code: "invalid_request", message: "OTLP JSON or protobuf only." }, 415);
      }
      if (limiter.take("relay") > 0) {
        return c.json({ code: "rate_limited", message: "Too many exports." }, 429);
      }
      const body = new Uint8Array(await c.req.arrayBuffer());
      const effective = await readEffectiveTracing(deps.db, deps.helm, deps.envelope);
      const config = telemetryConfigOf(effective, deps.helm);
      // Tracing off (or not exportable): taken and dropped, so the caller does not retry.
      if (!config.enabled || config.endpoint === undefined) return c.json({}, 200);
      try {
        const status = await postOtlp(
          {
            endpoint: config.endpoint,
            headers: config.headers,
            ...(config.restrictTo ? { restrictTo: config.restrictTo } : {}),
          },
          body,
          type,
          deps.resolve ? { resolve: deps.resolve } : {},
        );
        if (status >= 200 && status < 300) return c.json({}, 200);
        return c.json({ code: "collector_error", message: `Collector answered ${status}.` }, 502);
      } catch {
        return c.json({ code: "collector_unreachable", message: "Collector unreachable." }, 502);
      }
    },
  );
  return app;
}
