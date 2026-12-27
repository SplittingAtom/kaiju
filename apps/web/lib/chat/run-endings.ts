/**
 * How a run ended, on the answer it left (KOBE-1117, ES-1..ES-5): a failed run, a budget stop and
 * the member's Stop become the assistant message's status (assistant-ui's `incomplete`), so
 * `MessagePrimitive.Error` and `ErrorPrimitive` show the error on that message instead of a notice
 * below the conversation. Sources: the thread's run markers (`GET /v1/threads/{id}/markers`) and,
 * until they are read again, the live run's terminal event.
 */
import type { LiveRun } from "./live";
import { placeRunMarkers, type RunMarker } from "./markers";
import type { KaijuMessageMeta, ProjectedItem, Projection } from "./projection/types";

export type RunEndingKind = "failed" | "budget" | "stopped";

/** What the answer's error block shows: whitelisted fields only (ES-5), never a raw error. */
export interface RunEnding {
  readonly kind: RunEndingKind;
  readonly runId: string;
  /** One or two plain sentences: the server's own texts. */
  readonly message: string;
  /** The failure's code (failed runs only), for Details. */
  readonly code?: string | undefined;
  /** The model alias the run used, for Details. */
  readonly model?: string | undefined;
  /** The run that just ended on screen: announced once (role=alert); history stays quiet. */
  readonly live: boolean;
}

/** A failed run's message, short enough for the block (as the marker row cut it). */
export const MAX_ENDING_TEXT = 300;

const CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const MODEL_PATTERN = /^[A-Za-z0-9_.:@/+-]{1,128}$/;
/** A model alias, never a URL (an alias may hold `/`, `:` and `.`, as `openai/gpt-4.1`). */
const isAlias = (v: string) => MODEL_PATTERN.test(v) && !v.includes("://");

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clip = (text: string) =>
  text.length > MAX_ENDING_TEXT ? `${text.slice(0, MAX_ENDING_TEXT - 1)}…` : text;

/** The sentence for each ending: today's reviewed texts (run-notices, KOBE-468). */
export function endingSentence(kind: RunEndingKind, message: string | undefined): string {
  const told = message?.trim();
  switch (kind) {
    case "failed":
      return told ? `The run failed: ${clip(told)}` : "The run failed.";
    case "budget":
      return told
        ? `The run stopped after its last step: ${clip(told)}`
        : "The run stopped after its last step: a budget ran out.";
    case "stopped":
      return "Stopped.";
  }
}

function ending(
  kind: RunEndingKind,
  runId: string,
  message: string | undefined,
  code: string | undefined,
  model: string | undefined,
  live: boolean,
): RunEnding {
  return {
    kind,
    runId,
    message: endingSentence(kind, message),
    ...(kind === "failed" && code !== undefined && CODE_PATTERN.test(code) ? { code } : {}),
    ...(model !== undefined && isAlias(model) ? { model } : {}),
    live,
  };
}

const KIND_OF: Partial<Record<RunMarker["status"], RunEndingKind>> = {
  failed: "failed",
  budget_stopped: "budget",
  cancelled: "stopped",
};

const fromMarker = new WeakMap<RunMarker, RunEnding>();
const fromLive = new WeakMap<object, RunEnding>();

/** A marker's ending, the same object for the same marker (messages are reused by identity). */
function markerEnding(run: RunMarker, live: boolean): RunEnding | undefined {
  const kind = KIND_OF[run.status];
  if (kind === undefined) return undefined;
  const known = fromMarker.get(run);
  if (known && known.live === live) return known;
  const made = ending(kind, run.runId, run.message, run.code, run.model, live);
  fromMarker.set(run, made);
  return made;
}

/** The live run's ending from its terminal event; undefined for a completed or lost run. */
export function liveEnding(run: LiveRun): RunEnding | undefined {
  const terminal = run.terminal;
  if (!terminal) return undefined;
  const known = fromLive.get(terminal);
  if (known) return known;
  let made: RunEnding | undefined;
  if (terminal.type === "run.failed") {
    const { code, message } = terminal.payload.error;
    made = ending("failed", run.runId, message, code, run.model, true);
  } else if (terminal.type === "run.budget_stopped") {
    made = ending("budget", run.runId, terminal.payload.message, undefined, run.model, true);
  } else if (terminal.type === "run.interrupted" && terminal.payload.reason === "cancelled") {
    made = ending("stopped", run.runId, undefined, undefined, run.model, true);
  }
  if (made) fromLive.set(terminal, made);
  return made;
}

/** The ending a message status carries, re-checked field by field (never the raw object). */
export function endingOf(status: unknown): RunEnding | undefined {
  if (typeof status !== "object" || status === null) return undefined;
  const s = status as { type?: unknown; reason?: unknown; error?: unknown };
  if (s.type !== "incomplete" || typeof s.error !== "object" || s.error === null) return undefined;
  const e = s.error as Record<string, unknown>;
  const kind = e.kind;
  if (kind !== "failed" && kind !== "budget" && kind !== "stopped") return undefined;
  if (typeof e.runId !== "string" || typeof e.message !== "string") return undefined;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  return {
    kind,
    runId: UUID_PATTERN.test(e.runId) ? e.runId : "",
    message: clip(e.message),
    ...(str(e.code) !== undefined && CODE_PATTERN.test(e.code as string)
      ? { code: e.code as string }
      : {}),
    ...(str(e.model) !== undefined && isAlias(e.model as string)
      ? { model: e.model as string }
      : {}),
    live: e.live === true,
  };
}

