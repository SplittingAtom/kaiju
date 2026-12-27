import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extractorReply } from "./fake-extractor.js";

/**
 * A fake model provider for tests and the k3d e2e suite (CI has no real provider keys): answers
 * the OpenAI chat API (also what Bifrost's Ollama and OpenAI-compatible providers speak), the
 * Anthropic Messages API and Gemini `generateContent`, streaming or not. Every reply names the
 * protocol it came through (`fake-openai: …`) and echoes the last user text, so a test can tell
 * which upstream answered. `GET /_seen` lists the credentials each request carried (e2e asserts
 * that provider keys arrive and sandbox credentials never do).
 *
 * Tool use (OpenAI chat API only, KOBE-39 e2e): a last user message `bash: <command>` is answered
 * with a `bash` tool call running `<command>`; once the tool's result comes back (a last message
 * with role `tool`) the reply is `fake-openai: tool said: <the result's text, one line>`.
 *
 * `tool: <name> <JSON>` is answered with a call of that tool (e.g. `create_artifact`, KOBE-131).
 *
 * Tool list echo (OpenAI chat API only, KOBE-158 e2e): a last user message `tools?` is answered with
 * `fake-openai: tools said: <the names of the tools the request offers, comma separated>`.
 *
 * System prompt echo (OpenAI chat API only, KOBE-89 e2e): a last user message `system?` is answered
 * with `fake-openai: system said: <the system/developer messages, one line>`, so a test can see
 * what agent prompt reached the model.
 *
 * History echo (OpenAI chat API only, KOBE-284 e2e): a last user message `history?` is answered with
 * `fake-openai: history said: <the earlier user and assistant texts as "role: text", " | " joined>`,
 * so a test can see which conversation the model was given (a fork's copied history).
 *
 * Reasoning (OpenAI chat API only, KOBE-260 e2e): a last user message `think?` is answered like a
 * model that thinks unless told not to (Ollama's glm-5.3): a `reasoning_content` part
 * (`fake reasoning at <effort>`) before the text `fake-openai: thought at <effort>`, where
 * `<effort>` is the request's `reasoning_effort` (`default` when absent). With
 * `reasoning_effort: "none"` there is no reasoning part and the text says `thought at none`.
 *
 * Long answers and prompt sizes (OpenAI chat API only, KOBE-227 Gate 5 browser checks): a last user
 * message containing `kaiju-long-answer=<n>` is streamed as n numbered lines, one every
 * {@link LONG_LINE_MS} (a run that streams long enough to scroll, queue and stop), and one
 * containing `kaiju-prompt-tokens=<n>` reports n prompt tokens (the context gauge's fill).
 *
 * Signed thinking before a tool call (OpenAI chat API only, KOBE-1046): a last user message
 * `signed: <command>` is answered the way Bifrost and OpenRouter stream Claude's thinking over chat
 * completions: two `reasoning_details` entries ({@link SIGNED_REASONING_DETAILS}), the first's text
 * in two deltas and its signature in a third, then a `bash` call running `<command>`. A test reads
 * the next request's assistant message to see that the model gets both entries back unchanged.
 *
 * Learning passes (OpenAI chat API only, KOBE-675 Gate 7): a `memory_learn` extractor call (its
 * transcript fence) is answered with scripted, schema-valid candidates (fake-extractor.ts).
 */
export interface SeenRequest {
  readonly method: string;
  readonly path: string;
  /** Header name → value for the credential headers present. */
  readonly credentials: Readonly<Record<string, string>>;
  /** Chat Completions: whether the request asked for its usage report (KOBE-43 e2e). */
  readonly includeUsage?: boolean;
  /** The output cap the request asked for, any API style (KOBE-259); absent when it set none. */
  readonly maxOutputTokens?: number;
  /**
   * The thinking fields the request carried (KOBE-260): `reasoning_effort`, `reasoning`,
   * `thinking`, `output_config`, Gemini's `generationConfig.thinkingConfig`. Absent: none.
   */
  readonly thinking?: Readonly<Record<string, unknown>>;
  /** Bifrost control headers that reached the upstream besides `x-bf-vk` (none expected). */
  readonly bifrostHeaders?: readonly string[];
  /** The raw body as received, when at most 64 KiB (KOBE-260 bypass tests). */
  readonly body?: string;
  /** The body's size in bytes, whatever its size (KOBE-1067 prompt measurements). */
  readonly bytes?: number;
}

