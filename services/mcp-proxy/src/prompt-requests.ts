import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { apiKeyHeaders, oauthHeaders } from "./credentials.js";
import { keyMatches } from "./internal-key.js";
import { logger } from "./logger.js";
import { completionValues, promptText } from "./prompts.js";
import type { ProtocolMismatchReporter } from "./protocol-mismatch.js";
import { checkRegisteredEndpoint, type RegisteredUrlLookup } from "./registered-url.js";
import { watchProtocol } from "./stored-protocol.js";
import type { PromptRequest, UpstreamClient } from "./upstream.js";

/**
 * The server's connector prompt requests (KOBE-988, MCP-6):
 * `POST /internal/v1/prompts {connector_id, url, method, …, api_key? | access_token?}`.
 * Internal listener only (KOBE-693), with the server's routes key; the URL must be the
 * connector's registered one. Sandboxes never reach this (and `/v1/mcp` refuses `prompts/*`).
 * Answers:
 * - `prompts/list`: `{ok: true, prompts, invalid, truncated}` (entries bounded, checked again and
 *   pinned by the server);
 * - `prompts/get`: `{ok: true, text}` or `{ok: false, failure: "prompt_refused", reason}` when the
 *   result is not plain user text (an embedded resource, an image, an assistant message, too large);
 * - `completion/complete`: `{ok: true, values, has_more}`;
 * - `{ok: false, failure, code?, message?}`: the upstream refused or could not be reached.
 */
export interface PromptRequestDeps {
  readonly internalKey: string;
  readonly upstream: UpstreamClient;
  readonly timeoutMs: number;
  readonly registeredUrl: RegisteredUrlLookup;
  readonly reportProtocolMismatch?: ProtocolMismatchReporter;
}

const name = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\x21-\x7e]+$/);
const argName = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);
const values = z.record(argName, z.string().max(4096)).refine((r) => Object.keys(r).length <= 32);
const credentials = {
  api_key: z
    .string()
    .regex(/^[\x21-\x7e]{1,2048}$/)
    .optional(),
  access_token: z
    .string()
    .regex(/^[\x21-\x7e]{1,8192}$/)
    .optional(),
};
const target = { connector_id: z.uuid(), url: z.string().min(1).max(2048) };

const bodySchema = z
  .discriminatedUnion("method", [
    z.strictObject({ ...target, ...credentials, method: z.literal("prompts/list") }),
    z.strictObject({
      ...target,
      ...credentials,
      method: z.literal("prompts/get"),
      name,
      arguments: values,
    }),
    z.strictObject({
      ...target,
      ...credentials,
      method: z.literal("completion/complete"),
      name,
      argument: z.strictObject({ name: argName, value: z.string().max(4096) }),
      context: values.optional(),
    }),
  ])
  .refine((b) => b.api_key === undefined || b.access_token === undefined);

type Body = z.infer<typeof bodySchema>;

function requestOf(b: Body): PromptRequest {
  switch (b.method) {
    case "prompts/list":
      return { method: "prompts/list" };
    case "prompts/get":
      return { method: "prompts/get", name: b.name, arguments: b.arguments };
    case "completion/complete":
      return {
        method: "completion/complete",
        name: b.name,
        argument: b.argument,
        ...(b.context === undefined ? {} : { context: b.context }),
      };
  }
}

function answerOf(method: Body["method"], result: Record<string, unknown>) {
  switch (method) {
    case "prompts/list":
      return {
        ok: true,
        prompts: result.prompts,
        invalid: result.invalid,
        truncated: result.truncated,
      };
    case "prompts/get": {
      const text = promptText(result);
      return text.ok
        ? { ok: true, text: text.text }
        : { ok: false, failure: "prompt_refused", reason: text.reason };
    }
    case "completion/complete": {
      const c = completionValues(result);
      return { ok: true, values: c.values, has_more: c.hasMore };
    }
  }
}

export function promptRequestRoutes(deps: PromptRequestDeps): Hono {
  const app = new Hono();
  app.post(
    "/",
    bodyLimit({ maxSize: 192 * 1024, onError: (c) => c.json({ code: "too_large" }, 413) }),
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
        logger.warn("connector registry unavailable: prompt request refused");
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
      const result = await deps.upstream.promptRequest(
        { url: b.url, headers, signal: AbortSignal.timeout(deps.timeoutMs), ...watch.session },
        requestOf(b),
      );
      watch.settle(result);
      if (!result.ok) {
        return c.json(
          result.failure === "rpc_error"
            ? { ok: false, failure: "rpc_error", code: result.code, message: result.message }
            : { ok: false, failure: result.failure },
        );
      }
      return c.json(answerOf(b.method, result.result));
    },
  );
  return app;
}