/** The assistant-ui status for an ending: `error` shows `MessagePrimitive.Error`; Stop does not. */
export function endingStatus(e: RunEnding) {
  const error: Record<string, string | boolean> = {
    kind: e.kind,
    runId: e.runId,
    message: e.message,
    live: e.live,
  };
  if (e.code !== undefined) error.code = e.code;
  if (e.model !== undefined) error.model = e.model;
  return {
    type: "incomplete",
    reason: e.kind === "stopped" ? "cancelled" : "error",
    error,
  } as const;
}

export const PREFIX_ENDED = "ended:";

export interface EndedProjection {
  readonly projection: Projection;
  /** Runs shown on a message: their marker rows and notices are left out. */
  readonly shown: ReadonlySet<string>;
}

function metaOf(item: ProjectedItem): KaijuMessageMeta | undefined {
  return item.message.metadata?.custom as KaijuMessageMeta | undefined;
}

/**
 * Where the live run's ending goes: the newest message on screen that this run wrote (its
 * streamed or committed answer), else its own prompt.
 */
function liveTarget(projection: Projection, run: LiveRun): ProjectedItem | undefined {
  const committed = new Set(run.committed);
  let prompt: ProjectedItem | undefined;
  for (const item of [...projection.items].reverse()) {
    const meta = metaOf(item);
    if (meta?.kind === "assistant") {
      const wrote =
        item.message.id === `live:${run.runId}` ||
        meta.live ||
        meta.entryIds.some((id) => committed.has(id));
      if (wrote) return item;
    } else if (meta?.kind === "user" && prompt === undefined) {
      const own =
        item.message.id === `prompt:${run.runId}` ||
        (meta.entryId !== undefined && committed.has(meta.entryId));
      if (own) prompt = item;
    }
  }
  return prompt;
}

const NO_SHOWN: ReadonlySet<string> = new Set();

/**
 * The projection with each ended run's status on its answer; a failed or budget-stopped run that
 * left no answer gets an empty answer under its prompt to carry it (as assistant-ui shows an error
 * before any output); a stopped one keeps its marker row instead.
 * Runs placed elsewhere (a prompt that never reached the tree, an interrupted run) keep their
 * marker row. Returns new items; `projection` is left as it was.
 */
export function withRunEndings(
  projection: Projection,
  runs: readonly RunMarker[] | undefined,
  live: LiveRun | undefined,
): EndedProjection {
  const at = new Map<string, RunEnding>();
  const shown = new Set<string>();
  const byId = new Map(projection.items.map((i) => [i.message.id, i] as const));
  const parents = new Set(projection.items.map((i) => i.parentId));
  const place = (item: ProjectedItem, e: RunEnding) => {
    const meta = metaOf(item);
    if (meta?.kind === "assistant" && meta.appCard !== true) {
      at.set(item.message.id, e);
      shown.add(e.runId);
    } else if (meta?.kind === "user" && e.kind !== "stopped" && !parents.has(item.message.id)) {
      // A Stop before the first token left no answer: no empty answer for it (it would carry
      // answer actions, Regenerate among them, and no footer); the run keeps its Stopped marker
      // row under the prompt, the quiet receipt, as before KOBE-1117.
      at.set(item.message.id, e);
      shown.add(e.runId);
    }
  };
  const liveRun = live?.terminal ? live : undefined;
  if (runs && runs.length > 0) {
    for (const [id, placed] of placeRunMarkers(runs, projection)) {
      const item = byId.get(id);
      // Only a run whose prompt reached the tree: one placed by its parent entry sits on the
      // answer before it, which that run never wrote (it keeps its marker row).
      const last = placed.findLast(
        (r) => KIND_OF[r.status] !== undefined && r.userEntryId !== null,
      );
      if (!item || !last) continue;
      const e = markerEnding(last, last.runId === liveRun?.runId);
      if (e) place(item, e);
    }
  }
  if (liveRun && !shown.has(liveRun.runId)) {
    const e = liveEnding(liveRun);
    const target = e ? liveTarget(projection, liveRun) : undefined;
    if (e && target && !at.has(target.message.id)) place(target, e);
  }
  if (at.size === 0) return { projection, shown: NO_SHOWN };
  let headId = projection.headId;
  const items: ProjectedItem[] = [];
  for (const item of projection.items) {
    const e = at.get(item.message.id);
    if (!e) {
      items.push(item);
      continue;
    }
    if (item.message.role === "assistant") {
      items.push({
        ...item,
        message: { ...item.message, status: endingStatus(e) },
        deps: [...item.deps, e],
      });
      continue;
    }
    items.push(item);
    const id = `${PREFIX_ENDED}${e.runId}`;
    const meta: KaijuMessageMeta = { kind: "assistant", entryIds: [], live: false };
    items.push({
      parentId: item.message.id,
      message: {
        id,
        role: "assistant",
        content: [],
        status: endingStatus(e),
        metadata: { custom: meta },
      },
      deps: [e, item.message.id],
    });
    if (headId === item.message.id) headId = id;
  }
  return { projection: { ...projection, items, headId }, shown };
}