const THINKING_FIELDS = ["reasoning_effort", "reasoning", "thinking", "output_config"];

function thinkingFields(body: Record<string, unknown>): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const key of THINKING_FIELDS) if (key in body) out[key] = body[key];
  const generation = body.generationConfig as Record<string, unknown> | undefined;
  if (generation && "thinkingConfig" in generation) out.thinkingConfig = generation.thinkingConfig;
  return Object.keys(out).length > 0 ? out : undefined;
}

const THINK_ECHO = "think?";
/** Bodies up to this size are kept in `seen` (bypass tests); larger ones are not. */
const MAX_SEEN_BODY = 64 * 1024;

/** `max_tokens` / `max_completion_tokens` (OpenAI, Anthropic) or Gemini's `maxOutputTokens`. */
function requestedMaxOutput(body: Record<string, unknown>): number | undefined {
  const generation = body.generationConfig as Record<string, unknown> | undefined;
  const value = body.max_tokens ?? body.max_completion_tokens ?? generation?.maxOutputTokens;
  return typeof value === "number" ? value : undefined;
}

const CREDENTIALS = ["authorization", "x-api-key", "x-goog-api-key", "api-key", "x-bf-vk"];

function lastUserText(body: unknown): string {
  const b = (body ?? {}) as Record<string, unknown>;
  const messages = (b.messages ?? b.contents ?? []) as Record<string, unknown>[];
  const last = messages.at(-1) ?? {};
  const content = last.content ?? last.parts;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p: unknown) => ((p as Record<string, unknown>).text as string | undefined) ?? "")
      .join("");
  }
  return "";
}

const BASH_PREFIX = "bash: ";
const SIGNED_PREFIX = "signed: ";

/** The `reasoning_details` a `signed:` answer streams, as one entry each once merged. */
export const SIGNED_REASONING_DETAILS = [
  { type: "reasoning.text", text: "first thought", signature: "sig-first", index: 0 },
  { type: "reasoning.text", text: "second thought", signature: "sig-second", index: 1 },
] as const;

/** A `signed:` answer: Claude's thinking as `reasoning_details` deltas, then a `bash` call. */
function openaiSignedCall(res: ServerResponse, command: string, model: string): void {
  const chunk = (delta: unknown, finish: string | null, usage?: unknown) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-fake-signed",
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage } : {}),
    })}\n\n`;
  const detail = (index: number, fields: Record<string, unknown>) => ({
    reasoning_details: [{ type: "reasoning.text", index, ...fields }],
  });
  sse(res, [
    chunk({ role: "assistant", content: null }, null),
    chunk(detail(0, { text: "first " }), null),
    chunk(detail(0, { text: "thought" }), null),
    chunk(detail(0, { text: null, signature: "sig-first" }), null),
    chunk(detail(1, { text: "second thought", signature: "sig-second" }), null),
    chunk(
      {
        tool_calls: [
          {
            index: 0,
            id: "call_fake_signed",
            type: "function",
            function: { name: "bash", arguments: JSON.stringify({ command }) },
          },
        ],
      },
      null,
    ),
    chunk({}, "tool_calls", { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }),
    "data: [DONE]\n\n",
  ]);
}
const TOOL_PREFIX = "tool: ";

/**
 * `tool: <name> <JSON arguments>` (KOBE-131 e2e): any tool call with the given arguments. The call
 * id is a hash of the prompt so two different calls never share one (the server dedupes by id).
 */
export function parseToolPrompt(
  text: string,
): { readonly id: string; readonly name: string; readonly args: unknown } | undefined {
  const m = /^tool: ([A-Za-z0-9_]+) (\{[\s\S]*\})$/.exec(text);
  if (!m?.[1] || !m[2]) return undefined;
  try {
    const args: unknown = JSON.parse(m[2]);
    const id = `call_fake_${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
    return { id, name: m[1], args };
  } catch {
    return undefined;
  }
}
const STEPS_PREFIX = "steps: ";

