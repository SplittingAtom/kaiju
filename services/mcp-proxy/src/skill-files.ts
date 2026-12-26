import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { apiKeyHeaders, oauthHeaders } from "./credentials.js";
import { keyMatches } from "./internal-key.js";
import { logger } from "./logger.js";
import { probeFailure } from "./probe.js";
import type { ProtocolMismatchReporter } from "./protocol-mismatch.js";
import { checkRegisteredEndpoint, type RegisteredUrlLookup } from "./registered-url.js";
import { SKILL_MAX_FILES } from "./skills-entry.js";
import { watchProtocol } from "./stored-protocol.js";
import type { UpstreamClient } from "./upstream.js";

/**
 * A connector skill's files for the server (KOBE-1016, MS-A; spec docs/specs/mcp-skills.md §7):
 * `POST /internal/v1/skill-files {connector_id, url, uri, files, api_key | access_token}`. The
 * server asks once, when a Site admin opens a skill's review (MS-4), with the connector's admin
 * credential (MS-8). The proxy runs `skills/get` for `uri` and `resources/read` for each of
 * `files` that is in that entry's manifest, on the connector's registered URL only, and answers
 * `{ok: true, skill, files: [{uri, digest, size, mimeType?, base64}]}` with every file's size and
 * SHA-256 checked, or `{ok: false, failure, uri?}` with nothing read passed on. With no `files`
 * it reads nothing: the refresh's check whether a skill missing from a listing is gone
 * (`skill_not_found`) or the listing was partial (KOBE-1017, MS-B). Like the probe
 * and app calls it is served on the internal listener only (KOBE-693), with the routes key;
 * sandboxes cannot reach it, and `/v1/mcp` refuses `skills/*` (its `resources/*` serve only
 * decided connector resources, KOBE-1120, never skill files' own path).
 */
export interface SkillFilesDeps {
  readonly internalKey: string;
  readonly upstream: UpstreamClient;
  readonly timeoutMs: number;
  readonly registeredUrl: RegisteredUrlLookup;
  /** Asks the server for a re-probe when the stored protocol proved stale (KOBE-1012). */
  readonly reportProtocolMismatch?: ProtocolMismatchReporter;
}

const URI = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[\x21-\x7e]+$/);

/** 512 file URIs of 2 KiB each, plus the rest. */
export const SKILL_FILES_MAX_BODY = 1536 * 1024;

const bodySchema = z
  .strictObject({
    connector_id: z.uuid(),
    url: z.string().min(1).max(2048),
    uri: URI,
    // Empty: `skills/get` only, nothing read (the refresh asks whether a missing skill is gone,
    // KOBE-1017; spec §5.5).
    files: z.array(URI).max(SKILL_MAX_FILES),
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

export function skillFileRoutes(deps: SkillFilesDeps): Hono {
  const app = new Hono();
  app.post(
    "/",
    bodyLimit({
      maxSize: SKILL_FILES_MAX_BODY,
      onError: (c) => c.json({ code: "too_large" }, 413),
    }),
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
        logger.warn("connector registry unavailable: skill read refused");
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
      const outcome = await deps.upstream.readSkillFiles(
        { url: b.url, headers, signal: AbortSignal.timeout(deps.timeoutMs), ...watch.session },
        { uri: b.uri, files: b.files },
      );
      if (outcome.ok) {
        watch.settle({ ok: true, result: {} });
        return c.json({ ok: true, skill: outcome.skill, files: outcome.files });
      }
      if ("refusal" in outcome) {
        watch.settle({ ok: true, result: {} });
        return c.json({
          ok: false,
          failure: outcome.refusal,
          ...(outcome.uri === undefined ? {} : { uri: outcome.uri }),
        });
      }
      watch.settle(outcome.upstream);
      return c.json({ ok: false, failure: probeFailure(outcome.upstream.failure) });
    },
  );
  return app;
}
