import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { apiKeyHeaders, oauthHeaders } from "./credentials.js";
import { keyMatches } from "./internal-key.js";
import { logger } from "./logger.js";
import type { ProtocolMismatchReporter } from "./protocol-mismatch.js";
import { checkRegisteredEndpoint, type RegisteredUrlLookup } from "./registered-url.js";
import { watchProtocol } from "./stored-protocol.js";
import { parseTaskState, TASK_ID_MAX } from "./tasks.js";
import type { UpstreamClient } from "./upstream.js";

/**
 * The server's poll and cancel of a parked connector task (KOBE-987, MCP-5):
 * `POST /internal/v1/tasks {connector_id, url, method, task_id, api_key? | access_token?}`.
 * Internal listener only (KOBE-693), with the server's routes key; the URL must be the
 * connector's registered one. The member's credential (revealed by the server for the task's
 * member) goes only to the upstream. Answers:
 * - `tasks/get`: `{ok: true, task: {status, status_message?, poll_interval_ms?, result?, error?}}`
 * - `tasks/cancel`: `{ok: true}`
 * - `{ok: false, failure, code?, message?}`: the upstream refused or could not be reached;
 *   `task_invalid` when its `tasks/get` answer was not a task.
 */
export interface TaskRequestDeps {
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
    method: z.enum(["tasks/get", "tasks/cancel"]),
    task_id: z
      .string()
      .max(TASK_ID_MAX)
      .regex(/^[\x21-\x7e]+$/),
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

export function taskRequestRoutes(deps: TaskRequestDeps): Hono {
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
        logger.warn("connector registry unavailable: task request refused");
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
      const result = await deps.upstream.taskRequest(
        { url: b.url, headers, signal: AbortSignal.timeout(deps.timeoutMs), ...watch.session },
        { method: b.method, taskId: b.task_id },
      );
      watch.settle(result);
      if (!result.ok) {
        return c.json(
          result.failure === "rpc_error"
            ? { ok: false, failure: "rpc_error", code: result.code, message: result.message }
            : { ok: false, failure: result.failure },
        );
      }
      if (b.method === "tasks/cancel") return c.json({ ok: true });
      const task = parseTaskState(result.result);
      if (task === undefined) return c.json({ ok: false, failure: "task_invalid" });
      return c.json({
        ok: true,
        task: {
          status: task.status,
          ...(task.statusMessage === undefined ? {} : { status_message: task.statusMessage }),
          ...(task.pollIntervalMs === undefined ? {} : { poll_interval_ms: task.pollIntervalMs }),
          ...(task.result === undefined ? {} : { result: task.result }),
          ...(task.error === undefined ? {} : { error: task.error }),
        },
      });
    },
  );
  return app;
}
