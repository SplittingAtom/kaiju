import { StringDecoder } from "node:string_decoder";
import type { RouteKind } from "../routes.js";
import { chargedOutput } from "./charge.js";
import { JsonUsageScanner, type FoundUsage } from "./json-scan.js";
import { obj, usageOf, type PartialCounts, type TokenCounts } from "./normalize.js";

/**
 * Measures one forwarded model call's token usage from the upstream response as it streams to
 * the sandbox (KOBE-43). The response is never buffered:
 *
 * - **SSE** (every streaming API): events are decoded line by line (a line longer than
 *   `maxLineBytes` is skipped); the usage the provider reports in its events (OpenAI's final chunk
 *   with `stream_options.include_usage`, Responses' `response.completed`, Anthropic's
 *   `message_start` + `message_delta`, Gemini's `usageMetadata`) is merged, later fields winning.
 * - **JSON**: the top-level `usage` / `usageMetadata` value is captured by a structural scan.
 *
 * A call counts as **reported** only when the response completed and carried a final usage report.
 * Otherwise (stream cut short, a request that did not ask for usage, an unreadable encoding) the
 * counts are **estimated**: reported fields are kept, missing input is the request size / 4 and
 * missing output the generated text's length / 4 (the response size / 4 when the text cannot be
 * read). A sandbox therefore cannot make a call cheaper by suppressing the usage report.
 */
export interface UsageReading {
  readonly counts: TokenCounts;
  readonly source: "reported" | "estimated";
  /**
   * Reasoning tokens within `counts.output` (KOBE-557), absent when unknown: the provider's
   * non-zero split when it reported one, else an estimate from the streamed thinking text
   * (ceil(characters / 4), `estimated`). Never more than the output count.
   */
  readonly reasoning?: { readonly tokens: number; readonly estimated: boolean };
  /** Audio charged, in milliseconds (KOBE-1070 transcription calls only). */
  readonly audioMs?: number;
}

/** Keys whose string values are generated content (deltas and whole messages alike). */
const TEXT_KEYS = new Set([
  "content",
  "text",
  "partial_json",
  "thinking",
  "arguments",
  "reasoning",
  "reasoning_content",
  "refusal",
  "delta",
]);
const MAX_WALK_DEPTH = 12;
const CHARS_PER_TOKEN = 4;
/**
 * Longest SSE line decoded (characters). Provider stream events are a few KiB; the bound keeps a
 * replica's worst case (every concurrent call holding a full line) to tens of MiB.
 */
const MAX_LINE_CHARS = 32 * 1024;

function textChars(value: unknown, depth = 0): number {
  if (depth > MAX_WALK_DEPTH || value === null || typeof value !== "object") return 0;
  let total = 0;
  if (Array.isArray(value)) {
    for (const v of value) total += textChars(v, depth + 1);
    return total;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") {
      if (TEXT_KEYS.has(k)) total += v.length;
    } else {
      total += textChars(v, depth + 1);
    }
  }
  return total;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const list = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
const rec = obj;

/**
 * Marks of a thinking event in an SSE line too long to decode (its text still counts as thinking).
 * Matched on the raw JSON, so a Gemini part's `"thought": true` after a long text is seen too.
 */
const THINKING_MARK =
  /"(?:reasoning_content|reasoning|thinking)"\s*:\s*"|"thought"\s*:\s*true|"thinking_delta"|"response\.reasoning(?:_summary)?_text\.delta"/;
/** Characters kept across chunks of a long line so a mark split between them still matches. */
const MARK_OVERLAP = 64;

/**
 * The thinking text one decoded stream event carried (KOBE-557), in characters (the unit of the
 * output estimate, so the two compare): OpenAI-compatible `choices[].delta.reasoning_content`, else
 * `reasoning` (Ollama, DeepSeek, vLLM; one per delta, some servers send both), Responses
 * `response.reasoning_text.delta` / `response.reasoning_summary_text.delta`, Anthropic
 * `thinking_delta`, Gemini parts marked `thought: true`.
 */
export function thinkingChars(kind: RouteKind, value: unknown): number {
  const v = rec(value);
  if (!v) return 0;
  let text = "";
  if (kind === "anthropic") {
    const delta = rec(v.delta);
    if (v.type === "content_block_delta" && delta?.type === "thinking_delta") {
      text = str(delta.thinking) ?? "";
    }
  } else if (kind === "gemini") {
    for (const c of list(v.candidates)) {
      for (const part of list(rec(rec(c)?.content)?.parts)) {
        const p = rec(part);
        if (p?.thought === true) text += str(p.text) ?? "";
      }
    }
  } else {
    for (const c of list(v.choices)) {
      const delta = rec(rec(c)?.delta);
      text += str(delta?.reasoning_content) ?? str(delta?.reasoning) ?? "";
    }
    if (
      v.type === "response.reasoning_text.delta" ||
      v.type === "response.reasoning_summary_text.delta"
    ) {
      text += str(v.delta) ?? "";
    }
  }
  return text.length;
}

