import { Hono, type Context } from "hono";
import type { Envelope, KaijuDb } from "@kaiju/db";
import type { Resolve } from "@kaiju/telemetry";
import { recordAudit } from "../audit/record.js";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission } from "../authz/middleware.js";
import { parseBody } from "../http/request.js";
import { hitRateLimit } from "../rate-limit.js";
import { probeCollector } from "../tracing/probe.js";
import type { TracingSync } from "../tracing/runtime.js";
import {
  effectiveTracing,
  readStoredTracing,
  settingInForce,
  writeStoredTracing,
  type StoredTracing,
  type TracingHelm,
} from "../tracing/settings.js";
import {
  checkEndpoint,
  endpointHost,
  parseHeaderInput,
  planTracingUpdate,
  tracingTestSchema,
  tracingUpdateSchema,
  type TracingRefusal,
} from "../tracing/update.js";

export interface SiteTracingDeps {
  readonly db: KaijuDb;
  readonly envelope: Envelope | undefined;
  readonly helm: TracingHelm;
  /** This replica's exporter sync: applied at once after a save. */
  readonly sync?: TracingSync;
  /** Tests: the DNS answers. */
  readonly resolve?: Resolve;
}

/** Test connections per admin per minute. */
export const TRACING_TESTS_PER_ADMIN_PER_MINUTE = 10;

function view(
  helm: TracingHelm,
  stored: StoredTracing | undefined,
  envelope: Envelope | undefined,
) {
  const { source, setting } = settingInForce(helm, stored);
  const effective = effectiveTracing(helm, stored, envelope);
  const h = setting.headers;
  return {
    locked: helm.locked,
    source,
    enabled: setting.enabled,
    endpoint: setting.endpoint,
    captureContent: setting.captureContent,
    /** Names only; values are never returned. */
    headers: {
      source: h.source,
      names:
        h.source === "site"
          ? h.names
          : h.source === "helm"
            ? Object.keys(helm.config.headers).sort()
            : [],
    },
    exporting: effective.enabled,
    headersUnavailable: effective.headersUnavailable,
    helmEndpoint: helm.config.endpoint ?? null,
    allowedEgress: helm.allowedEgress,
    canStoreHeaders: envelope !== undefined,
  };
}

const refuse = (c: Context, r: TracingRefusal) =>
  c.json({ code: r.code, message: r.message }, r.status);

/**
 * Site console → System → Observability (KOBE-643): `GET /v1/site/tracing` (the setting in force,
 * header names only), `PUT` (the whole setting; audited as `site.tracing.updated`, never with a
 * header value) and `POST /test` (Test connection: one test span, a report without headers).
 * Site Owner/Admin.
 */
export function siteTracingRoutes(deps: SiteTracingDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.use(async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.use(requireSitePermission("site.settings.manage"));

  app.get("/", async (c) =>
    c.json(view(deps.helm, await readStoredTracing(deps.db), deps.envelope)),
  );

  app.put("/", async (c) => {
    const body = await parseBody(c, tracingUpdateSchema);
    if (!body) {
      return c.json({ code: "invalid_request", message: "Check the tracing fields." }, 400);
    }
    const stored = await readStoredTracing(deps.db);
    const planned = await planTracingUpdate(deps.helm, stored, body, deps.envelope, deps.resolve);
    if (!planned.ok) return refuse(c, planned.refusal);
    const { next, headers, headerNames } = planned.plan;
    await deps.db.transaction(async (tx) => {
      await writeStoredTracing(tx, next);
      await recordAudit(tx, {
        action: "site.tracing.updated",
        target: {
          enabled: next.enabled,
          captureContent: next.captureContent,
          endpointHost: endpointHost(next.endpoint),
          headers,
          headerNames: [...headerNames],
        },
      });
    });
    await deps.sync?.refresh();
    return c.json(view(deps.helm, next, deps.envelope));
  });

  app.post("/test", async (c) => {
    const body = await parseBody(c, tracingTestSchema);
    if (!body) return c.json({ code: "invalid_request", message: "Check the fields." }, 400);
    const allowed = await hitRateLimit(deps.db, `tracing-test:${c.get("user").id}`, {
      windowMs: 60_000,
      max: TRACING_TESTS_PER_ADMIN_PER_MINUTE,
    });
    if (!allowed) {
      return c.json({ code: "rate_limited", message: "Too many tests. Try again later." }, 429);
    }
    const effective = effectiveTracing(deps.helm, await readStoredTracing(deps.db), deps.envelope);
    const raw = body.endpoint ?? effective.endpoint;
    if (raw === null || raw === "") {
      return c.json(
        { code: "endpoint_required", message: "Enter the collector's endpoint to test it." },
        400,
      );
    }
    const checked = await checkEndpoint(raw, deps.helm, deps.resolve);
    if (!checked.ok) return refuse(c, checked.refusal);
    let headers: Record<string, string> = {};
    if (body.headers !== undefined && body.headers.trim() !== "") {
      const parsed = parseHeaderInput(body.headers);
      if (!parsed.ok) return c.json({ code: "invalid_headers", message: parsed.message }, 400);
      headers = parsed.headers;
    } else if (body.headers === undefined && checked.endpoint === effective.endpoint) {
      // The stored headers go only to the endpoint they were stored for.
      headers = effective.headers;
    }
    const restricted = checked.endpoint !== (deps.helm.config.endpoint ?? null);
    const report = await probeCollector(
      {
        endpoint: checked.endpoint,
        headers,
        ...(restricted ? { restrictTo: deps.helm.allowedEgress } : {}),
      },
      deps.resolve ? { resolve: deps.resolve } : {},
    );
    return c.json({ test: report });
  });

  return app;
}
