import { SEMANTIC_MEMORY_SCOPE_LABELS } from "@kaiju/protocol";
import type { Candidate, ReviewScope } from "../memory/review-api";

/**
 * The new-memory toast above the composer (KOBE-900): the words, the timing and the destinations
 * its Review now dialog offers. Pure, so the rules are tested on their own; the components are
 * `components/chat/memory-toast.tsx` and `memory-review-dialog.tsx`.
 */

/** How long the toast stays fully visible before it fades. */
export const MEMORY_TOAST_VISIBLE_MS = 30_000;
/** How long the fade takes before the toast is removed (none under prefers-reduced-motion). */
export const MEMORY_TOAST_FADE_MS = 5_000;

/** "New memory discovered" / "3 new memories discovered". */
export function toastTitle(count: number): string {
  return count === 1 ? "New memory discovered" : `${count} new memories discovered`;
}

/** Where the dialog can put one candidate: a scope To review allows, or Discard. */
export type Destination = ReviewScope | "discard";

/** The scopes in the order the dialog lists them. */
const ORDER: readonly ReviewScope[] = ["user", "portable", "team"];

export interface DestinationOption {
  readonly value: Destination;
  readonly label: string;
  /** A Workspace memory from someone who doesn't curate: it is proposed, not saved. */
  readonly proposes: boolean;
}

/**
 * The places one candidate may go: the scopes the server allows for it (`allowedScopes`, the same
 * list To review offers: `MEMORY_CANDIDATE_SCOPES` plus All my workspaces for a preference), named
 * with SEMANTIC_MEMORY_SCOPE_LABELS, then Discard. Workspace memories from a member who doesn't
 * curate the Workspace go to its curators as a proposal, as To review's Propose… does.
 */
export function destinationsFor(
  candidate: Pick<Candidate, "allowedScopes">,
  canCurateWorkspace: boolean,
): readonly DestinationOption[] {
  const scopes = ORDER.filter((s) => candidate.allowedScopes.includes(s));
  return [
    ...scopes.map((s) => ({
      value: s,
      label:
        s === "team" && !canCurateWorkspace
          ? `${SEMANTIC_MEMORY_SCOPE_LABELS.team} (ask a curator)`
          : SEMANTIC_MEMORY_SCOPE_LABELS[s],
      proposes: s === "team" && !canCurateWorkspace,
    })),
    { value: "discard", label: "Discard", proposes: false },
  ];
}

/**
 * The choice the dialog starts with: the scope Kaiju suggested, except that a Workspace
 * suggestion for someone who doesn't curate starts on the first personal scope (proposing is
 * their explicit choice, never the default).
 */
export function defaultDestination(
  candidate: Pick<Candidate, "scope" | "allowedScopes">,
  canCurateWorkspace: boolean,
): Destination {
  const offered = destinationsFor(candidate, canCurateWorkspace);
  const suggested = offered.find((o) => o.value === candidate.scope);
  if (suggested && !suggested.proposes) return suggested.value;
  const personal = offered.find((o) => o.value !== "discard" && !o.proposes);
  return personal?.value ?? suggested?.value ?? "discard";
}

const CHANGED = "kaiju:memory-review-changed";

/** The dialog saved, proposed or discarded candidates of `threadId`: the + count reads again. */
export function announceReviewChanged(threadId: string): void {
  window.dispatchEvent(new CustomEvent<{ threadId: string }>(CHANGED, { detail: { threadId } }));
}

/** Calls `on` with the thread whenever {@link announceReviewChanged} fires; returns the unsubscribe. */
export function onReviewChanged(on: (threadId: string) => void): () => void {
  const listener = (e: Event) => on((e as CustomEvent<{ threadId: string }>).detail.threadId);
  window.addEventListener(CHANGED, listener);
  return () => window.removeEventListener(CHANGED, listener);
}
