import type { UpstreamFailure } from "./upstream-types.js";

/** A failure inside an upstream session, mapped to its result by upstream-session.ts. */
export class UpstreamError extends Error {
  constructor(
    readonly failure: UpstreamFailure,
    /** For `auth_required`: the HTTP status the upstream refused with. */
    readonly authStatus?: 401 | 403,
  ) {
    super(failure);
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** One SSE event's data lines joined, per the EventSource rules (enough for JSON-RPC payloads). */
export function* sseEvents(buffer: { text: string }): Generator<string> {
  for (;;) {
    const match = /\r?\n\r?\n/.exec(buffer.text);
    if (!match) return;
    const block = buffer.text.slice(0, match.index);
    buffer.text = buffer.text.slice(match.index + match[0].length);
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data !== "") yield data;
  }
}

/** Whether a parsed message (or batch) holds the JSON-RPC response to `id`. */
export function answers(message: unknown, id: string | number | undefined): boolean {
  if (Array.isArray(message)) return message.some((m) => answers(m, id));
  return isObject(message) && message.id === id && ("result" in message || "error" in message);
}
