import type { UpstreamFailure } from "./upstream-types.js";

/** A failure inside an upstream session, mapped to its result by upstream-session.ts. */
export class UpstreamError extends Error {
  constructor(
    readonly failure: UpstreamFailure,
    /** For `auth_required`: the HTTP status the upstream refused with. */
    readonly authStatus?: 401 | 403,
    /** For a 403 `insufficient_scope` challenge: the scope it named (KOBE-1014). */
    readonly stepUpScope?: string,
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

/**
 * The scope of a 403 `insufficient_scope` Bearer challenge (RFC 6750 §3.1, MCP 2026-07-28 step-up),
 * space-separated scope-tokens ("" when it named none); undefined for any other answer. Hostile
 * input: bounded, never throws, anything but scope-tokens dropped.
 */
export function insufficientScope(header: string | null): string | undefined {
  if (header === null || header.length > 8192) return undefined;
  const at = /(?:^|,)\s*bearer(?:\s+|$)/i.exec(header);
  if (!at) return undefined;
  const rest = header.slice(at.index + at[0].length);
  const param =
    /\s*([A-Za-z0-9_-]{1,64})\s*=\s*(?:"((?:[^"\\]|\\.){0,4096})"|([^\s,"]{0,4096}))\s*(?:,|$)/y;
  const params = new Map<string, string>();
  let match: RegExpExecArray | null;
  while ((match = param.exec(rest)) !== null && match[0] !== "") {
    const name = (match[1] ?? "").toLowerCase();
    const value = match[2] !== undefined ? match[2].replace(/\\(.)/g, "$1") : (match[3] ?? "");
    if (!params.has(name)) params.set(name, value);
  }
  if (params.get("error") !== "insufficient_scope") return undefined;
  const tokens = (params.get("scope") ?? "")
    .split(" ")
    .filter((t) => /^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/.test(t));
  const kept: string[] = [];
  for (const token of tokens) {
    if (kept.length >= 64 || [...kept, token].join(" ").length > 2048) break;
    if (!kept.includes(token)) kept.push(token);
  }
  return kept.join(" ");
}