/**
 * `steps: [{"name": ..., "args": {...}}, ...]` (KOBE-244 e2e): the first user message scripts
 * several tool calls in ONE run. Each model turn answers with the next step (the number of tool
 * results already in the conversation is the index); after the last, the usual tool-result echo.
 * Call ids hash the script and the index, so no two calls share one.
 */
export function parseStepsPrompt(
  body: unknown,
):
  | ReadonlyArray<{ readonly id: string; readonly name: string; readonly args: unknown }>
  | undefined {
  const messages = ((body ?? {}) as Record<string, unknown>).messages;
  if (!Array.isArray(messages)) return undefined;
  const first = messages.find((m) => (m as Record<string, unknown>)?.role === "user") as
    Record<string, unknown> | undefined;
  // Pi sends the prompt as a string or as content parts.
  const content = first?.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map((p: unknown) => ((p as Record<string, unknown>).text as string | undefined) ?? "")
            .join("")
        : "";
  if (!text.startsWith(STEPS_PREFIX)) return undefined;
  try {
    const raw: unknown = JSON.parse(text.slice(STEPS_PREFIX.length));
    if (!Array.isArray(raw)) return undefined;
    return raw.flatMap((step: unknown, i: number) => {
      const { name, args } = (step ?? {}) as { name?: unknown; args?: unknown };
      if (typeof name !== "string" || !/^[A-Za-z0-9_]+$/.test(name)) return [];
      const id = `call_fake_${createHash("sha256").update(`${text}#${i}`).digest("hex").slice(0, 16)}`;
      return [{ id, name, args: args ?? {} }];
    });
  } catch {
    return undefined;
  }
}

const SYSTEM_ECHO = "system?";
const TOOLS_ECHO = "tools?";
const HISTORY_ECHO = "history?";
const HISTORY_ECHO_MAX = 4_000;

/** The names of the tools a chat request offers (`tools[].function.name`), sorted. */
export function toolNames(body: unknown): string[] {
  const tools = ((body ?? {}) as Record<string, unknown>).tools;
  if (!Array.isArray(tools)) return [];
  return tools
    .map(
      (t) =>
        ((t as Record<string, unknown>)?.function as Record<string, unknown> | undefined)?.name,
    )
    .filter((n): n is string => typeof n === "string")
    .sort();
}
const SYSTEM_ECHO_MAX = 40_000;
const TOOL_ECHO_MAX = 600;

/** The system and developer messages of a chat request as one line (the agent's prompt, KOBE-89). */
export function systemText(body: unknown): string {
  const messages = ((body ?? {}) as Record<string, unknown>).messages;
  if (!Array.isArray(messages)) return "";
  return messages
    .filter((m) => m?.role === "system" || m?.role === "developer")
    .map((m) => {
      const c = (m as Record<string, unknown>).content;
      if (typeof c === "string") return c;
      return Array.isArray(c)
        ? c.map((p) => ((p as Record<string, unknown>).text as string | undefined) ?? "").join("")
        : "";
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SYSTEM_ECHO_MAX);
}

/** A chat message's text (a string, or the text of its content parts), whitespace collapsed. */
function messageText(content: unknown): string {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map((p) => ((p as Record<string, unknown>).text as string | undefined) ?? "")
            .join("")
        : "";
  return text.replace(/\s+/g, " ").trim();
}

/** The user and assistant messages before the last one, as `role: text` joined by ` | `. */
export function historyText(body: unknown): string {
  const messages = ((body ?? {}) as Record<string, unknown>).messages;
  if (!Array.isArray(messages)) return "";
  return messages
    .slice(0, -1)
    .map((m) => (m ?? {}) as Record<string, unknown>)
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: String(m.role), text: messageText(m.content) }))
    .filter((m) => m.text !== "")
    .map((m) => `${m.role}: ${m.text}`)
    .join(" | ")
    .slice(0, HISTORY_ECHO_MAX);
}

/** The last message's text when it is a tool result (OpenAI `role: "tool"`), else undefined. */
export function lastToolResult(body: unknown): string | undefined {
  const messages = ((body ?? {}) as Record<string, unknown>).messages;
  if (!Array.isArray(messages)) return undefined;
  const last = (messages.at(-1) ?? {}) as Record<string, unknown>;
  if (last.role !== "tool") return undefined;
  const content = last.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map((p) => ((p as Record<string, unknown>).text as string | undefined) ?? "")
            .join("")
        : "";
  return text.replace(/\s+/g, " ").trim().slice(0, TOOL_ECHO_MAX);
}

