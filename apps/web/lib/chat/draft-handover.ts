/**
 * A new conversation's draft handed from one composer to another (KOBE-940): closing the first
 * pane while the second holds a new conversation moves the second's text, files (uploads in
 * flight too), file chips, skill pick, app items, page picks, project and shared folders into the first pane, which now
 * shows that conversation.
 */

import type { ApiError } from "../api/client";
import type { MentionStore } from "./mentions";
import type { SkillPickStore } from "./skill-picks";

/** What a draft handover moves besides the text (the session's per-draft stores). */
export interface DraftStores {
  readonly attachments: {
    move(from: string, to: string, options?: { readonly uploading?: boolean }): void;
  };
  readonly mentions: { move(from: string, to: string): void };
  readonly skillPicks: { move(from: string, to: string): void };
  readonly appItems: { move(from: string, to: string): void };
  readonly pagePicks: { move(from: string, to: string): void };
  readonly drafts: {
    setAside(draft: string): string | undefined;
    move(from: string, to: string): void;
  };
}

type ReturnStores = Omit<DraftStores, "drafts" | "mentions" | "skillPicks"> & {
  readonly mentions: MentionStore;
  readonly skillPicks: SkillPickStore;
};

/** A text handed to a draft. */
export interface HandedText {
  readonly text: string;
  /** A message that was not sent: it goes before what is written there, which stays. */
  readonly unsent?: { readonly error: ApiError };
}

/**
 * The composers' texts by draft key: each composer lets its text be read while it is mounted,
 * and takes a text handed to its draft (`put`, `giveBack`) when it shows that draft.
 */
export class ComposerTexts {
  readonly #shown = new Map<string, { readonly read: () => string }>();
  readonly #handed = new Map<string, HandedText>();
  readonly #listeners = new Set<() => void>();

  /** The composer showing `draft` lets its text be read; the returned function stops it. */
  register(draft: string, read: () => string): () => void {
    const shown = { read };
    this.#shown.set(draft, shown);
    return () => {
      if (this.#shown.get(draft) === shown) this.#shown.delete(draft);
    };
  }

  /** The text of the composer showing `draft`, if one is mounted. */
  read(draft: string): string | undefined {
    return this.#shown.get(draft)?.read();
  }

  /** What stands for the composer showing `draft`: another one, or the same after it left, differs. */
  showing(draft: string): object | undefined {
    return this.#shown.get(draft);
  }

  #hand(draft: string, handed: HandedText): void {
    this.#handed.set(draft, handed);
    for (const listener of [...this.#listeners]) listener();
  }

  /** Hands `text` to the composer of `draft` (now, or when it next shows that draft). */
  put(draft: string, text: string): void {
    this.#hand(draft, { text });
  }

  /** A message whose own composer is gone goes to the one of `draft`, with why it wasn't sent. */
  giveBack(draft: string, text: string, error: ApiError): void {
    const waiting = this.#handed.get(draft)?.text;
    this.#hand(draft, { text: waiting ? `${text}\n${waiting}` : text, unsent: { error } });
  }

  /** What was handed to `draft`, once. */
  take(draft: string): HandedText | undefined {
    const handed = this.#handed.get(draft);
    this.#handed.delete(draft);
    return handed;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/** Moves a draft's files and chips to another key. */
export function moveChips(stores: Omit<DraftStores, "drafts">, from: string, to: string): void {
  if (from === to) return;
  stores.attachments.move(from, to, { uploading: true });
  stores.mentions.move(from, to);
  stores.skillPicks.move(from, to);
  stores.appItems.move(from, to);
  stores.pagePicks.move(from, to);
}

/**
 * A message that was not sent: what it carried comes back beside what the draft on screen has by
 * now. Of two picked skills the one there stays, as a message has one.
 */
export function returnChips(stores: ReturnStores, from: string, to: string): void {
  if (from === to) return;
  stores.mentions.restore(to, stores.mentions.chips(from));
  stores.mentions.clear(from);
  if (stores.skillPicks.get(to) !== undefined) stores.skillPicks.clear(from);
  moveChips(stores, from, to);
}

/**
 * Moves the new-conversation draft `from` into `to`: its text replaces the other composer's (an
 * empty text too, as the closed pane's draft goes with it) and its chips follow. What `to` is
 * sending meanwhile goes aside first (KOBE-1210).
 */
export function handOverDraft(
  texts: ComposerTexts,
  stores: DraftStores,
  from: string,
  to: string,
): void {
  if (from === to) return;
  const aside = stores.drafts.setAside(to);
  if (aside !== undefined) moveChips(stores, to, aside);
  moveChips(stores, from, to);
  stores.drafts.move(from, to);
  texts.put(to, texts.read(from) ?? "");
}
