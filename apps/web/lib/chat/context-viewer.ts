/**
 * The context viewer (KOBE-471, docs/specs/context-viewer.md): reads `GET /v1/threads/{id}/context`
 * (KOBE-470) and shapes it for the panel: the stacked gauge by kind, the text as windowed rows,
 * search. The body is validated against `@kaiju/protocol` as sent (wire casing, no camelizing);
 * every section text is untrusted and is only ever rendered as plain text.
 */
import { fetchResilient } from "../api/resilient-fetch";
import {
  THREAD_CONTEXT_ERROR_MESSAGES,
  threadContextErrorCodeSchema,
  threadContextSchema,
  threadContextWakingSchema,
  type ContextSection,
  type ContextSectionKind,
  type ThreadContext,
  type ThreadContextErrorCode,
} from "@kaiju/protocol";
import "../security/zod-jitless";
import { formatTokens } from "../admin/usage-format";
// The tokens module, not the formatter (KOBE-1080): the formatter pulls in the `yaml` parser,
// which only the context viewer needs, and every page that talks to the chat API imports this.
import { lineText, wrapLine, type FormattedLine } from "./context-format/tokens";
import { teamHeaders } from "../teams";

export type ContextRead =
  | { readonly kind: "ready"; readonly context: ThreadContext }
  | { readonly kind: "waking"; readonly retryAfterMs: number }
  | {
      readonly kind: "error";
      readonly code: string;
      readonly message: string;
      /** Asking again would not help (the viewer offers no retry). */
      readonly terminal: boolean;
    };

/** Codes after which the viewer stops asking (CV7): reading again gives the same answer. */
const TERMINAL_CODES: ReadonlySet<ThreadContextErrorCode> = new Set([
  "not_owner",
  "context_unsupported",
  "sandbox_refused",
]);

const fail = (code: string, message: string, terminal: boolean): ContextRead => ({
  kind: "error",
  code,
  message,
  terminal,
});

function failureOf(status: number, body: unknown): ContextRead {
  // Only the code is read: the message shown is the contract's own for it, never the body's.
  const known = threadContextErrorCodeSchema.safeParse(
    body !== null && typeof body === "object" ? (body as { code?: unknown }).code : undefined,
  );
  if (known.success) {
    const code = known.data;
    return fail(code, THREAD_CONTEXT_ERROR_MESSAGES[code], TERMINAL_CODES.has(code));
  }
  if (status === 401)
    return fail("unauthenticated", "Your session has ended. Sign in again.", true);
  if (status === 404) {
    return fail("thread_not_found", "This conversation no longer exists.", true);
  }
  if (status === 403) {
    return fail("forbidden", THREAD_CONTEXT_ERROR_MESSAGES.not_owner, true);
  }
  return fail(
    "context_unavailable",
    `The context could not be read (HTTP ${status}). Try again.`,
    false,
  );
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return (await res.json()) as unknown;
  } catch {
    return undefined;
  }
}

/** One read of the route. Never throws: a failure is a `ContextRead` error. */
export async function readThreadContext(
  threadId: string,
  teamId: string,
  fetchFn: typeof fetch = fetch,
): Promise<ContextRead> {
  // KOBE-1155: tried once more when it gets no answer (a reset, a pod restarting).
  const outcome = await fetchResilient(
    fetchFn,
    `/v1/threads/${encodeURIComponent(threadId)}/context`,
    {
      method: "GET",
      headers: { accept: "application/json", ...teamHeaders(teamId) },
      credentials: "same-origin",
      cache: "no-store",
    },
    { replayable: true },
  );
  if (!outcome.ok) {
    return fail(
      "network_error",
      "Kaiju is unreachable. Check your connection and try again.",
      false,
    );
  }
  const res = outcome.res;
  const body = await readJson(res);
  if (res.status === 202) {
    const waking = threadContextWakingSchema.safeParse(body);
    if (waking.success) return { kind: "waking", retryAfterMs: waking.data.retry_after_ms };
  }
  if (res.status === 200) {
    const ready = threadContextSchema.safeParse(body);
    if (ready.success) return { kind: "ready", context: ready.data };
    return fail("context_unavailable", THREAD_CONTEXT_ERROR_MESSAGES.context_unavailable, false);
  }
  return failureOf(res.status, body);
}

/** Never ask faster than this while the workspace wakes (the route allows 30 reads a minute). */
export const WAKE_FLOOR_MS = 2_000;
export const WAKE_CAP_MS = 10_000;
/** Past this the viewer stops asking and offers Refresh. */
export const WAKE_GIVE_UP_MS = 180_000;

