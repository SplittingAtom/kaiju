"use client";

/**
 * When a learning pass finishes (KOBE-396, SM16; KOBE-900): the pass UI (KOBE-395, the `+` menu's
 * Learn, `use-learn.ts`) calls {@link announcePassCompleted} for a pass it watched end on the
 * thread on screen, and the composer's new-memory toast ({@link onPassCompleted},
 * `components/chat/memory-toast.tsx`) shows what it found, with Review now. Until KOBE-900 To
 * review opened by itself over the chat instead. Elsewhere the candidates wait, counted on `+` and
 * in the bell (the server's `memory.review.candidates_ready` notice, written with the pass).
 */

export interface PassCompleted {
  readonly threadId: string;
  readonly passId: string;
  /** Candidates the thread has waiting in To review after the pass. */
  readonly candidates: number;
}

const EVENT = "kaiju:memory-pass-completed";

/** Tells the workspace a pass finished (the pass UI calls this on `memory.pass.completed`). */
export function announcePassCompleted(pass: PassCompleted): void {
  window.dispatchEvent(new CustomEvent<PassCompleted>(EVENT, { detail: pass }));
}

/** Calls `on` for every finished pass announced; returns the unsubscribe. */
export function onPassCompleted(on: (pass: PassCompleted) => void): () => void {
  const listener = (e: Event) => on((e as CustomEvent<PassCompleted>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