/**
 * The reasoning split of a call (KOBE-557): a reported non-zero count wins; else the thinking
 * text's characters / 4, flagged estimated (a reported 0 is often a proxy's placeholder, so it
 * does not silence thinking text the stream carried); a reported 0 without thinking text stays 0;
 * neither: unknown. Clamped to the output count.
 */
export function reasoningOf(
  reported: number | undefined,
  thinking: number,
  output: number,
): UsageReading["reasoning"] {
  if (reported !== undefined && (reported > 0 || thinking <= 0)) {
    return { tokens: Math.min(reported, output), estimated: false };
  }
  if (thinking <= 0) return undefined;
  return { tokens: Math.min(Math.ceil(thinking / CHARS_PER_TOKEN), output), estimated: true };
}

const promptOf = (c: PartialCounts) => (c.input ?? 0) + (c.cacheRead ?? 0) + (c.cacheWrite ?? 0);

/**
 * Merges a later usage report into what a response reported so far. Provider counters only grow
 * within a response, so a report never lowers them: output keeps the larger count, and the prompt
 * side (input and its cache split) is replaced only by a report whose prompt total is not
 * smaller (Gemini adds the cache split in a later chunk; a translated Anthropic `message_delta`
 * may carry `input_tokens: 0`).
 */
export function mergeCounts(before: PartialCounts, report: PartialCounts): PartialCounts {
  const next: PartialCounts = { ...before };
  const prompt: PartialCounts = {};
  if (report.input !== undefined) prompt.input = report.input;
  if (report.cacheRead !== undefined) prompt.cacheRead = report.cacheRead;
  if (report.cacheWrite !== undefined) prompt.cacheWrite = report.cacheWrite;
  if (Object.keys(prompt).length > 0 && promptOf({ ...before, ...prompt }) >= promptOf(before)) {
    Object.assign(next, prompt);
  }
  if (report.output !== undefined) next.output = Math.max(before.output ?? 0, report.output);
  if (report.reasoning !== undefined) {
    next.reasoning = Math.max(before.reasoning ?? 0, report.reasoning);
  }
  return next;
}

/** A captured usage value back in the shape its event had (for {@link usageOf}). */
function eventOf(found: FoundUsage): unknown {
  const member = { [found.key]: found.value };
  if (found.parent === "response") return { response: member };
  if (found.parent === "message") return { type: "message_start", message: member };
  return member;
}

export interface MeterOptions {
  readonly kind: RouteKind;
  /**
   * An embeddings response (KOBE-409): it generates no text, so output is 0 and its bytes (the
   * vectors) are never counted as output; the input side is reported or estimated as usual.
   */
  readonly embeddings?: boolean;
  readonly contentType: string | undefined;
  readonly contentEncoding: string | undefined;
  readonly maxLineBytes?: number;
}

export class UsageMeter {
  private readonly mode: "sse" | "json" | "opaque";
  private readonly decoder = new StringDecoder("utf8");
  private readonly maxLine: number;
  private line = "";
  private skippingLine = false;
  /** Scans a line too long to decode for its usage member (never drops a usage report). */
  private longLine: JsonUsageScanner | undefined;
  private readonly scanner: JsonUsageScanner | undefined;
  private merged: PartialCounts = {};
  private sawFinal = false;
  private chars = 0;
  private bytes = 0;
  /** Characters of thinking text the stream carried (the reasoning estimate, KOBE-557). */
  private thinking = 0;
  /** A skipped long line: its characters, whether it is a thinking event, its last characters. */
  private longChars = 0;
  private longThinking = false;
  private longTail = "";

  constructor(private readonly options: MeterOptions) {
    const type = (options.contentType ?? "").toLowerCase();
    const encoded = options.contentEncoding && options.contentEncoding.toLowerCase() !== "identity";
    this.mode = encoded
      ? "opaque"
      : type.includes("text/event-stream")
        ? "sse"
        : type.includes("json")
          ? "json"
          : "opaque";
    this.scanner = this.mode === "json" ? new JsonUsageScanner() : undefined;
    this.maxLine = options.maxLineBytes ?? MAX_LINE_CHARS;
  }

  write(chunk: Buffer): void {
    this.bytes += chunk.length;
    if (this.mode === "json") this.scanner?.write(chunk);
    else if (this.mode === "sse") this.sse(this.decoder.write(chunk));
  }

