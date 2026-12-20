import type { Next } from "./upstream-session.js";
import type { UpstreamResult } from "./upstream-types.js";
import { isObject } from "./upstream-wire.js";

/**
 * MCP prompts as slash commands (KOBE-988, MCP-6): what the proxy takes of a connector's
 * `prompts/list`, `prompts/get` and `completion/complete` answers before it passes them to the
 * server. Server-mediated only (`/internal/v1/prompts`); the sandbox-facing `/v1/mcp` refuses
 * every `prompts/*` and `completion/*` method. The server checks the listing again and pins each
 * definition by hash; the proxy bounds it, and turns a `prompts/get` answer into plain text or
 * says why it cannot (only text content of user messages becomes a member's message).
 */

/** Most `prompts/list` pages followed, and prompts passed on (more: `truncated`). */
export const MAX_PROMPT_PAGES = 20;
export const MAX_PROMPTS_LISTED = 200;
/** Largest single listed entry passed on (serialized); larger ones count as invalid. */
export const PROMPT_ENTRY_MAX_BYTES = 64 * 1024;
/** Largest expanded text passed on (UTF-8 bytes): the server holds the same cap. */
export const PROMPT_TEXT_MAX_BYTES = 64 * 1024;
/** Most completion values passed on, and the longest one. */
export const COMPLETION_VALUES_MAX = 100;
export const COMPLETION_VALUE_MAX = 1024;

/** Why a `prompts/get` answer cannot become a member's message. */
export type PromptRefusal =
  | "embedded_resource"
  | "unsupported_content"
  | "not_user_message"
  | "too_large"
  | "empty"
  | "invalid";

const utf8Bytes = (text: string) => Buffer.byteLength(text, "utf8");

/** Every `prompts/list` page (bounded), or the failure. */
export async function listPrompts(next: Next): Promise<UpstreamResult> {
  const prompts: unknown[] = [];
  let invalid = 0;
  let truncated = false;
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PROMPT_PAGES; page += 1) {
    const answer = await next("prompts/list", cursor === undefined ? {} : { cursor });
    if (!answer.ok) return answer;
    const pagePrompts = answer.result.prompts;
    if (!Array.isArray(pagePrompts)) return { ok: false, failure: "protocol_error" };
    for (const p of pagePrompts) {
      if (prompts.length >= MAX_PROMPTS_LISTED) {
        truncated = true;
        break;
      }
      if (!isObject(p) || utf8Bytes(JSON.stringify(p)) > PROMPT_ENTRY_MAX_BYTES) invalid += 1;
      else prompts.push(p);
    }
    const nextCursor = answer.result.nextCursor;
    if (truncated || typeof nextCursor !== "string" || nextCursor === "") {
      return { ok: true, result: { prompts, invalid, truncated } };
    }
    cursor = nextCursor;
  }
  return { ok: true, result: { prompts, invalid, truncated: true } };
}

export type PromptText =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: PromptRefusal };

/**
 * The text a `prompts/get` result expands to: the text of its messages joined by a blank line.
 * Only `user` messages with `text` content are taken; an embedded resource or resource link is
 * refused (`embedded_resource`), so is an image or audio (`unsupported_content`) and an
 * `assistant` message (`not_user_message`): the text becomes the member's own message, nothing
 * else. Capped at {@link PROMPT_TEXT_MAX_BYTES}.
 */
export function promptText(result: Record<string, unknown>): PromptText {
  const messages = result.messages;
  if (!Array.isArray(messages)) return { ok: false, reason: "invalid" };
  const parts: string[] = [];
  for (const m of messages) {
    if (!isObject(m) || !isObject(m.content)) return { ok: false, reason: "invalid" };
    if (m.role !== "user") return { ok: false, reason: "not_user_message" };
    const content = m.content;
    if (content.type === "resource" || content.type === "resource_link") {
      return { ok: false, reason: "embedded_resource" };
    }
    if (content.type !== "text") return { ok: false, reason: "unsupported_content" };
    if (typeof content.text !== "string") return { ok: false, reason: "invalid" };
    parts.push(content.text);
  }
  const text = parts.join("\n\n");
  if (text.trim() === "") return { ok: false, reason: "empty" };
  if (utf8Bytes(text) > PROMPT_TEXT_MAX_BYTES) return { ok: false, reason: "too_large" };
  return { ok: true, text };
}

/** The completion values of a `completion/complete` result (strings, bounded), and `hasMore`. */
export function completionValues(result: Record<string, unknown>): {
  readonly values: readonly string[];
  readonly hasMore: boolean;
} {
  const completion = isObject(result.completion) ? result.completion : {};
  const raw = Array.isArray(completion.values) ? completion.values : [];
  const values = raw
    .filter((v): v is string => typeof v === "string" && v.length <= COMPLETION_VALUE_MAX)
    .slice(0, COMPLETION_VALUES_MAX);
  return { values, hasMore: completion.hasMore === true || raw.length > values.length };
}
