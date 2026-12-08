/**
 * The workspace file the member is looking at (KOBE-463, spec FE7): the active file tab of the
 * artifact column. The composer shows it as a removable "Viewing <file>" chip and each message
 * sends it as `viewing: {path}`; the server adds a bounded copy to that run's context. Removing
 * the chip holds for that file until another one is viewed.
 *
 * With split conversations (KOBE-947) the tab belongs to the threads of the panes that hold it
 * (`owners`: their thread ids, or a pane's new-draft key): only their messages send it, and only
 * their composers show the chip. A new conversation holds no tabs, so it never views the other
 * pane's file.
 */
import type { MessageViewing } from "@kaiju/protocol";

/**
 * What a message says about the viewed file: the file open now (`{path}`), or for a regenerate
 * the prompt it sends again (`{fromEntry}`): the server reuses the path that prompt's run viewed
 * and reads the file again (KOBE-467, FE7).
 */
export type ViewingChoice = MessageViewing | { readonly fromEntry: string };

/** The `sendMessage` body fields for a {@link ViewingChoice}. */
export function viewingBody(choice: ViewingChoice | undefined): {
  readonly viewing?: MessageViewing;
  readonly viewingFromEntry?: string;
} {
  if (choice === undefined) return {};
  return "fromEntry" in choice ? { viewingFromEntry: choice.fromEntry } : { viewing: choice };
}

type Listener = () => void;

/** The key of a removal made without an owner: it holds for every pane. */
const ANY = "";

export class ViewingStore {
  #path: string | undefined;
  /**
   * The file whose chip was removed, per owner (KOBE-947 review: removing it in one pane leaves
   * the other pane sending it); `ANY` for a removal made without one.
   */
  #dismissed: ReadonlyMap<string, string> = new Map();
  /** The drafts (thread ids, new-draft keys) whose pane holds the tab; undefined: any. */
  #owners: readonly string[] | undefined;
  #listeners: readonly Listener[] = [];

  subscribe = (listener: Listener): (() => void) => {
    this.#listeners = [...this.#listeners, listener];
    return () => {
      this.#listeners = this.#listeners.filter((l) => l !== listener);
    };
  };

  #set(
    path: string | undefined,
    dismissed: ReadonlyMap<string, string>,
    owners: readonly string[] | undefined = this.#owners,
  ) {
    const key = (m: ReadonlyMap<string, string>) => [...m].map(([k, v]) => `${k}\t${v}`).join("\n");
    const same =
      owners?.join("\n") === this.#owners?.join("\n") && key(dismissed) === key(this.#dismissed);
    if (path === this.#path && same) return;
    this.#path = path;
    this.#dismissed = dismissed;
    this.#owners = owners;
    for (const l of this.#listeners) l();
  }

  /** The removals that still name `path` (any other file's are forgotten). */
  #keptFor(path: string | undefined): ReadonlyMap<string, string> {
    return new Map([...this.#dismissed].filter(([, p]) => p === path));
  }

  /** The viewed file, unless its chip was removed; for `owner`, only when its pane holds it. */
  current = (owner?: string): string | undefined => {
    const path = this.#path;
    if (path === undefined || this.#dismissed.get(ANY) === path) return undefined;
    if (owner === undefined) return path;
    if (this.#dismissed.get(owner) === path) return undefined;
    if (this.#owners !== undefined && !this.#owners.includes(owner)) return undefined;
    return path;
  };

  /** A file tab came on screen, held by `owners`' panes (all, when not given). */
  show(path: string, owners?: readonly string[]): void {
    this.#set(path, this.#keptFor(path), owners);
  }

  /** `path`'s tab left the screen (another tab, closed, column hidden). */
  hide(path: string): void {
    if (this.#path === path) this.#set(undefined, this.#dismissed);
  }

  /** `path`'s tab closed: opening it again shows its chip again. */
  closed(path: string): void {
    this.hide(path);
    this.#set(this.#path, new Map([...this.#dismissed].filter(([, p]) => p !== path)));
  }

  /** The member removed the chip (in `owner`'s pane; everywhere without one). */
  dismiss(owner?: string): void {
    const path = this.#path;
    if (path === undefined) return;
    this.#set(path, new Map(this.#dismissed).set(owner ?? ANY, path));
  }

  /** The message body's `viewing`, for a message of `owner` (a thread id or new-draft key). */
  body(owner?: string): MessageViewing | undefined {
    const path = this.current(owner);
    return path === undefined ? undefined : { path };
  }
}