function openaiNamedCall(
  res: ServerResponse,
  call: { readonly id: string; readonly name: string; readonly args: unknown },
  stream: boolean,
  model: string,
): void {
  const toolCall = {
    id: call.id,
    type: "function",
    function: { name: call.name, arguments: JSON.stringify(call.args) },
  };
  const usage = { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 };
  if (!stream) {
    json(res, 200, {
      id: "chatcmpl-fake",
      object: "chat.completion",
      created: 1,
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: null, tool_calls: [toolCall] },
          finish_reason: "tool_calls",
        },
      ],
      usage,
    });
    return;
  }
  const chunk = (delta: unknown, finish: string | null, extra?: unknown) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-fake",
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(extra ? { usage: extra } : {}),
    })}\n\n`;
  sse(res, [
    chunk(
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            index: 0,
            id: toolCall.id,
            type: "function",
            function: { name: call.name, arguments: "" },
          },
        ],
      },
      null,
    ),
    chunk(
      { tool_calls: [{ index: 0, function: { arguments: toolCall.function.arguments } }] },
      null,
    ),
    chunk({}, "tool_calls", usage),
    "data: [DONE]\n\n",
  ]);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

function sse(res: ServerResponse, events: readonly string[]): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  for (const e of events) res.write(e);
  res.end();
}

/**
 * A prompt containing this asks the OpenAI-style fake for one tool step (KOBE-42 Gate 2): the
 * first answer is a `bash` tool call; once the conversation holds its result, a text answer.
 */
export const TOOL_STEP_MARKER = "kaiju-tool-step";
/**
 * The tool step reports this many prompt tokens (a long context), so it alone uses up a Gate 2
 * budget that is still larger than one call's reservation (KOBE-259: a budget below one call
 * refuses it outright).
 */
export const TOOL_STEP_PROMPT_TOKENS = 1_000_000;

/**
 * A prompt containing this gets no answer for {@link SLOW_START_MS} (KOBE-290 e2e: Stop before the
 * first token). The wait ends early when the caller goes away (Pi's abort closes the request).
 */
export const SLOW_START_MARKER = "kaiju-slow-start";
export const SLOW_START_MS = 120_000;

function openaiToolCall(res: ServerResponse, model: string): void {
  const chunk = (delta: unknown, finish: string | null, usage?: unknown) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-fake-tool",
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage } : {}),
    })}\n\n`;
  sse(res, [
    chunk({ role: "assistant", content: null }, null),
    chunk(
      {
        tool_calls: [
          {
            index: 0,
            id: "call_fake_1",
            type: "function",
            // The step takes a few seconds, so the budget stop always reaches Pi while the tool
            // runs (deterministic Gate 2 e2e): Pi ends the run at this step's end.
            function: {
              name: "bash",
              arguments: JSON.stringify({ command: "sleep 3; echo step-done" }),
            },
          },
        ],
      },
      null,
    ),
    chunk({}, "tool_calls", {
      prompt_tokens: TOOL_STEP_PROMPT_TOKENS,
      completion_tokens: 3,
      total_tokens: TOOL_STEP_PROMPT_TOKENS + 3,
    }),
    "data: [DONE]\n\n",
  ]);
}