/** The wait before the next read while waking: the server's hint, backed off ×1.5, capped. */
export function nextWakeDelay(attempt: number, retryAfterMs: number): number {
  const base = Math.max(retryAfterMs, WAKE_FLOOR_MS);
  return Math.min(Math.round(base * 1.5 ** attempt), WAKE_CAP_MS);
}

/** The gauge's kinds, bottom up in the order the model saw them; tool calls and results share one. */
export const GAUGE_KINDS = [
  "system_prompt",
  "agent_instructions",
  "skills",
  "memory",
  "viewing_file",
  "tool_definitions",
  "user_message",
  "assistant_message",
  "tools",
  "compaction_summary",
  "other",
] as const;
export type GaugeKind = (typeof GAUGE_KINDS)[number];

export const GAUGE_LABELS: Readonly<Record<GaugeKind, string>> = {
  system_prompt: "System prompt",
  agent_instructions: "Agent instructions",
  skills: "Skills",
  memory: "Memory",
  viewing_file: "Viewed file",
  tool_definitions: "Tool definitions",
  user_message: "User prompts",
  assistant_message: "Assistant replies",
  tools: "Tool calls and results",
  compaction_summary: "Compaction summary",
  other: "Other",
};

/** One section's kind, as its label in the text. */
export const SECTION_LABELS: Readonly<Record<ContextSectionKind, string>> = {
  system_prompt: "System prompt",
  agent_instructions: "Agent instructions",
  skills: "Skills",
  memory: "Memory",
  viewing_file: "Viewed file",
  tool_definitions: "Tool definition",
  user_message: "User prompt",
  assistant_message: "Assistant reply",
  tool_call: "Tool call",
  tool_result: "Tool result",
  compaction_summary: "Compaction summary",
  other: "Other",
};

export function gaugeKindOf(kind: ContextSectionKind): GaugeKind {
  return kind === "tool_call" || kind === "tool_result" ? "tools" : kind;
}

export interface GaugeSlice {
  readonly kind: GaugeKind;
  readonly tokens: number;
  /** Its part of the gauge's height, 0..1. */
  readonly share: number;
  /** Its part of the context window (or of the total without one), 0..1, for the legend. */
  readonly ofWindow: number;
  /** The first section of this kind (where a click scrolls to); null when it has none. */
  readonly firstSection: number | null;
}

export interface GaugeModel {
  readonly slices: readonly GaugeSlice[];
  /** The window the gauge is drawn against; null when unknown (then the gauge is all used). */
  readonly window: number | null;
  readonly total: number;
  readonly free: number;
  readonly freeShare: number;
  /** The context is larger than the window (a model change since, or a smaller window). */
  readonly over: boolean;
}

/**
 * Kinds the legend lists even when the call had none (KOBE-841): Memory, so the member always sees
 * what memories cost, 0 tokens included. Memory is every `memory` section (the saved memory, What
 * Kaiju knows and the per-message picks); the memory tools' definitions count as tool definitions.
 */
const ALWAYS_LISTED: ReadonlySet<GaugeKind> = new Set(["memory"]);

/** The stacked gauge: tokens per kind against the call's window (else the gauge's, else the total). */
export function gaugeModel(context: ThreadContext, fallbackWindow: number | null): GaugeModel {
  const sums = new Map<GaugeKind, { tokens: number; first: number | null }>();
  context.sections.forEach((s, i) => {
    const kind = gaugeKindOf(s.kind);
    const was = sums.get(kind);
    sums.set(kind, { tokens: (was?.tokens ?? 0) + s.tokens, first: was?.first ?? i });
  });
  const total = [...sums.values()].reduce((n, v) => n + v.tokens, 0);
  const window = context.context_window ?? fallbackWindow;
  const scale = Math.max(window ?? 0, total, 1);
  const basis = Math.max(window ?? total, 1);
  const slices = GAUGE_KINDS.flatMap((kind) => {
    const sum = sums.get(kind) ?? (ALWAYS_LISTED.has(kind) ? { tokens: 0, first: null } : null);
    if (sum === null) return [];
    return [
      {
        kind,
        tokens: sum.tokens,
        share: sum.tokens / scale,
        ofWindow: sum.tokens / basis,
        firstSection: sum.first,
      },
    ];
  });
  const free = window === null ? 0 : Math.max(window - total, 0);
  return {
    slices,
    window,
    total,
    free,
    freeShare: free / scale,
    over: window !== null && total > window,
  };
}

/** Text lines longer than this are wrapped onto the next rows (rows have one fixed height). */
export const WRAP_COLUMNS = 160;

