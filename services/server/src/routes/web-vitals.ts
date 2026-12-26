import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { kaijuMetrics, recordSpan } from "@kaiju/telemetry";
import { z } from "zod";
import type { AuthVariables } from "../auth/session.js";
import { createRateLimiter, type RateLimiter } from "../sandbox/rate-limit.js";
import { invalidRequest, parseBody } from "../http/request.js";
import { webRouteOf } from "./web-routes.js";

/**
 * Web Vitals from the browser (KOBE-525): `POST /v1/telemetry/web-vitals`, mounted on
 * `/v1/telemetry` behind the session check. Each report becomes one span on the server's
 * telemetry (OTLP → the trace backend), named `web.vital <metric> <route>` and lasting the
 * metric's value, so percentiles per route need only span names and times. Metadata only: the
 * route template (ids folded), the metric, its rating; never the user's content or ids.
 *
 * KOBE-1082: the core vitals also go to Prometheus, `kaiju_web_vital_seconds{metric,route}` and
 * `kaiju_web_vital_cls_ratio{route}`, so field INP and LCP need no trace backend. Their `route`
 * is the page's pattern from `web-routes.ts` (`other` for no page) and `metric` one of
 * `HISTOGRAM_VITALS`, so neither label can grow with what a browser sends. Unknown metric names
 * are dropped, not refused, so a newer browser library never costs the rest of a batch.
 */

export const WEB_VITAL_NAMES = [
  "TTFB",
  "FCP",
  "LCP",
  "INP",
  "CLS",
  "FID",
  "Next.js-hydration",
  "Next.js-route-change-to-render",
  "Next.js-render",
] as const;

/** Vitals with a Prometheus histogram (seconds); CLS has its own, the rest stay spans only. */
export const HISTOGRAM_VITALS: ReadonlySet<WebVitalName> = new Set(["TTFB", "FCP", "LCP", "INP"]);

export type WebVitalName = (typeof WEB_VITAL_NAMES)[number];
const KNOWN_VITALS: ReadonlySet<string> = new Set(WEB_VITAL_NAMES);
const isKnownVital = (name: string): name is WebVitalName => KNOWN_VITALS.has(name);

/** A batch of a few reports fits easily; anything larger is not the web's reporter. */
export const WEB_VITALS_MAX_BODY = 4 * 1024;
const MAX_REPORTS = 20;
/** Longest value accepted (ms): ten minutes. */
const MAX_VALUE = 600_000;
/** CLS is a unitless score: its span lasts 1000 × the score (milli-CLS). */
const CLS_SCALE = 1000;
const MAX_SEGMENTS = 8;
const SEGMENT = /^[a-z][a-z0-9-]{0,39}$/;
const PLACEHOLDER = /^\[(\.\.\.)?[a-zA-Z]{1,16}\]$/;

/** Per user: a page reports a handful of metrics per navigation. */
const WEB_VITALS_RATE = { capacity: 60, refillPerSecond: 1 };

const reportSchema = z.strictObject({
  // Any short name; unknown ones are dropped after parsing (KOBE-1082).
  name: z.string().min(1).max(64),
  value: z.number().finite().min(0).max(MAX_VALUE),
  route: z.string().min(1).max(256),
  rating: z.enum(["good", "needs-improvement", "poor"]).optional(),
  navigation_type: z
    .enum(["navigate", "reload", "back-forward", "back-forward-cache", "prerender", "restore"])
    .optional(),
});

const bodySchema = z.strictObject({ reports: z.array(reportSchema).min(1).max(MAX_REPORTS) });

/**
 * A page path as a route template: query and hash dropped, every segment that is not a plain
 * lowercase word or a `[param]` placeholder becomes `[id]`; anything else is `other`.
 */
export function normalizeRoute(path: string): string {
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  if (!bare.startsWith("/")) return "other";
  const segments = bare.split("/").filter((s) => s !== "");
  if (segments.length > MAX_SEGMENTS) return "other";
  const kept = segments.map((s) =>
    (SEGMENT.test(s) && !/\d{3,}/.test(s)) || PLACEHOLDER.test(s) ? s : "[id]",
  );
  return `/${kept.join("/")}`;
}

/** One report as a Prometheus observation: seconds for the timings, the raw score for CLS. */
function recordVitalMetric(name: WebVitalName, value: number, template: string): void {
  const route = webRouteOf(template);
  if (name === "CLS") kaijuMetrics.webVitalLayoutShift.observe({ route }, value);
  else if (HISTOGRAM_VITALS.has(name)) {
    kaijuMetrics.webVitalDuration.observe({ metric: name, route }, value / 1000);
  }
}

export interface WebVitalsOptions {
  readonly limiter?: RateLimiter;
  readonly now?: () => number;
}

export function webVitalsRoutes(
  options: WebVitalsOptions = {},
): Hono<{ Variables: AuthVariables }> {
  const limiter = options.limiter ?? createRateLimiter(WEB_VITALS_RATE);
  const now = options.now ?? Date.now;
  const app = new Hono<{ Variables: AuthVariables }>();
  app.post(
    "/web-vitals",
    bodyLimit({
      maxSize: WEB_VITALS_MAX_BODY,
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
      if (!body) return invalidRequest(c, "Send {reports: [{name, value, route}]}.");
      const end = now();
      for (const report of body.reports) {
        const name = report.name;
        if (!isKnownVital(name)) continue;
        const route = normalizeRoute(report.route);
        recordVitalMetric(name, report.value, route);
        const ms = name === "CLS" ? report.value * CLS_SCALE : report.value;
        recordSpan(`web.vital ${name} ${route}`, {
          startTime: end - ms,
          endTime: end,
          attributes: {
            "kaiju.web_vital.name": name,
            "kaiju.web_vital.value": report.value,
            "http.route": route,
            ...(report.rating === undefined ? {} : { "kaiju.web_vital.rating": report.rating }),
            ...(report.navigation_type === undefined
              ? {}
              : { "kaiju.web_vital.navigation_type": report.navigation_type }),
          },
        });
      }
      return c.body(null, 204);
    },
  );
  return app;
}
