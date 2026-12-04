import { randomUUID } from "node:crypto";
import {
  MAX_SERVER_CALL_TOKEN_TTL_SECONDS,
  SERVER_CALL_AUDIENCE,
  SERVER_CALL_LIMITS,
  SERVER_CALL_PATH,
  SERVER_CALL_REASONING_EFFORT,
  SERVER_CALL_RESPONSE_FORMATS,
  SERVER_CALL_TOKEN_HEADER,
  withLegacyHeaderNames,
  serverCallOutputCapFor,
  serverCallRequestSchema,
  type ServerCallRequest,
  type ServerCallTokenPurpose,
} from "@kaiju/protocol";
import {
  loadSigningKey,
  signServerCallToken,
  signingKeyEnvName,
  type SessionSigningKey,
} from "@kaiju/session-token";
import {
  SpanKind,
  idAttributes,
  injectTraceHeaders,
  runParentContext,
  sessionAttributes,
  trace,
  withSpan,
} from "@kaiju/telemetry";
import { readCapped } from "../http/read-capped.js";

/**
 * The server's own model calls (KOBE-219 titles, KOBE-222 follow-ups) through the model gateway,
 * per the KOBE-234 contract (docs/design/server-model-calls.md): one `POST /v1/chat/completions`
 * per call, authenticated by a server-call token minted right before it (TTL 30 s, bound to the
 * purpose, team, member, thread, run, model and output cap) in `x-kaiju-server-call`, alone. No
 * session token, run token, run id or provider key is ever sent: the gateway forwards with the
 * member's virtual key, as for sandbox calls. Non-streaming, no retries, no redirects; the caller's
 * signal bounds the whole call. Failures carry a short code only (the gateway's, or the status),
 * never response text.
 */

/** Largest reply read (a title or three follow-ups are far smaller). */
const MAX_REPLY_BYTES = 64 * 1024;
/** The extractor's reply (KOBE-393): up to 16k output tokens of JSON. */
const MAX_LEARN_REPLY_BYTES = 256 * 1024;
const replyCap = (purpose: ServerCallTokenPurpose): number =>
  purpose === "memory_learn" ? MAX_LEARN_REPLY_BYTES : MAX_REPLY_BYTES;
const CODE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The server-call token key (Ed25519 since KOBE-521): the `kobe.model-gateway` session-token
 * private key, held by the server only; the gateway verifies with its public half. Server-call
 * tokens carry their own signed `typ` (`ksc2`) and audience. Undefined when unset or unreadable.
 */
export function serverCallKeyFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): SessionSigningKey | undefined {
  const name = signingKeyEnvName("kobe.model-gateway");
  const pem = env[name];
  if (!pem?.trim()) return undefined;
  try {
    return loadSigningKey(pem, name);
  } catch {
    return undefined;
  }
}

/**
 * A failed server call: `code` is safe to log (no content, no credentials). A reply the call
 * cannot use is one too: `empty_content` (no text, e.g. a reasoning model spent its allowance
 * thinking), `truncated` (`finish_reason: length`: never saved, the text may stop mid-word),
 * `bad_reply` (not a chat completion); the epilogue adds `schema_reject` for text that does not
 * make a title. `model` is the call's model, for the log.
 */
export class ServerCallError extends Error {
  readonly model: string | undefined;

  constructor(
    readonly code: string,
    readonly status?: number,
    options?: ErrorOptions & { readonly model?: string },
  ) {
    super(`server call failed: ${code}`, options);
    this.name = "ServerCallError";
    this.model = options?.model;
  }

  /** The reply came back but cannot be used (logged as `server call skipped`, not a failure). */
  get unusable(): boolean {
    return UNUSABLE.has(this.code);
  }
}

/** Skips, not failures: an unusable reply, or nothing to call with (`threads/title-source.ts`). */
const UNUSABLE = new Set([
  "empty_content",
  "truncated",
  "bad_reply",
  "schema_reject",
  "titled",
  "no_thread",
  // The gateway's 80 % backstop for follow-ups (KOBE-222 review N3): a designed skip.
  "budget_soft_limit",
  "no_lease",
  "no_model",
  "no_message",
]);