export type TextRow =
  | { readonly type: "label"; readonly section: number }
  | {
      readonly type: "line";
      readonly section: number;
      readonly text: string;
      /** The line's formatted tokens (Formatted view); absent: plain text. */
      readonly tokens?: FormattedLine;
    };

export interface RowOptions {
  /** Sections shown as their label only (KOBE-841). */
  readonly collapsed?: ReadonlySet<number>;
  /** Only sections of this gauge kind (a legend filter, KOBE-841); null: all. */
  readonly filter?: GaugeKind | null;
  /** The Formatted view's lines of a section (cached by the caller); absent: the raw text. */
  readonly format?: (section: number) => readonly FormattedLine[];
  /** With `format`: only these sections are formatted (the rest raw until shown); absent: all. */
  readonly formatted?: ReadonlySet<number>;
}

/** The text as rows: a label row per section, then its lines unless collapsed, long lines wrapped. */
export function buildRows(
  sections: readonly ContextSection[],
  { collapsed, filter = null, format, formatted }: RowOptions = {},
): {
  readonly rows: readonly TextRow[];
  /** Each shown section's label row (undefined for a section filtered out). */
  readonly firstRow: readonly (number | undefined)[];
} {
  const rows: TextRow[] = [];
  const firstRow: (number | undefined)[] = [];
  sections.forEach((s, section) => {
    if (filter !== null && gaugeKindOf(s.kind) !== filter) {
      firstRow.push(undefined);
      return;
    }
    firstRow.push(rows.length);
    rows.push({ type: "label", section });
    if (collapsed?.has(section) === true) return;
    if (format !== undefined && (formatted === undefined || formatted.has(section))) {
      for (const line of format(section)) {
        for (const piece of wrapLine(line, WRAP_COLUMNS)) {
          rows.push({ type: "line", section, text: lineText(piece), tokens: piece });
        }
      }
      return;
    }
    for (const line of s.text.split("\n")) {
      if (line.length <= WRAP_COLUMNS) {
        rows.push({ type: "line", section, text: line });
        continue;
      }
      for (let at = 0; at < line.length; at += WRAP_COLUMNS) {
        rows.push({ type: "line", section, text: line.slice(at, at + WRAP_COLUMNS) });
      }
    }
  });
  return { rows, firstRow };
}

/** At most this many matches are listed. */
export const MAX_MATCHES = 10_000;

/** `query` as a case-insensitive literal pattern (matched on the original text); null when blank. */
export function searchPattern(query: string): RegExp | null {
  const q = query.trim();
  if (q === "") return null;
  return new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
}

/** The text rows that contain `query`, ignoring case (a match across a wrap is not found). */
export function findMatches(rows: readonly TextRow[], query: string): number[] {
  const pattern = searchPattern(query);
  if (pattern === null) return [];
  const found: number[] = [];
  for (let i = 0; i < rows.length && found.length < MAX_MATCHES; i++) {
    const row = rows[i];
    pattern.lastIndex = 0;
    if (row?.type === "line" && pattern.test(row.text)) found.push(i);
  }
  return found;
}

export interface TextPart {
  readonly text: string;
  readonly hit: boolean;
}

/**
 * `text` cut into its matches of `query` and the rest, on the original string (lower-casing can
 * change a string's length, e.g. "İ", so offsets from a lower-cased copy would misalign).
 */
export function splitMatches(text: string, query: string): TextPart[] {
  const pattern = searchPattern(query);
  if (pattern === null) return [{ text, hit: false }];
  const parts: TextPart[] = [];
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index), hit: false });
    parts.push({ text: m[0], hit: true });
    at = m.index + m[0].length;
  }
  if (at < text.length || parts.length === 0) parts.push({ text: text.slice(at), hit: false });
  return parts;
}

/** Only the thread's owner may open the viewer (CV2): unknown until its summary has loaded. */
export function mayOpenContext(
  summary: { readonly readOnly?: boolean } | null | undefined,
): boolean {
  return summary != null && summary.readOnly !== true;
}

/** Rows rendered above and below the viewport. */
export const OVERSCAN_ROWS = 20;

/** The rows `[start, end)` to render for this scroll position. */
export function visibleRange({
  scrollTop,
  viewport,
  rowPx,
  count,
}: {
  readonly scrollTop: number;
  readonly viewport: number;
  readonly rowPx: number;
  readonly count: number;
}): readonly [number, number] {
  const first = Math.floor(scrollTop / rowPx);
  const shown = Math.ceil(viewport / rowPx);
  return [Math.max(0, first - OVERSCAN_ROWS), Math.min(count, first + shown + OVERSCAN_ROWS)];
}

