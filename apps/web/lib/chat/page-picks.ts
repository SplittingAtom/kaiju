/**
 * Elements picked in a rendered HTML page (KOBE-880, html-iteration HI12) as chips on the
 * composer on screen: each names the element (tag, text, a short selector, the file and its line),
 * so "make this bigger" points at it. A chip never sends anything by itself; the member's next
 * message carries the chips still shown, appended to its text. Every change makes new objects.
 */

/** The most picks one draft holds. */
export const PAGE_PICKS_MAX = 10;

type Listener = () => void;
const NONE: readonly string[] = [];

export class PagePickStore {
  #byDraft: ReadonlyMap<string, readonly string[]> = new Map();
  #listeners: readonly Listener[] = [];
  /** The writable composers on screen, the one mounted last at the end. */
  #targets: readonly { readonly draft: string }[] = [];

  subscribe = (listener: Listener): (() => void) => {
    this.#listeners = [...this.#listeners, listener];
    return () => {
      this.#listeners = this.#listeners.filter((l) => l !== listener);
    };
  };

  #put(draft: string, picks: readonly string[]) {
    const next = new Map(this.#byDraft);
    if (picks.length === 0) next.delete(draft);
    else next.set(draft, picks);
    this.#byDraft = next;
    for (const l of this.#listeners) l();
  }

  /** A writable composer on screen takes picks for its draft until the returned call. */
  attach(draft: string): () => void {
    const own = { draft };
    this.#targets = [...this.#targets, own];
    return () => {
      this.#targets = this.#targets.filter((t) => t !== own);
    };
  }

  /** The draft of the composer on screen, if any. */
  target(): string | undefined {
    return this.#targets.at(-1)?.draft;
  }

  /** Adds a pick to the composer on screen; false when there is none or its chips are full. */
  add(label: string): boolean {
    const draft = this.target();
    if (draft === undefined) return false;
    const current = this.forDraft(draft);
    if (current.includes(label)) return true;
    if (current.length >= PAGE_PICKS_MAX) return false;
    this.#put(draft, [...current, label]);
    return true;
  }

  remove(draft: string, label: string): void {
    const current = this.forDraft(draft);
    if (current.includes(label))
      this.#put(
        draft,
        current.filter((l) => l !== label),
      );
  }

  /** After a send: drops the chips that went; one picked meanwhile stays. */
  removeSent(draft: string, sent: readonly string[]): void {
    const current = this.forDraft(draft);
    const left = current.filter((l) => !sent.includes(l));
    if (left.length !== current.length) this.#put(draft, left);
  }

  clear(draft: string): void {
    if (this.#byDraft.has(draft)) this.#put(draft, NONE);
  }

  /** A new conversation's chips follow it when its first message did not go. */
  move(from: string, to: string): void {
    const picks = this.forDraft(from);
    if (picks.length === 0) return;
    this.clear(from);
    this.#put(to, [...new Set([...this.forDraft(to), ...picks])].slice(0, PAGE_PICKS_MAX));
  }

  /** A stable snapshot (the same array until the draft's chips change). */
  forDraft(draft: string): readonly string[] {
    return this.#byDraft.get(draft) ?? NONE;
  }

  /** The message text with the draft's chips after it, one line each. */
  contentFor(draft: string, text: string): string {
    const picks = this.forDraft(draft).map((l) => `[Picked in the page: ${l}]`);
    if (picks.length === 0) return text;
    return [text, picks.join("\n")].filter((p) => p !== "").join("\n\n");
  }
}
