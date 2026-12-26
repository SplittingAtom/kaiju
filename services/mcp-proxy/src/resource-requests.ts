import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { apiKeyHeaders, oauthHeaders } from "./credentials.js";
import { keyMatches } from "./internal-key.js";
import { logger } from "./logger.js";
import type { ProtocolMismatchReporter } from "./protocol-mismatch.js";
import { checkRegisteredEndpoint, type RegisteredUrlLookup } from "./registered-url.js";
import { MAX_TEMPLATES_LISTED } from "./resources.js";
import { watchProtocol } from "./stored-protocol.js";
import type { UpstreamClient } from "./upstream.js";

/**
 * The server's connector resource probe (KOBE-1120, RS-2; called by RS-1's refresh,
 * `services/server/src/connectors/probe.ts` `resources()`):
 * `POST /internal/v1/resources {connector_id, url, method, api_key? | access_token?}`.
 * Internal listener only (KOBE-693), with the server's routes key; the URL must be the
 * connector's registered one; the credential is the probe's (site key or a Site admin's own).
 * Answers:
 * - `resources/list`: `{ok: true, count, truncated}`: entries counted over at most 20 pages,
 *   never passed on (listed resources are data, often per member: CR-2);
 * - `resources/templates/list`: `{ok: true, templates, invalid, truncated}`: at most 20 pages and
 *   200 templates, `_meta` and icons dropped, `ui://` left out (the server checks and pins them);
 * - `{ok: false, failure, code?}`: the upstream refused (`rpc_error` -32601: no resources) or
 *   could not be reached.
 */
export interface ResourceRequestDeps {
  readonly internalKey: string;
  readonly upstream: UpstreamClient;
  readonly timeoutMs: number;
  readonly registeredUrl: RegisteredUrlLookup;
  readonly reportProtocolMismatch?: ProtocolMismatchReporter;
}

const bodySchema = z
  .strictObject({
    connector_id: z.uuid(),
    url: z.string().min(1).max(2048),
    method: z.enum(["resources/list", "resources/templates/list"]),
    api_key: z
      .string()
      .regex(/^[\x21-\x7e]{1,2048}$/)
      .optional(),
    access_token: z
      .string()
      .regex(/^[\x21-\x7e]{1,8192}$/)
      .optional(),
  })
  .refine((b) => b.api_key === undefined || b.access_token === undefined);

export function resourceRequestRoutes(deps: ResourceRequestDeps): Hono {
  const app = new Hono();
  app.post(
    "/",
    bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ code: "too_large" }, 413) }),
    async (c) => {
      c.header("Cache-Control", "no-store");
      if (!keyMatches(c.req.header("authorization"), deps.internalKey)) {
        return c.json({ code: "unauthorized" }, 401);
      }
      const body = bodySchema.safeParse(await c.req.json().catch(() => undefined));
      if (!body.success) return c.json({ code: "invalid_request" }, 400);
      const b = body.data;
      const { check, protocol } = await checkRegisteredEndpoint(
        deps.registeredUrl,
        b.connector_id,
        b.url,
      );
      if (check === "unavailable") {
        logger.warn("connector registry unavailable: resource probe refused");
        return c.json({ code: "registry_unavailable" }, 503);
      }
      if (check === "not_registered") return c.json({ code: "url_not_registered" }, 403);
      const headers =
        b.api_key !== undefined
          ? apiKeyHeaders(b.api_key)
          : b.access_token !== undefined
            ? oauthHeaders(b.access_token)
            : {};
      const watch = watchProtocol(protocol, () => deps.reportProtocolMismatch?.(b.connector_id));
      const counting = b.method === "resources/list";
      const result = await deps.upstream.resourceRequest(
        {
          url: b.url,
          kind: "probe",
          headers,
          signal: AbortSignal.timeout(deps.timeoutMs),
          ...watch.session,
        },
        counting
          ? { method: b.method, maxEntries: 0, countOnly: true }
          : { method: b.method, maxEntries: MAX_TEMPLATES_LISTED },
      );
      watch.settle(result);
      if (!result.ok) {
        return c.json(
          result.failure === "rpc_error"
            ? { ok: false, failure: "rpc_error", code: result.code }
            : { ok: false, failure: result.failure },
        );
      }
      const truncated = result.result.truncated === true;
      return c.json(
        counting
          ? { ok: true, count: result.result.count ?? 0, truncated }
          : {
              ok: true,
              templates: result.result.entries ?? [],
              invalid: result.result.invalid ?? 0,
              truncated,
            },
      );
    },
  );
  return app;
}
