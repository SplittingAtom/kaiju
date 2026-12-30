/**
 * Answer anyway (KOBE-1172, AU-E; spec docs/specs/ask-user.md §3, §8): after a question timed out
 * the member can still send their answers, as their next message. The message is one lead
 * sentence and a JSON block in the §4 `answered` shape plus the call it answers, so the agent
 * reads it as it reads a tool result and the card finds it again after a reload. Pure.
 *
 * The block holds question ids and option values (for the agent): the card and the sent message
 * show only labels and a note, never the block.
 */
import { askAnswersSchema, type AskAnswers } from "@kaiju/protocol";
import { z } from "zod";
import type { KaijuMessageMeta, Projection } from "./projection/types";

export const LATE_ANSWERS_LEAD =
  "My answers to the questions you asked earlier (I answered after the wait ran out):";

const FENCE_OPEN = "```json\n";
const FENCE_CLOSE = "\n```";

const blockSchema = z.strictObject({
  tool_call_id: z.string().min(1).max(200),
  status: z.literal("answered"),
  answers: askAnswersSchema,
});

/** The message Answer anyway sends for the `ask_user` call `toolCallId`. */
export function lateAnswersMessage(toolCallId: string, answers: AskAnswers): string {
  const block = JSON.stringify({ tool_call_id: toolCallId, status: "answered", answers });
  return `${LATE_ANSWERS_LEAD}\n\n${FENCE_OPEN}${block}${FENCE_CLOSE}`;
}

/** The call and answers of an Answer anyway message; undefined for any other text. */
export function parseLateAnswers(
  sent: string,
): { readonly toolCallId: string; readonly answers: AskAnswers } | undefined {
  const text = sent.trim();
  const head = `${LATE_ANSWERS_LEAD}\n\n${FENCE_OPEN}`;
  if (!text.startsWith(head) || !text.endsWith(FENCE_CLOSE)) return undefined;
  const json = text.slice(head.length, text.length - FENCE_CLOSE.length);
  // JSON.stringify writes newlines in strings as \n: a raw line break means typed text.
  if (json.includes("\n")) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
  const parsed = blockSchema.safeParse(value);
  return parsed.success
    ? { toolCallId: parsed.data.tool_call_id, answers: parsed.data.answers }
    : undefined;
}

/** The answers the member sent anyway for `toolCallId`, from the thread's messages, if any. */
export function lateAnswersOf(
  projection: Projection | undefined,
  toolCallId: string,
): AskAnswers | undefined {
  for (const item of projection?.items ?? []) {
    const meta = item.message.metadata?.custom as KaijuMessageMeta | undefined;
    if (meta?.kind !== "user") continue;
    const found = parseLateAnswers(meta.text);
    if (found?.toolCallId === toolCallId) return found.answers;
  }
  return undefined;
}