function openai(
  res: ServerResponse,
  reply: string,
  stream: boolean,
  model: string,
  /** Reasoning sent before the text (`reasoning_content`, as Ollama and vLLM send it). */
  reasoning?: string,
  promptTokens = 5,
): void {
  const usage = {
    prompt_tokens: promptTokens,
    completion_tokens: 3,
    total_tokens: promptTokens + 3,
  };
  if (!stream) {
    const message = {
      role: "assistant",
      content: reply,
      ...(reasoning === undefined ? {} : { reasoning_content: reasoning }),
    };
    json(res, 200, {
      id: "chatcmpl-fake",
      object: "chat.completion",
      created: 1,
      model,
      choices: [{ index: 0, message, finish_reason: "stop" }],
      usage,
    });
    return;
  }
  const chunk = (delta: unknown, finish: string | null, usage?: unknown) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-fake",
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage } : {}),
    })}\n\n`;
  sse(res, [
    chunk({ role: "assistant", content: "" }, null),
    ...(reasoning === undefined ? [] : [chunk({ reasoning_content: reasoning }, null)]),
    ...reply.split(" ").map((w, i) => chunk({ content: i === 0 ? w : ` ${w}` }, null)),
    chunk({}, "stop", usage),
    "data: [DONE]\n\n",
  ]);
}

const LONG_ANSWER = /kaiju-long-answer=(\d{1,4})/;
const PROMPT_TOKENS = /kaiju-prompt-tokens=(\d{1,9})/;
/** The pause between the lines of a long answer. */
export const LONG_LINE_MS = 60;
const MAX_LONG_LINES = 2_000;

/** A `kaiju-long-answer=<n>` reply: n numbered lines, streamed one at a time until the caller goes. */
function openaiLongAnswer(res: ServerResponse, lines: number, model: string): void {
  const chunk = (delta: unknown, finish: string | null, usage?: unknown) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-fake",
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage } : {}),
    })}\n\n`;
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  res.write(chunk({ role: "assistant", content: "" }, null));
  let sent = 0;
  const timer = setInterval(() => {
    sent += 1;
    res.write(
      chunk({ content: `${sent}. fake line ${sent} of ${lines}, streamed slowly.\n` }, null),
    );
    if (sent < lines) return;
    clearInterval(timer);
    res.write(
      chunk({}, "stop", { prompt_tokens: 5, completion_tokens: lines, total_tokens: 5 + lines }),
    );
    res.end("data: [DONE]\n\n");
  }, LONG_LINE_MS);
  res.on("close", () => clearInterval(timer));
}

function anthropic(res: ServerResponse, reply: string, stream: boolean, model: string): void {
  const usage = { input_tokens: 5, output_tokens: 3 };
  if (!stream) {
    json(res, 200, {
      id: "msg_fake",
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text: reply }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage,
    });
    return;
  }
  const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  sse(res, [
    ev("message_start", {
      type: "message_start",
      message: {
        id: "msg_fake",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        usage,
      },
    }),
    ev("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    }),
    ev("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: reply },
    }),
    ev("content_block_stop", { type: "content_block_stop", index: 0 }),
    ev("message_delta", {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 3 },
    }),
    ev("message_stop", { type: "message_stop" }),
  ]);
}

function gemini(res: ServerResponse, reply: string, stream: boolean): void {
  const body = {
    candidates: [
      { content: { role: "model", parts: [{ text: reply }] }, finishReason: "STOP", index: 0 },
    ],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 },
  };
  if (!stream) json(res, 200, body);
  else sse(res, [`data: ${JSON.stringify(body)}\n\n`]);
}