export interface ServerCallInput {
  /** Titles, follow-ups (KOBE-234), or the skill eval judge (KOBE-326). */
  readonly purpose: ServerCallTokenPurpose;
  readonly teamId: string;
  /** The member whose run triggered the call, or who asked for it (budget line and virtual key). */
  readonly userId: string;
  /** The thread and its completed run that triggered the call; neither for a run-less purpose. */
  readonly threadId?: string;
  /** The completed run that triggered the call (absent only for `RUNLESS_SERVER_CALL_PURPOSES`). */
  readonly runId?: string;
  /** `<gateway provider>/<model>`: the thread's resolved model. */
  readonly model: string;
  /**
   * The site catalog marks the model as reasoning (`model_catalog.reasoning`): the call asks for
   * `reasoning_effort: low` and may use the purpose's reasoning headroom (KOBE-219 review H1).
   */
  readonly reasoning: boolean;
  readonly messages: ServerCallRequest["messages"];
  /**
   * The learning pass the call serves (`memory_learn` only, KOBE-393): the token's `pass_id`. The
   * claims schema refuses it on any other purpose, and its absence on `memory_learn`.
   */
  readonly passId?: string;
  /**
   * The model's catalog `max_output_tokens`: clamps the output cap (`serverCallOutputCapFor`).
   * Only a learning pass passes it (the gateway clamps that purpose alone, KOBE-391).
   */
  readonly catalogMaxOutputTokens?: number | null;
  /**
   * Ask for the purpose's structured-output format (`SERVER_CALL_RESPONSE_FORMATS`: the eval
   * judge's verdict, the extractor's reply), where the caller knows the provider supports it.
   */
  readonly structured?: boolean;
  /**
   * Told how the model ended its reply, before the text is returned or refused (KOBE-883: the
   * learning pass logs it when a reply cannot be used). Never given the text itself.
   */
  readonly onReply?: (reply: ServerCallReplyInfo) => void;
  /** Bounds the whole call (the purpose's `timeout_ms`). */
  readonly signal: AbortSignal;
}

/** How a completion ended: its `finish_reason` (null when absent) and its text's length. */
export interface ServerCallReplyInfo {
  readonly finishReason: string | null;
  readonly chars: number;
}

export interface ServerCallClient {
  /** The reply's text (first choice); throws {@link ServerCallError}. */
  complete(input: ServerCallInput): Promise<string>;
}

export interface ServerCallClientOptions {
  /** The gateway's in-cluster origin (`KAIJU_MODEL_GATEWAY_URL`). */
  readonly url: string;
  /** From {@link serverCallKeyFromEnv}. */
  readonly key: SessionSigningKey;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
}

/** The claims a token binds (every server call, chat or embeddings). */
export type ServerCallTokenInput = Pick<
  ServerCallInput,
  | "purpose"
  | "teamId"
  | "userId"
  | "threadId"
  | "runId"
  | "model"
  | "reasoning"
  | "passId"
  | "catalogMaxOutputTokens"
>;

/** The call's output cap, in the token and the body alike. */
const outputCap = (input: ServerCallTokenInput): number =>
  serverCallOutputCapFor(
    input.purpose,
    input.reasoning,
    input.purpose === "memory_learn" ? input.catalogMaxOutputTokens : undefined,
  );

/** A server-call token for one call, minted right before it (also `embedding-client.ts`). */
export function mintToken(key: SessionSigningKey, input: ServerCallTokenInput, now: Date): string {
  const iat = Math.floor(now.getTime() / 1000);
  return signServerCallToken(key, {
    iss: "kobe-server",
    aud: SERVER_CALL_AUDIENCE,
    purpose: input.purpose,
    team_id: input.teamId,
    user_id: input.userId,
    // Both or neither: the claims schema refuses a run-bound purpose without them and a run-less
    // one with them (KOBE-564), so a caller's mistake fails here, before anything is sent.
    ...(input.threadId === undefined ? {} : { thread_id: input.threadId }),
    ...(input.runId === undefined ? {} : { run_id: input.runId }),
    ...(input.passId === undefined ? {} : { pass_id: input.passId }),
    model: input.model,
    max_output_tokens: outputCap(input),
    iat,
    exp: iat + MAX_SERVER_CALL_TOKEN_TTL_SECONDS,
    jti: randomUUID(),
  });
}

function bodyOf(input: ServerCallInput): ServerCallRequest {
  const format =
    input.structured && (input.purpose === "eval_judge" || input.purpose === "memory_learn")
      ? { response_format: SERVER_CALL_RESPONSE_FORMATS[input.purpose] }
      : {};
  return serverCallRequestSchema.parse({
    model: input.model,
    messages: input.messages,
    max_tokens: outputCap(input),
    temperature: SERVER_CALL_LIMITS[input.purpose].temperature,
    stream: false,
    ...(input.reasoning ? { reasoning_effort: SERVER_CALL_REASONING_EFFORT } : {}),
    ...format,
  });
}

