import { sql, withTeam } from "@kaiju/db";
import { messageText } from "../../../threads/messages.js";
import type { AgentToolContext } from "./authorize.js";

/**
 * The quoted-data screen of a proposal from a conversation (KOBE-1034, spec 5.10, AB-16, §11
 * choice 10): a proposed prompt, description, role or starter that holds {@link QUOTE_MIN_CHARS} or
 * more consecutive characters of text that is not the member's own words in this conversation (a
 * tool result, which is how files and attachments reach the agent, or a message the member did
 * not write) is refused. Whitespace runs count as one space on both sides, so reflowing a quote
 * does not hide it. Pure but for {@link conversationSources}.
 */
export const QUOTE_MIN_CHARS = 80;
/** Runs of the conversation whose tool results are read (the newest). */
const RUNS_MAX = 200;
/** Text read from the conversation at most (characters); the newest first. */
const SOURCE_CHARS_MAX = 4 * 1024 * 1024;

const normalize = (text: string): string => text.replace(/\s+/g, " ");

const BASE = 0x01000193;

/** Rolling hashes of every window of `n` characters (unsigned 32-bit), with their offsets. */
function* windows(text: string, n: number): Generator<[number, number]> {
  if (text.length < n) return;
  let pow = 1;
  for (let i = 0; i < n - 1; i += 1) pow = Math.imul(pow, BASE);
  let h = 0;
  for (let i = 0; i < n; i += 1) h = (Math.imul(h, BASE) + text.charCodeAt(i)) | 0;
  yield [h >>> 0, 0];
  for (let i = n; i < text.length; i += 1) {
    h = (h - Math.imul(text.charCodeAt(i - n), pow)) | 0;
    h = (Math.imul(h, BASE) + text.charCodeAt(i)) | 0;
    yield [h >>> 0, i - n + 1];
  }
}

/**
 * Whether any of `candidates` holds {@link QUOTE_MIN_CHARS} consecutive characters of any of
 * `sources` (after whitespace normalization). Hash hits are confirmed by comparing the text.
 */
export function quotesAny(candidates: readonly string[], sources: readonly string[]): boolean {
  const n = QUOTE_MIN_CHARS;
  const index = new Map<number, string[]>();
  for (const raw of candidates) {
    const text = normalize(raw);
    for (const [h, at] of windows(text, n)) {
      const list = index.get(h);
      const part = text.slice(at, at + n);
      if (list) list.push(part);
      else index.set(h, [part]);
    }
  }
  if (index.size === 0) return false;
  for (const raw of sources) {
    const text = normalize(raw);
    for (const [h, at] of windows(text, n)) {
      const list = index.get(h);
      if (list && list.includes(text.slice(at, at + n))) return true;
    }
  }
  return false;
}

/**
 * The texts of this conversation that are not the member's own words: tool results (previews, as
 * stored in the event stream) and every message not written by the member, newest first, capped.
 */
export async function conversationSources(ctx: AgentToolContext): Promise<string[]> {
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const results = await tx.execute<{ preview: string | null }>(sql`
      SELECT e.payload ->> 'preview' AS preview
        FROM run_events e
       WHERE e.team_id = ${ctx.teamId} AND e.type = 'tool.result'
         AND e.run_id IN (SELECT id FROM runs WHERE team_id = ${ctx.teamId}
                            AND thread_id = ${ctx.threadId}
                          ORDER BY created_at DESC LIMIT ${RUNS_MAX})`);
    const messages = await tx.execute<{ content: unknown }>(sql`
      SELECT payload -> 'message' -> 'content' AS content FROM thread_entries
       WHERE team_id = ${ctx.teamId} AND thread_id = ${ctx.threadId} AND type = 'message'
         AND payload -> 'message' ->> 'role' <> 'user'
       ORDER BY seq DESC LIMIT 500`);
    const out: string[] = [];
    let total = 0;
    const push = (text: string) => {
      if (text.length < QUOTE_MIN_CHARS || total >= SOURCE_CHARS_MAX) return;
      out.push(text);
      total += text.length;
    };
    for (const r of results.rows) push(r.preview ?? "");
    for (const r of messages.rows) push(messageText(r.content));
    return out;
  });
}
