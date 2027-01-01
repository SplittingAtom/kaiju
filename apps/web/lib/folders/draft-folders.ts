/**
 * The shared folders of a conversation not created yet (KOBE-1209, AT2): those the member attached,
 * sent with its creation (`folder_ids`), and the ones every new conversation gets that they took
 * off, detached before its first message. Immutable snapshots for `useSyncExternalStore`.
 */
export interface DraftFolders {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  /** Why the last send was refused because of them. */
  readonly issue: string | null;
}

const NONE: DraftFolders = { added: [], removed: [], issue: null };

export class DraftFolderStore {
  #now = NONE;
  readonly #listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  snapshot = (): DraftFolders => this.#now;

  #replace(next: DraftFolders): void {
    this.#now = next;
    for (const listener of [...this.#listeners]) listener();
  }

  /** `marked`: every new conversation gets the folder, unless it is taken off here. */
  set(folderId: string, attached: boolean, marked: boolean): void {
    const without = (ids: readonly string[]) => ids.filter((id) => id !== folderId);
    const { added, removed } = this.#now;
    this.#replace({
      added: attached && !marked ? [...without(added), folderId] : without(added),
      removed: !attached && marked ? [...without(removed), folderId] : without(removed),
      issue: null,
    });
  }

  /** Forgets attached folders that are gone; why a send was refused stays. */
  keepOnly(known: ReadonlySet<string>): void {
    const added = this.#now.added.filter((id) => known.has(id));
    if (added.length !== this.#now.added.length) this.#replace({ ...this.#now, added });
  }

  /** Taken by the conversation's creation; the next draft starts without them. */
  take(): DraftFolders {
    const taken = this.#now;
    this.clear();
    return taken;
  }

  /** A refused send gives the draft its folders back, and says why if they were the reason. */
  restore(taken: DraftFolders, issue: string | null): void {
    this.#replace({ ...taken, issue });
  }

  clear(): void {
    if (this.#now !== NONE) this.#replace(NONE);
  }
}
