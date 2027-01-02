/**
 * What a conversation not created yet starts with besides its text and files: its project
 * (KOBE-588) and its shared folders (KOBE-1209, AT2, AT9). Kept per draft (`newDraftKey`): each
 * pane of a split has its own. While the conversation is being created the choices stay as they are
 * and can't change. Immutable snapshots for `useSyncExternalStore`.
 */

/** A send refused because of the draft's project (NC5): no longer usable, or the mount limit. */
export interface DraftProjectIssue {
  readonly kind: "unusable" | "too_many_mounts";
  readonly message: string;
}

export interface NewDraft {
  readonly projectId: string | null;
  /** Why the last send was refused because of the project (NC5). */
  readonly projectIssue: DraftProjectIssue | null;
  /** Folders the member attached. */
  readonly added: readonly string[];
  /** Folders the member took off, whether or not the page knew them as marked. */
  readonly removed: readonly string[];
  /** Why the last send was refused because of the folders. */
  readonly folderIssue: string | null;
  /** The conversation is being created with these. */
  readonly sending: boolean;
}

export const EMPTY_DRAFT: NewDraft = {
  projectId: null,
  projectIssue: null,
  added: [],
  removed: [],
  folderIssue: null,
  sending: false,
};

/** One creation of a conversation from a draft. */
export interface DraftSend {
  readonly draft: NewDraft;
  /** The marked folders on screen when it was sent; undefined when their list was not read yet. */
  readonly marked: readonly string[] | undefined;
  /**
   * It was refused: the draft can change again and says why. False when the member has left that
   * draft meanwhile; nothing changes then.
   */
  refused(issue?: {
    readonly project?: DraftProjectIssue | null;
    readonly folders?: string | null;
  }): boolean;
  /** It exists: its choices stay on screen until {@link NewDraftStore.arrived}. */
  created(threadId: string): void;
}

interface Entry {
  now: NewDraft;
  /** The conversation made of it. */
  threadId?: string;
  /** The pane that sends it is gone: no composer will show that conversation. */
  left?: boolean;
}

export class NewDraftStore {
  readonly #drafts = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();
  #marked: readonly string[] | undefined;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  get(draft: string): NewDraft {
    return this.#drafts.get(draft)?.now ?? EMPTY_DRAFT;
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }

  #change(draft: string, change: Partial<NewDraft>): void {
    const entry = this.#drafts.get(draft) ?? { now: EMPTY_DRAFT };
    if (entry.now.sending) return;
    entry.now = { ...entry.now, ...change };
    this.#drafts.set(draft, entry);
    this.#notify();
  }

  /** Picks (or, with null, removes) the project; any earlier refusal is forgotten (NC5). */
  setProject(draft: string, projectId: string | null): void {
    this.#change(draft, { projectId, projectIssue: null });
  }

  /** `marked`: every new conversation gets the folder, unless it is taken off here. */
  setFolder(draft: string, folderId: string, attached: boolean, marked: boolean): void {
    const without = (ids: readonly string[]) => ids.filter((id) => id !== folderId);
    const { added, removed } = this.get(draft);
    this.#change(draft, {
      added: attached && !marked ? [...without(added), folderId] : without(added),
      removed: attached ? without(removed) : [...without(removed), folderId],
      folderIssue: null,
    });
  }

  /** The marked folders on screen now: what a draft is sent with is what its member saw. */
  sawMarked(ids: readonly string[]): void {
    this.#marked = ids;
  }

  /** Forgets attached folders that are gone; why a send was refused stays. */
  keepOnly(known: ReadonlySet<string>): void {
    for (const [draft, { now }] of this.#drafts) {
      const added = now.added.filter((id) => known.has(id));
      if (added.length !== now.added.length) this.#change(draft, { added });
    }
  }

  /**
   * The draft ends (another conversation, New conversation): the next one starts without these. Not
   * when the pane goes to the conversation made of it (`next`): the draft is on screen until then.
   */
  end(draft: string, next?: string): void {
    if (next !== undefined && this.#drafts.get(draft)?.threadId === next) return;
    if (this.#drafts.delete(draft)) this.#notify();
  }

  /** Its pane closes: the draft ends, unless it is being sent and may still be refused. */
  close(draft: string): void {
    const entry = this.#drafts.get(draft);
    if (entry?.now.sending === true && entry.threadId === undefined) entry.left = true;
    else this.end(draft);
  }

  /** A draft handed to the other pane (KOBE-940), also while it is being sent. */
  move(from: string, to: string): void {
    const entry = this.#drafts.get(from);
    this.#drafts.delete(from);
    if (entry === undefined || entry.threadId !== undefined) this.#drafts.delete(to);
    else {
      entry.left = entry.now.sending;
      this.#drafts.set(to, entry);
    }
    this.#notify();
  }

  /** The conversation is being created from `draft`, which can't change until that settles. */
  send(draft: string): DraftSend {
    const sent = this.get(draft);
    const entry: Entry = { now: { ...sent, sending: true } };
    this.#drafts.set(draft, entry);
    this.#notify();
    return {
      draft: sent,
      marked: this.#marked,
      refused: ({ project = null, folders = null } = {}) => {
        if (![...this.#drafts.values()].includes(entry)) return false;
        entry.now = { ...sent, projectIssue: project, folderIssue: folders, sending: false };
        this.#notify();
        return true;
      },
      created: (threadId) => {
        entry.threadId = threadId;
        if (entry.left !== true) return;
        for (const [key, held] of this.#drafts) if (held === entry) this.end(key);
      },
    };
  }

  /** The pane's composer shows `threadId`: a draft that became it ends. */
  arrived(draft: string, threadId: string): void {
    if (this.#drafts.get(draft)?.threadId === threadId) this.end(draft);
  }
}