export function createFakeLlm(seen: SeenRequest[] = []): Server {
  const handle = (req: IncomingMessage, res: ServerResponse, raw: Buffer) => {
    const url = new URL(req.url ?? "/", "http://fake.invalid");
    if (url.pathname === "/_seen") {
      json(res, 200, { requests: seen.slice(-200) });
      return;
    }
    if (url.pathname === "/healthz") {
      json(res, 200, { status: "ok" });
      return;
    }
    const credentials: Record<string, string> = {};
    for (const name of CREDENTIALS) {
      const v = req.headers[name];
      if (typeof v === "string") credentials[name] = v;
    }
    let body: Record<string, unknown>;
    try {
      body = raw.length > 0 ? (JSON.parse(raw.toString("utf8")) as Record<string, unknown>) : {};
    } catch {
      seen.push({ method: req.method ?? "", path: url.pathname, credentials });
      json(res, 400, { error: { message: "invalid JSON" } });
      return;
    }
    const options = body.stream_options as Record<string, unknown> | undefined;
    const maxOutputTokens = requestedMaxOutput(body);
    const thinking = thinkingFields(body);
    const bifrostHeaders = Object.keys(req.headers).filter(
      (h) => h.startsWith("x-bf-") && h !== "x-bf-vk",
    );
    seen.push({
      method: req.method ?? "",
      path: url.pathname,
      credentials,
      ...(url.pathname.endsWith("/chat/completions")
        ? { includeUsage: options?.include_usage === true }
        : {}),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      ...(thinking === undefined ? {} : { thinking }),
      ...(bifrostHeaders.length === 0 ? {} : { bifrostHeaders }),
      ...(raw.length <= MAX_SEEN_BODY ? { body: raw.toString("utf8") } : {}),
      bytes: raw.length,
    });
    const text = lastUserText(body);
    const model = typeof body.model === "string" ? body.model : "fake-model";
    const stream = body.stream === true || url.searchParams.get("alt") === "sse";
    const p = url.pathname;
    if (req.method === "GET" && /\/models$/.test(p)) {
      json(res, 200, {
        object: "list",
        data: [{ id: "fake-model", object: "model", owned_by: "fake" }],
      });
    } else if (p.endsWith("/chat/completions")) {
      const messages = Array.isArray(body.messages)
        ? (body.messages as Record<string, unknown>[])
        : [];
      const steps = parseStepsPrompt(body);
      const stepsDone = messages.filter((m) => m.role === "tool").length;
      const toolStep = JSON.stringify(messages).includes(TOOL_STEP_MARKER);
      const toolDone = messages.some((m) => m.role === "tool");
      const toolResult = lastToolResult(body);
      const nextStep = steps?.[stepsDone];
      const learned = extractorReply(body);
      if (learned !== undefined) openai(res, learned, stream, model);
      else if (text.includes(SLOW_START_MARKER)) {
        const timer = setTimeout(
          () => openai(res, `fake-openai: ${text}`, stream, model),
          SLOW_START_MS,
        );
        res.on("close", () => clearTimeout(timer));
      } else if (nextStep) openaiNamedCall(res, nextStep, stream, model);
      else if (toolStep && !toolDone && stream) openaiToolCall(res, model);
      else if (toolStep) openai(res, "fake-openai: tool step done", stream, model);
      else if (toolResult !== undefined) {
        openai(res, `fake-openai: tool said: ${toolResult}`, stream, model);
      } else if (text === TOOLS_ECHO) {
        openai(res, `fake-openai: tools said: ${toolNames(body).join(",")}`, stream, model);
      } else if (text === SYSTEM_ECHO) {
        openai(res, `fake-openai: system said: ${systemText(body)}`, stream, model);
      } else if (text === THINK_ECHO) {
        const effort =
          typeof body.reasoning_effort === "string" ? body.reasoning_effort : "default";
        const reasoning = effort === "none" ? undefined : `fake reasoning at ${effort}`;
        openai(res, `fake-openai: thought at ${effort}`, stream, model, reasoning);
      } else if (text === HISTORY_ECHO) {
        openai(res, `fake-openai: history said: ${historyText(body)}`, stream, model);
      } else if (text.startsWith(SIGNED_PREFIX) && stream) {
        openaiSignedCall(res, text.slice(SIGNED_PREFIX.length), model);
      } else if (text.startsWith(BASH_PREFIX)) {
        const args = { command: text.slice(BASH_PREFIX.length) };
        openaiNamedCall(res, { id: "call_fake_bash", name: "bash", args }, stream, model);
      } else if (text.startsWith(TOOL_PREFIX) && parseToolPrompt(text)) {
        const parsed = parseToolPrompt(text);
        if (parsed) openaiNamedCall(res, parsed, stream, model);
      } else if (LONG_ANSWER.test(text) && stream) {
        const lines = Math.min(Number(LONG_ANSWER.exec(text)?.[1] ?? 1), MAX_LONG_LINES);
        openaiLongAnswer(res, Math.max(lines, 1), model);
      } else {
        const tokens = PROMPT_TOKENS.exec(text)?.[1];
        openai(res, `fake-openai: ${text}`, stream, model, undefined, tokens ? Number(tokens) : 5);
      }
    } else if (p.endsWith("/v1/messages")) {
      anthropic(res, `fake-anthropic: ${text}`, stream, model);
    } else if (/:(stream)?generateContent$/i.test(p)) {
      gemini(res, `fake-gemini: ${text}`, stream || p.endsWith(":streamGenerateContent"));
    } else {
      json(res, 404, { error: { message: `fake upstream: no route ${p}` } });
    }
  };
  return createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => handle(req, res, Buffer.concat(chunks)));
  });
}
