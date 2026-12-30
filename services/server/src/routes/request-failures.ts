import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { kaijuMetrics } from "@kaiju/telemetry";
import type { Logger } from "pino";
import { z } from "zod";
import type { AuthVariables } from "../auth/session.js";
import { invalidRequest, parseBody } from "../http/request.js";
import { logger as rootLogger } from "../logger.js";
import { createRateLimiter, type RateLimiter } from "../sandbox/rate-limit.js";
import { normalizeRoute } from "./web-vitals.js";

/**
 * Request failures from the browser (KOBE-1155): `POST /v1/telemetry/request-failures`, mounted
 * on `/v1/telemetry` behind the session check. The web reports a request to Kaiju that got no
 * HTTP answer (status 0: reset, refused, no response), after its one retry (`network`, what the
 * member saw as "Kaiju is unreachable") or answered by that retry (`recovered`). Aborts are never
 * reported. Each report counts in `kaiju_web_request_failures_total{kind,method,route}` (route: the
 * API area, from a fixed list) and is logged (warn for `network`, info for `recovered`) with the
 * folded API route, the page's route, whether the browser was online and the page visible, and the
 * attempt's duration: metadata only, never ids, queries or bodies.
 */

/** Kaiju's API areas (the first path segment under /v1): the metric's only route values. */
const API_AREAS: ReadonlySet<string> = new Set([
  "agent-questions",
  "agents",
  "approvals",
  "artifacts",
  "connector-grants",
  "connector-prompts",
  "connector-resources",
  "context-starters",
  "dictation",
  "egress",
  "elicitations",
  "eval-cases",
  "files",
  "me",
  "memory",
  "model-logos",
  "notifications",
  "oauth",
  "projects",
  "runs",
  "schedules",
  "scim",
  "setup",
  "site",
  "site-credentials",
  "skill-evals",
  "skills",
  "team",
  "telemetry",
  "thread-folders",
  "threads",
  "uploads",
  "workspace",
]);

/** The metric's route label: `/v1/<area>` for a known area, `/api/auth`, else `other`. */
export function apiAreaOf(route: string): string {
  const [first, second] = route.split("/").filter((s) => s !== "");
  if (first === "api" && second === "auth") return "/api/auth";
  if (first === "v1" && second !== undefined && API_AREAS.has(second)) return `/v1/${second}`;
  return "other";
}

export const REQUEST_FAILURES_MAX_BODY = 8 * 1024;
const MAX_REPORTS = 20;
/** Per member: a page in trouble reports a few failures a minute; more is not the web's reporter. */
const REQUEST_FAILURES_RATE = { capacity: 40, refillPerSecond: 0.5 };

const reportSchema = z.strictObject({
  kind: z.enum(["network", "recovered"]),
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
  route: z.string().min(1).max(256),
  page: z.string().min(1).max(256),
  online: z.boolean(),
  visible: z.boolean(),
  ms: z.number().finite().min(0).max(3_600_000),
});

const bodySchema = z.strictObject({ reports: z.array(reportSchema).min(1).max(MAX_REPORTS) });

export interface RequestFailureOptions {
  readonly limiter?: RateLimiter;
  readonly log?: Pick<Logger, "warn" | "info">;
}

export function requestFailureRoutes(
  options: RequestFailureOptions = {},
): Hono<{ Variables: AuthVariables }> {
  const limiter = options.limiter ?? createRateLimiter(REQUEST_FAILURES_RATE);
  const log = options.log ?? rootLogger.child({ source: "web-request-failures" });
  const app = new Hono<{ Variables: AuthVariables }>();
  app.post(
    "/request-failures",
    bodyLimit({
      maxSize: REQUEST_FAILURES_MAX_BODY,
      onError: (c) => c.json({ code: "too_large", message: "The request is too large." }, 413),
    }),
    async (c) => {
      const waitMs = limiter.take(c.get("user").id);
      if (waitMs > 0) {
        c.header("Retry-After", String(Math.ceil(waitMs / 1000)));
        return c.json(
          { code: "rate_limited", message: "Too many requests. Try again later." },
          429,
        );
      }
      const body = await parseBody(c, bodySchema);
      if (!body) {
        return invalidRequest(
          c,
          "Send {reports: [{kind, method, route, page, online, visible, ms}]}.",
        );
      }
      for (const r of body.reports) {
        const apiRoute = normalizeRoute(r.route);
        kaijuMetrics.webRequestFailures.inc({
          kind: r.kind,
          method: r.method,
          route: apiAreaOf(apiRoute),
        });
        const fields = {
          kind: r.kind,
          method: r.method,
          apiRoute,
          page: normalizeRoute(r.page),
          online: r.online,
          visible: r.visible,
          ms: Math.round(r.ms),
        };
        if (r.kind === "network")
          log.warn(fields, "a browser request got no answer (shown as unreachable)");
        else log.info(fields, "a browser request got no answer; its retry did");
      }
      return c.body(null, 204);
    },
  );
  return app;
}