  /** The reading once the response ended (`complete`) or was cut short. */
  /** `outputAllowance`: the output charged at least when usage is unknown (usage/charge.ts). */
  finish(
    complete: boolean,
    requestBytes: number,
    outputAllowance: number = chargedOutput(undefined),
  ): UsageReading {
    if (this.mode === "sse") this.sse(`${this.decoder.end()}\n`);
    if (this.mode === "json") {
      for (const found of this.scanner?.values ?? []) {
        this.take(usageOf(this.options.kind, eventOf(found)));
      }
    }
    const m = this.merged;
    if (this.options.embeddings) return this.embeddingsReading(complete, requestBytes);
    if (complete && this.sawFinal) {
      return this.withReasoning({
        source: "reported",
        counts: {
          input: m.input ?? 0,
          output: m.output ?? 0,
          cacheRead: m.cacheRead ?? 0,
          cacheWrite: m.cacheWrite ?? 0,
        },
      });
    }
    const generated = this.mode === "sse" ? this.chars : this.bytes;
    const promptKnown =
      m.input !== undefined || m.cacheRead !== undefined || m.cacheWrite !== undefined;
    return this.withReasoning({
      source: "estimated",
      counts: {
        input: promptKnown ? (m.input ?? 0) : Math.ceil(requestBytes / CHARS_PER_TOKEN),
        output: Math.max(m.output ?? 0, Math.ceil(generated / CHARS_PER_TOKEN), outputAllowance),
        cacheRead: m.cacheRead ?? 0,
        cacheWrite: m.cacheWrite ?? 0,
      },
    });
  }

  /** Embeddings: reported when the completed response named its input; output always 0. */
  private embeddingsReading(complete: boolean, requestBytes: number): UsageReading {
    const m = this.merged;
    const reported = complete && m.input !== undefined;
    return {
      source: reported ? "reported" : "estimated",
      counts: {
        input: m.input ?? Math.ceil(requestBytes / CHARS_PER_TOKEN),
        output: 0,
        cacheRead: m.cacheRead ?? 0,
        cacheWrite: 0,
      },
    };
  }

  private withReasoning(reading: UsageReading): UsageReading {
    const reasoning = reasoningOf(this.merged.reasoning, this.thinking, reading.counts.output);
    return reasoning ? { ...reading, reasoning } : reading;
  }

  private take(found: ReturnType<typeof usageOf>): void {
    if (!found) return;
    this.merged = mergeCounts(this.merged, found.counts);
    if (found.final) this.sawFinal = true;
  }

  private sse(text: string): void {
    let start = 0;
    for (;;) {
      const nl = text.indexOf("\n", start);
      if (nl < 0) {
        this.append(text.slice(start));
        return;
      }
      this.append(text.slice(start, nl));
      if (!this.skippingLine) this.event(this.line);
      else this.endLongLine();
      this.line = "";
      this.skippingLine = false;
      start = nl + 1;
    }
  }

  private append(part: string): void {
    if (this.skippingLine) {
      this.chars += part.length;
      this.markLong(part);
      this.longLine?.write(Buffer.from(part, "utf8"));
      return;
    }
    if (this.line.length + part.length > this.maxLine) {
      // Too long to decode whole: count it as generated text and scan it for its usage member.
      const head = this.line + part;
      this.chars += head.length;
      this.longChars = 0;
      this.longThinking = false;
      this.longTail = "";
      this.markLong(head);
      this.line = "";
      this.skippingLine = true;
      this.longLine = head.startsWith("data:") ? new JsonUsageScanner() : undefined;
      this.longLine?.write(Buffer.from(head.slice(5), "utf8"));
      return;
    }
    this.line += part;
  }

  /** Counts a part of a skipped long line and looks for a thinking mark in it. */
  private markLong(part: string): void {
    this.longChars += part.length;
    if (!this.longThinking) {
      const window = this.longTail + part;
      this.longThinking = THINKING_MARK.test(window);
      this.longTail = window.slice(-MARK_OVERLAP);
    }
  }

  private endLongLine(): void {
    if (this.longThinking) this.thinking += this.longChars;
    this.longChars = 0;
    this.longThinking = false;
    this.longTail = "";
    for (const found of this.longLine?.values ?? []) {
      this.take(usageOf(this.options.kind, eventOf(found)));
    }
    this.longLine = undefined;
  }

  private event(raw: string): void {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "" || data === "[DONE]") return;
    let value: unknown;
    try {
      value = JSON.parse(data);
    } catch {
      this.chars += data.length;
      return;
    }
    this.chars += textChars(value);
    this.thinking += thinkingChars(this.options.kind, value);
    this.take(usageOf(this.options.kind, value));
  }
}
