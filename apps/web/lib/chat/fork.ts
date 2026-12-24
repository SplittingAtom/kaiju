/**
 * "Fork to a new thread" (CE16, KOBE-216): which entry a message forks at, and how a fork names
 * where it came from. The server decides what the viewer may see: a fork names its source only
 * while the viewer may open it (`forkedFromThreadId`), and its fork point is an entry of the fork
 * itself, so it is looked up in the fork's own projection, never in the source.
 */
import type { KaijuMessageMeta } from "./tree";
import type { ThreadSummary } from "./types";

/** Neutral text for a fork whose source the viewer can't open (or that no longer exists). */
export const HIDDEN_SOURCE = "a thread you can't open";

/** A thread without a title, as the chat names it. */
export const UNTITLED_THREAD = "Untitled conversation";

/** Where a message forks: the entry the fork ends at, and a prompt to re-send there. */
export interface ForkPoint {
  readonly entryId: string;
  /** Forking at a prompt: its text, put in the new thread's composer (not sent). */
  readonly draft?: string;
}

/**
 * Where a message forks. An answer: at its last entry (its tool calls and results come along). A
 * prompt: at the entry before it, with the prompt as the new thread's draft, so the fork doesn't
 * end on an unanswered prompt (the next send would chain two user turns). None while a prompt is
 * pending or an answer is still being written, nor for a prompt with nothing above it.
 */
export function forkPointOf(meta: KaijuMessageMeta | undefined): ForkPoint | undefined {
  if (meta?.kind === "user") {
    if (meta.pending || meta.entryId === undefined || meta.parentEntryId === null) return undefined;
    return { entryId: meta.parentEntryId, draft: meta.text };
  }
  if (meta?.kind === "assistant") {
    const last = meta.live ? undefined : meta.entryIds.at(-1);
    return last === undefined ? undefined : { entryId: last };
  }
  return undefined;
}

export type ForkOrigin =
  | {
      readonly kind: "source";
      readonly threadId: string;
      readonly title: string | null;
      readonly at: string | null;
    }
  | { readonly kind: "hidden"; readonly at: string };

/** Where the thread was forked from; null for a thread that is not a fork. */
export function forkOrigin(summary: ThreadSummary | null | undefined): ForkOrigin | null {
  if (!summary) return null;
  const at = summary.forkedAtEntryId ?? null;
  if (summary.forkedFromThreadId) {
    return {
      kind: "source",
      threadId: summary.forkedFromThreadId,
      title: summary.forkedFromTitle ?? null,
      at,
    };
  }
  return at === null ? null : { kind: "hidden", at };
}