/** A share as the legend shows it: whole percent, one decimal under 10%, "<0.1%" for a sliver. */
export function formatShare(share: number): string {
  const pct = share * 100;
  if (pct > 0 && pct < 0.1) return "<0.1%";
  return `${pct < 10 ? pct.toFixed(1).replace(/\.0$/, "") : Math.round(pct)}%`;
}

const MISSING_LABELS: Readonly<Record<ThreadContext["missing"][number], string>> = {
  memory: "memory",
  project_instructions: "project instructions",
  viewing_file: "the viewed file",
  context_window: "the context window",
  older_history: "older history",
};

/** The notice of an approximate answer (CV4); null when exact. */
export function approximateNotice(context: ThreadContext): string | null {
  if (context.exact) return null;
  const parts = context.missing.map((m) => MISSING_LABELS[m]);
  const lead = "Approximate — the sandbox restarted since the last model call.";
  return parts.length === 0 ? lead : `${lead} May lack: ${parts.join(", ")}.`;
}

/** Where the Formatted/Raw choice is remembered, per browser (KOBE-841). */
export const CONTEXT_VIEW_KEY = "kaiju.contextViewer.view";

export type ContextView = "formatted" | "raw";

/** The remembered view; Formatted when none (or storage is unavailable). */
export function readContextView(): ContextView {
  try {
    return localStorage.getItem(CONTEXT_VIEW_KEY) === "raw" ? "raw" : "formatted";
  } catch {
    return "formatted";
  }
}

export function writeContextView(view: ContextView): void {
  try {
    localStorage.setItem(CONTEXT_VIEW_KEY, view);
  } catch {
    // Not remembered: private mode or storage blocked.
  }
}

/** A section's heading as the text and the download show it: kind, label, tokens, shortened. */
export function sectionHeading(s: ContextSection): string {
  const parts = [SECTION_LABELS[s.kind]];
  if (s.label !== "") parts.push(s.label);
  parts.push(`${formatTokens(s.tokens)} tokens`);
  if (s.truncated) parts.push("shortened");
  return parts.join(" · ");
}

const stamp = (d: Date) =>
  d
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace(/:/g, "")
    .replace("T", "-");

/** 16 random hex characters for the download's section headings. */
function randomBoundary(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `kaiju-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

const occursIn = (context: ThreadContext, boundary: string) =>
  context.sections.some((s) => s.text.includes(boundary) || s.label.includes(boundary));

/**
 * The Download (KOBE-841): the context as the panel holds it, every section's heading (kind,
 * label, exact token count) and its raw text as sent, nothing else. Built from the route's answer
 * already on screen, so it carries the same owner-only access and the same cuts (CV6) as the panel.
 */
export function contextDownload(
  context: ThreadContext,
  now: Date,
  makeBoundary: () => string = randomBoundary,
): { readonly filename: string; readonly text: string } {
  // Section text is untrusted and could contain a heading line of its own: each real heading
  // carries a random boundary that occurs nowhere in the content.
  let boundary = makeBoundary();
  for (let n = 0; n < 8 && occursIn(context, boundary); n++) boundary = makeBoundary();
  if (occursIn(context, boundary)) throw new Error("no unused download boundary");
  const head = [
    `Kaiju context of conversation ${context.thread_id}`,
    `Model: ${context.model ?? "unknown"}`,
    `Captured: ${context.captured_at ?? "no model call yet"}`,
    `Tokens: ${context.total_tokens}${context.context_window === null ? "" : ` of ${context.context_window}`} (${context.tokens_basis === "usage" ? "reported by the model" : "estimated"})`,
    `Source: ${context.source}${context.exact ? "" : ` (approximate; may lack: ${context.missing.join(", ") || "nothing listed"})`}`,
  ];
  head.push(
    `Sections: ${context.sections.length}, each starting with a line "===== ${boundary} <n>. …"; that boundary appears nowhere else in this file.`,
  );
  if (context.truncated) {
    head.push(
      `Shortened to fit${context.omitted_sections > 0 ? `; ${context.omitted_sections} sections left out of the middle` : ""}.`,
    );
  }
  const body = context.sections.map(
    (s, i) =>
      `===== ${boundary} ${i + 1}. ${SECTION_LABELS[s.kind]}${s.label === "" ? "" : ` · ${s.label}`} · ${s.tokens} tokens${s.truncated ? " · shortened" : ""} =====\n${s.text}`,
  );
  return {
    filename: `kaiju-context-${context.thread_id}-${stamp(now)}.txt`,
    text: `${head.join("\n")}\n\n${body.join("\n\n")}\n`,
  };
}
