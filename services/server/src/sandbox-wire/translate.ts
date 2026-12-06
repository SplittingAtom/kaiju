import {
  EventPayloadTooLargeError,
  jsonByteLength,
  parseEventPayload,
  toolInputSchema,
  type KaijuEventType,
  type RiskClass,
  type ToolRegistry,
} from "@kaiju/protocol";
import {
  KAIJU_START_FAILED_TYPE,
  kaijuStartFailedSchema,
  parseKaijuModelError,
  parseTranslatedPiEvent,
  type ModelRunErrorCode,
  type PiTranslatedEvent,
} from "@kaiju/protocol/sandbox-wire";
import type { NewRunEvent } from "../event-stream/append.js";
import { FAILURE_MESSAGES } from "../runs/failure-codes.js";
import { TOOL_INPUT_MAX_BYTES, TOOL_PREVIEW_MAX_CHARS } from "./constants.js";

/**
 * Why a run fails at settle: a kaiju-models code (KOBE-41), or `model_output_limit` when the last
 * assistant message stopped at the model's output limit (`stopReason: "length"`, KOBE-258): the
 * reply is incomplete, so the run must not look completed.
 */
export type RunFailureCode = ModelRunErrorCode | "model_output_limit";

/**
 * What one bridged Pi event means for Kaiju (contract: `parseTranslatedPiEvent`, pi-events.ts).
 *
 * | Pi event                                     | Kaiju effect                                         |
 * | -------------------------------------------- | --------------------------------------------------- |
 * | `message_start` (assistant)                  | opens stream-local `message_id` = `m<wire seq>`     |
 * | `message_update` `text_delta`/`thinking_delta` | `text.delta` / `reasoning.delta` (batched)        |
 * | `message_end` (assistant)                    | message id queued for `entry.committed` binding;    |
 * |                                              | an error stop is remembered (see `failure`)         |
 * | `message_end` (user: the prompt, a steer)    | mirror new session entries (KOBE-290)               |
 * | `tool_execution_start`                       | `tool.call` (input as executed, risk from registry) |
 * | `tool_execution_end`                         | `tool.result` (text preview, capped)                |
 * | `turn_end`, `entry_appended`                 | mirror new session entries (`get_entries since`)    |
 * | `agent_settled`                              | mirror entries, then the run completes — or fails,  |
 * |                                              | when its last assistant message ended in error or   |
 * |                                              | was cut off at the output limit (KOBE-258)          |
 * | `kaiju.start_failed` (agent, KOBE-911)       | the run fails with the start's code, no mirroring   |
 * | anything else (incl. `kaiju.event_dropped`)   | accepted, no effect                                 |
 *
 * Session entries are never taken from the event stream: Pi emits `entry_appended` only for
 * extension entries, so persisted entries (with their ids) come from `get_entries` (entries.ts).
 * Pi output is untrusted: every produced event passes its `@kaiju/protocol` schema or is dropped.
 */
export interface Translation {
  readonly events: readonly NewRunEvent[];
  /** New session entries may exist: mirror them before the next write. */
  readonly syncEntries: boolean;
  /** Pi has no more automatic work for this run (`agent_settled`). */
  readonly settled: boolean;
  /**
   * With `settled`: the run's last assistant message ended with `stopReason: "error"` (KOBE-41):
   * the model call failed for good (Pi's own retries included), so the run fails with this code —
   * kaiju-models' (`parseKaijuModelError`) or `model_error` for any other error text, which is
   * untrusted and never shown. `model_output_limit` when it stopped at the output limit.
   */
  readonly failure?: RunFailureCode | StartFailure;
  /** With `settled`: Pi never had the run (a failed start), so there are no entries to mirror. */
  readonly noEntries?: boolean;
  /** A known event type failed its schema: answered with `malformed_frame`, otherwise a no-op. */
  readonly invalid?: string;
  /** Produced events that failed their schema and were dropped (logged, never sent). */
  readonly dropped: number;
}

