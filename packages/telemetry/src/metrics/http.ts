import type { IncomingMessage, ServerResponse } from "node:http";
import type { MiddlewareHandler } from "hono";
import { kaijuMetrics } from "./catalog.js";

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const methodLabel = (m: string | undefined) =>
  m && METHODS.has(m.toUpperCase()) ? m.toUpperCase() : "OTHER";

function record(method: string | undefined, route: string, status: number, startedAt: bigint) {
  const seconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
  const m = methodLabel(method);
  kaijuMetrics.httpRequests.inc({ method: m, route, status });
  kaijuMetrics.httpRequestDuration.observe({ method: m, route }, seconds);
}

/** When `honoMetrics` first saw each request (KOBE-1085), for handlers that time their own steps. */
const startedAtOf = new WeakMap<Request, bigint>();

/**
 * The `process.hrtime.bigint()` at which `honoMetrics` saw this request, so a handler can tell how
 * long the middleware in front of it took; undefined when the middleware is not mounted.
 */
export function requestStartedAt(request: Request): bigint | undefined {
  return startedAtOf.get(request);
}

/**
 * HTTP request count and latency by method, route template and status (KOBE-854). The route is
 * Hono's matched template (never the raw path: ids stay out of labels); unmatched requests are
 * `unmatched`. Streaming responses count when their headers are sent.
 */
export function honoMetrics(): MiddlewareHandler {
  return async (c, next) => {
    const startedAt = process.hrtime.bigint();
    startedAtOf.set(c.req.raw, startedAt);
    try {
      await next();
    } catch (error) {
      record(c.req.method, routeOf(c.req.routePath), 500, startedAt);
      throw error;
    }
    record(c.req.method, routeOf(c.req.routePath), c.res.status, startedAt);
  };
}

const routeOf = (route: string | undefined) =>
  route && route !== "/*" && route !== "*" ? route : "unmatched";

/**
 * The same for a `node:http` listener (the model gateway): `route` is a fixed label the handler
 * chose (never the path). Counted when the response closes.
 */
export function countNodeRequest(req: IncomingMessage, res: ServerResponse, route: string): void {
  const startedAt = process.hrtime.bigint();
  res.once("close", () => {
    record(req.method, route, res.writableFinished ? res.statusCode : 499, startedAt);
  });
}