export function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The gateway's refusal code (OpenAI shape `{error: {code | type}}`), else the status. */
export function refusalCode(json: unknown, status: number): string {
  const error = (json as { error?: { code?: unknown; type?: unknown } } | undefined)?.error;
  const code = typeof error?.code === "string" ? error.code : error?.type;
  return typeof code === "string" && CODE.test(code) ? code : `http_${status}`;
}

type Reply = (
  { readonly kind: "text"; readonly text: string } | { readonly kind: UnusableCode }
) & { readonly info?: ServerCallReplyInfo };
type UnusableCode = "empty_content" | "truncated" | "bad_reply";

const FINISH = /^[a-z_]{1,40}$/;

/** The first choice's text, or why it cannot be used (never its content). */
function replyOf(json: unknown): Reply {
  const choices = (json as { choices?: unknown } | undefined)?.choices;
  const choice = Array.isArray(choices)
    ? (choices[0] as { message?: { content?: unknown }; finish_reason?: unknown } | undefined)
    : undefined;
  if (!choice?.message) return { kind: "bad_reply" };
  const content = choice.message.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map((p: { type?: unknown; text?: unknown }) =>
              p?.type === "text" && typeof p.text === "string" ? p.text : "",
            )
            .join("")
        : "";
  const finish = choice.finish_reason;
  const info = {
    finishReason: typeof finish === "string" && FINISH.test(finish) ? finish : null,
    chars: text.length,
  };
  if (finish === "length") return { kind: "truncated", info };
  if (content === null || content === undefined) return { kind: "empty_content", info };
  if (typeof content !== "string" && !Array.isArray(content)) return { kind: "bad_reply", info };
  return text.trim() === "" ? { kind: "empty_content", info } : { kind: "text", text, info };
}

async function post(
  doFetch: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
): Promise<Response> {
  try {
    return await doFetch(url, { method: "POST", headers, body, signal, redirect: "manual" });
  } catch (err) {
    throw new ServerCallError(signal.aborted ? "timeout" : "unreachable", undefined, {
      cause: err,
    });
  }
}

export function createServerCallClient(options: ServerCallClientOptions): ServerCallClient {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const endpoint = new URL(SERVER_CALL_PATH, options.url).toString();
  return {
    complete(input) {
      const ids = {
        teamId: input.teamId,
        userId: input.userId,
        threadId: input.threadId,
        runId: input.runId,
      };
      // In the triggering run's trace and the thread's session (KOBE-274 ac-6); the gateway's
      // span for the call hangs under the run's root too. A run-less call (KOBE-564) starts its
      // own trace, under the member's id only.
      const cause = trace.getActiveSpan()?.spanContext();
      return withSpan(
        `server_call.${input.purpose}`,
        {
          kind: SpanKind.CLIENT,
          ...(input.runId === undefined ? {} : { parent: runParentContext(input.runId) }),
          ...(cause && trace.isSpanContextValid(cause) ? { links: [{ context: cause }] } : {}),
          attributes: {
            ...idAttributes(ids),
            ...(input.threadId === undefined
              ? {}
              : sessionAttributes({ threadId: input.threadId, userId: input.userId })),
            "kaiju.usage_kind": input.purpose,
          },
        },
        async () => {
          const body = JSON.stringify(bodyOf(input));
          // Minted right before the call, sent once, never stored or logged.
          // Under both header names for one release: an old gateway pod reads it (KOBE-749/754).
          const headers = injectTraceHeaders(
            withLegacyHeaderNames({
              "content-type": "application/json",
              [SERVER_CALL_TOKEN_HEADER]: mintToken(options.key, input, now()),
            }),
          );
          const res = await post(doFetch, endpoint, headers, body, input.signal);
          let text: string | undefined;
          try {
            text = await readCapped(res, replyCap(input.purpose));
          } catch {
            throw new ServerCallError(input.signal.aborted ? "timeout" : "unreadable", res.status, {
              model: input.model,
            });
          }
          const json = parseJson(text);
          const model = { model: input.model };
          if (!res.ok) throw new ServerCallError(refusalCode(json, res.status), res.status, model);
          const reply = replyOf(json);
          if (reply.info) input.onReply?.(reply.info);
          if (reply.kind !== "text") throw new ServerCallError(reply.kind, res.status, model);
          return reply.text;
        },
      );
    },
  };
}