/** A failed start's code (`kaiju.start_failed`, KOBE-911): a `FAILURE_MESSAGES` key. */
type StartFailure = string;

const NOTHING: Translation = { events: [], syncEntries: false, settled: false, dropped: 0 };

export interface RunTranslator {
  translate(seq: number, event: { readonly type: string }): Promise<Translation>;
  /** Assistant message ids in completion order, consumed when their entries are mirrored. */
  takeCompletedMessageId(): string | undefined;
}

type AssistantEvent = Extract<
  PiTranslatedEvent,
  { type: "message_update" }
>["assistantMessageEvent"];

function roleOf(event: PiTranslatedEvent): string | undefined {
  return "message" in event ? (event.message as { role?: string }).role : undefined;
}

/** A tool input for `tool.call`: the executed input when it is a safe, bounded JSON object. */
export function toolCallInput(args: unknown): Record<string, unknown> {
  const parsed = toolInputSchema.safeParse(args ?? {});
  if (!parsed.success) return { kobe_omitted: "invalid" };
  const bytes = Buffer.byteLength(JSON.stringify(parsed.data), "utf8");
  return bytes > TOOL_INPUT_MAX_BYTES ? { kobe_omitted: "too_large", bytes } : parsed.data;
}

/** Text preview of a Pi tool result (`{content: [{type:"text", text}, …]}`), capped. */
export function toolResultPreview(result: unknown): { preview: string; truncated: boolean } {
  const content = (result as { content?: unknown } | null | undefined)?.content;
  if (!Array.isArray(content)) return { preview: "", truncated: false };
  let text = "";
  for (const part of content as unknown[]) {
    const p = part as { type?: unknown; text?: unknown } | null;
    if (p?.type === "text" && typeof p.text === "string") text += p.text;
    else if (typeof p?.type === "string") text += `[${p.type.slice(0, 32)}]`;
    if (text.length > TOOL_PREVIEW_MAX_CHARS) break;
  }
  if (text.length <= TOOL_PREVIEW_MAX_CHARS) return { preview: text, truncated: false };
  return { preview: text.slice(0, TOOL_PREVIEW_MAX_CHARS), truncated: true };
}

/** A translated event that was not produced: its type and why (never its content). */
export interface DroppedEvent {
  readonly type: KaijuEventType;
  readonly reason: "payload_too_large" | "invalid_payload";
  /** UTF-8 JSON size, for `payload_too_large`. */
  readonly bytes?: number;
}

/**
 * Per-run translator. State (current message id, completed message ids) lives in the replica that
 * holds the run's connection; after a reconnect to another replica mid-message the next delta opens
 * a fresh `message_id` (still unique within the run: it is derived from the wire seq).
 */
