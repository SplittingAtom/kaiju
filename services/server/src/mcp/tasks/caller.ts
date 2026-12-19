import { CONNECTOR_TASK_MESSAGE_MAX } from "@kaiju/protocol";
import { z } from "zod";
import { readCapped } from "../../http/read-capped.js";

/**
 * The server's client for mcp-proxy's `POST /internal/v1/tasks` (KOBE-987): polls (`tasks/get`)
 * or cancels (`tasks/cancel`) a parked connector task with the task member's credential, over
 * the proxy's internal port (routes key). The credential goes only there.
 */
export interface TaskRequest {
  readonly connectorId: string;
  readonly url: string;
  readonly method: "tasks/get" | "tasks/cancel";
  readonly taskId: string;
  readonly credential?:
    | { readonly kind: "api_key"; readonly apiKey: string }
    | { readonly kind: "oauth"; readonly accessToken: string };
}

const taskSchema = z.object({
  status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
  status_message: z.string().max(CONNECTOR_TASK_MESSAGE_MAX).optional(),
  poll_interval_ms: z.number().int().nonnegative().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.number().int(), message: z.string().max(1000) }).optional(),
});
export type PolledTask = z.infer<typeof taskSchema>;

export type TaskAnswer =
  | { readonly ok: true; readonly task?: PolledTask | undefined }
  | { readonly ok: false; readonly failure: string; readonly code?: number | undefined };

const answerSchema = z.union([
  z.object({ ok: z.literal(true), task: taskSchema.optional() }),
  z.object({
    ok: z.literal(false),
    failure: z.string().regex(/^[a-z_]{1,32}$/),
    code: z.number().int().optional(),
  }),
]);

export interface TaskCaller {
  request(request: TaskRequest): Promise<TaskAnswer>;
}

/** The proxy caps upstream answers at 4 MiB; the server reads a little more than that. */
export const TASK_ANSWER_MAX_BYTES = 5 * 1024 * 1024;

export interface ProxyTaskCallerOptions {
  readonly baseUrl: string;
  readonly internalKey: string;
  readonly timeoutMs: number;
  readonly fetch?: typeof fetch;
}

const UNAVAILABLE: TaskAnswer = { ok: false, failure: "proxy_unavailable" };

export function createProxyTaskCaller(options: ProxyTaskCallerOptions): TaskCaller {
  const doFetch = options.fetch ?? fetch;
  return {
    async request(request) {
      const credential =
        request.credential === undefined
          ? {}
          : request.credential.kind === "api_key"
            ? { api_key: request.credential.apiKey }
            : { access_token: request.credential.accessToken };
      try {
        const res = await doFetch(`${options.baseUrl}/internal/v1/tasks`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.internalKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            connector_id: request.connectorId,
            url: request.url,
            method: request.method,
            task_id: request.taskId,
            ...credential,
          }),
          signal: AbortSignal.timeout(options.timeoutMs),
          redirect: "error",
        });
        if (res.status !== 200) {
          await res.body?.cancel();
          return UNAVAILABLE;
        }
        const text = await readCapped(res, TASK_ANSWER_MAX_BYTES);
        if (text === undefined) return { ok: false, failure: "too_large" };
        const parsed = answerSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : UNAVAILABLE;
      } catch {
        return UNAVAILABLE;
      }
    },
  };
}
