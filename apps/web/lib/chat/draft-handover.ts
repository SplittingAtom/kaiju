/**
 * A new conversation's draft handed from one composer to another (KOBE-940): closing the first
 * pane while the second holds a new conversation moves the second's text, files (uploads in
 * flight too), file chips, skill pick, app items, page picks, project and shared folders into the first pane, which now
 * shows that conversation.
 */

/** What a draft handover moves besides the text (the session's per-draft stores). */
export interface DraftStores {
  readonly attachments: {
    move(from: string, to: string, options?: { readonly uploading?: boolean }): void;
  };
  readonly mentions: { move(from: string, to: string): void };
  readonly skillPicks: { move(from: string, to: string): void };
  readonly appItems: { move(from: string, to: string): void };
  readonly pagePicks: { move(from: string, to: string): void };
  readonly drafts: { move(from: string, to: string): void };
}

/**
 * The composers' texts by draft key: each composer lets its text be read while it is mounted,
 * and takes a text handed to its draft (`put`) when it shows that draft.
 */
export class ComposerTexts {
  readonly #readers = new Map<string, () => string>();
  readonly #handed = new Map<string, string>();
  readonly #listeners = new Set<() => void>();

  /** The composer showing `draft` lets its text be read; the returned function stops it. */
  register(draft: string, read: () => string): () => void {
    this.#readers.set(draft, read);
    return () => {
      if (this.#readers.get(draft) === read) this.#readers.delete(draft);
    };
  }

  /** The text of the composer showing `draft`, if one is mounted. */
  read(draft: string): string | undefined {
    return this.#readers.get(draft)?.();
  }

  /** Hands `text` to the composer of `draft` (now, or when it next shows that draft). */
  put(draft: string, text: string): void {
    this.#handed.set(draft, text);
    for (const listener of [...this.#listeners]) listener();
  }

  /** The text handed to `draft`, once. */
  take(draft: string): string | undefined {
    const text = this.#handed.get(draft);
    this.#handed.delete(draft);
    return text;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/**
 * Moves the new-conversation draft `from` into `to`: its text replaces the other composer's (an
 * empty text too, as the closed pane's draft goes with it) and its chips follow.
 */
export function handOverDraft(
  texts: ComposerTexts,
  stores: DraftStores,
  from: string,
  to: string,
): void {
  if (from === to) return;
  stores.attachments.move(from, to, { uploading: true });
  stores.mentions.move(from, to);
  stores.skillPicks.move(from, to);
  stores.appItems.move(from, to);
  stores.pagePicks.move(from, to);
  stores.drafts.move(from, to);
  texts.put(to, texts.read(from) ?? "");
}