export function createRunTranslator(options: {
  readonly teamId: string;
  readonly registry: ToolRegistry;
  /** Called for every event that fails its protocol schema or size bound (logged and counted). */
  readonly onDropped?: (dropped: DroppedEvent) => void;
}): RunTranslator {
  let current: string | undefined;
  let lastAssistant: string | undefined;
  let lastStop: RunFailureCode | undefined;
  const completed: string[] = [];

  const checked = (type: KaijuEventType, payload: unknown): NewRunEvent | undefined => {
    try {
      return { type, payload: parseEventPayload(type, payload) };
    } catch (err) {
      options.onDropped?.(
        err instanceof EventPayloadTooLargeError
          ? { type, reason: "payload_too_large", bytes: jsonByteLength(payload) }
          : { type, reason: "invalid_payload" },
      );
      return undefined;
    }
  };

  const riskOf = async (tool: string): Promise<RiskClass> => {
    try {
      return (await options.registry.resolve(options.teamId, tool))?.risk ?? "destructive";
    } catch {
      return "destructive"; // D29: unknown = destructive
    }
  };

  const delta = (seq: number, e: AssistantEvent): NewRunEvent[] => {
    if (e.type !== "text_delta" && e.type !== "thinking_delta") return [];
    current ??= `m${seq}`;
    lastAssistant = current;
    const ev = checked(e.type === "text_delta" ? "text.delta" : "reasoning.delta", {
      message_id: current,
      content_index: e.contentIndex,
      delta: e.delta,
    });
    return ev ? [ev] : [];
  };

  const produce = async (seq: number, event: PiTranslatedEvent): Promise<Translation> => {
    switch (event.type) {
      case "message_start":
        if (roleOf(event) === "assistant") current = lastAssistant = `m${seq}`;
        return NOTHING;
      case "message_update": {
        const produced = delta(seq, event.assistantMessageEvent);
        const dropped =
          produced.length === 0 &&
          (event.assistantMessageEvent.type === "text_delta" ||
            event.assistantMessageEvent.type === "thinking_delta")
            ? 1
            : 0;
        return { ...NOTHING, events: produced, dropped };
      }
      case "message_end":
        // Pi has written the prompt (or a steer) to its session: mirror it now, so a run that
        // ends before its first turn_end keeps the member's message (KOBE-290).
        if (roleOf(event) === "user") return { ...NOTHING, syncEntries: true };
        if (roleOf(event) === "assistant") {
          const message = event.message as { stopReason?: unknown; errorMessage?: unknown };
          lastStop =
            message.stopReason === "error"
              ? (parseKaijuModelError(message.errorMessage) ?? "model_error")
              : message.stopReason === "length"
                ? "model_output_limit"
                : undefined;
          if (current !== undefined) {
            completed.push(current);
            current = undefined;
          }
        }
        return NOTHING;
      case "tool_execution_start": {
        const raw = event as { args?: unknown };
        const ev = checked("tool.call", {
          tool_call_id: event.toolCallId,
          ...(event.parentToolCallId === undefined
            ? {}
            : { parent_tool_call_id: event.parentToolCallId }),
          ...(lastAssistant === undefined ? {} : { message_id: lastAssistant }),
          tool: event.toolName,
          input: toolCallInput(raw.args),
          risk: await riskOf(event.toolName),
        });
        return { ...NOTHING, events: ev ? [ev] : [], dropped: ev ? 0 : 1 };
      }
      case "tool_execution_end": {
        const ev = checked("tool.result", {
          tool_call_id: event.toolCallId,
          tool: event.toolName,
          is_error: event.isError,
          ...toolResultPreview((event as { result?: unknown }).result),
        });
        return { ...NOTHING, events: ev ? [ev] : [], dropped: ev ? 0 : 1 };
      }
      case "turn_end":
      case "entry_appended":
        return { ...NOTHING, syncEntries: true };
      case "agent_settled":
        return {
          ...NOTHING,
          syncEntries: true,
          settled: true,
          ...(lastStop === undefined ? {} : { failure: lastStop }),
        };
      default:
        return NOTHING;
    }
  };

  return {
    async translate(seq, event) {
      if (event.type === KAIJU_START_FAILED_TYPE) return startFailed(event);
      const parsed = parseTranslatedPiEvent(event);
      if (parsed.kind === "ignored") return NOTHING;
      if (parsed.kind === "invalid") return { ...NOTHING, invalid: parsed.message.slice(0, 200) };
      return produce(seq, parsed.event);
    },
    takeCompletedMessageId() {
      return completed.shift();
    },
  };
}

/**
 * `kaiju.start_failed` (KOBE-911): the run ends failed as its `run.start` answer would have ended
 * it. The code is the sandbox's (untrusted): a known one keeps the server's message, any other
 * becomes `start_failed`.
 */
function startFailed(event: { readonly type: string }): Translation {
  const parsed = kaijuStartFailedSchema.safeParse(event);
  if (!parsed.success) return { ...NOTHING, invalid: "invalid kaiju.start_failed" };
  const code = Object.hasOwn(FAILURE_MESSAGES, parsed.data.code)
    ? parsed.data.code
    : "start_failed";
  return { ...NOTHING, settled: true, noEntries: true, failure: code };
}
