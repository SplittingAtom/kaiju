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

export class ViewingStore {
  #path: string | undefined;
  #dismissed: string | undefined;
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
    dismissed: string | undefined,
    owners: readonly string[] | undefined = this.#owners,
  ) {
    const same = owners?.join("\n") === this.#owners?.join("\n");
    if (path === this.#path && dismissed === this.#dismissed && same) return;
    this.#path = path;
    this.#dismissed = dismissed;
    this.#owners = owners;
    for (const l of this.#listeners) l();
  }

  /** The viewed file, unless its chip was removed; for `owner`, only when its pane holds it. */
  current = (owner?: string): string | undefined => {
    if (this.#path === this.#dismissed) return undefined;
    if (owner !== undefined && this.#owners !== undefined && !this.#owners.includes(owner)) {
      return undefined;
    }
    return this.#path;
  };

  /** A file tab came on screen, held by `owners`' panes (all, when not given). */
  show(path: string, owners?: readonly string[]): void {
    this.#set(path, path === this.#dismissed ? this.#dismissed : undefined, owners);
  }

  /** `path`'s tab left the screen (another tab, closed, column hidden). */
  hide(path: string): void {
    if (this.#path === path) this.#set(undefined, this.#dismissed);
  }

  /** `path`'s tab closed: opening it again shows its chip again. */
  closed(path: string): void {
    this.hide(path);
    if (this.#dismissed === path) this.#set(this.#path, undefined);
  }

  /** The member removed the chip. */
  dismiss(): void {
    if (this.#path !== undefined) this.#set(this.#path, this.#path);
  }

  /** The message body's `viewing`, for a message of `owner` (a thread id or new-draft key). */
  body(owner?: string): MessageViewing | undefined {
    const path = this.current(owner);
    return path === undefined ? undefined : { path };
  }
}
