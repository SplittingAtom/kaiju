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
  /**
   * It exists: its choices stay on screen until {@link NewDraftStore.arrived}. When its composer
   * does not show that draft any more (`shown` of the draft's key), nobody arrives: it ends now.
   */
  created(threadId: string, shown: (draft: string) => boolean): void;
}

interface Entry {
  now: NewDraft;
  /** The conversation made of it. */
  threadId?: string;
}

/** Follows a draft while its message is sent, since closing the first pane can move it. */
export interface DraftTrack {
  /** Where its files and chips are. */
  readonly key: string;
  /** The draft on screen in its place: another one than `key` once it was set aside. */
  readonly onScreen: string;
  /** The pane that sends it is still there, whatever it shows. */
  paneOpen(): boolean;
}

export class NewDraftStore {
  readonly #drafts = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();
  readonly #tracks = new Set<{ key: string; onScreen: string }>();
  #aside = 0;
  /** The panes on screen, by the key of their draft. */
  readonly #panes = new Map<string, object>();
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

  /** A ticked folder is the member's own choice, also one that every new conversation gets. */
  setFolder(draft: string, folderId: string, attached: boolean): void {
    const without = (ids: readonly string[]) => ids.filter((id) => id !== folderId);
    const { added, removed } = this.get(draft);
    this.#change(draft, {
      added: attached ? [...without(added), folderId] : without(added),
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
    if (next !== undefined && this.became(draft, next)) return;
    if (this.#drafts.delete(draft)) this.#notify();
  }

  /** `threadId` was made of this draft, whose pane does not show it yet. */
  became(draft: string, threadId: string): boolean {
    return this.#drafts.get(draft)?.threadId === threadId;
  }

  /** Its pane closes: the draft ends, unless it is being sent and may still be refused. */
  close(draft: string): void {
    const entry = this.#drafts.get(draft);
    if (entry?.now.sending !== true || entry.threadId !== undefined) this.end(draft);
  }

  /**
   * Another draft takes the place of `draft`: when that one is being sent, the key its files and
   * chips go to meanwhile, so that they stay apart from the other's (KOBE-1210).
   */
  setAside(draft: string): string | undefined {
    const sending = [...this.#tracks].filter((track) => track.key === draft);
    if (sending.length === 0) return undefined;
    const key = `sending:${(this.#aside += 1)}`;
    for (const track of sending) track.key = key;
    return key;
  }

  /** A draft handed to the other pane (KOBE-940), also while it is being sent. */
  move(from: string, to: string): void {
    for (const track of this.#tracks) {
      if (track.key === from) track.key = to;
      if (track.onScreen === from) track.onScreen = to;
    }
    const entry = this.#drafts.get(from);
    this.#drafts.delete(from);
    if (entry === undefined || entry.threadId !== undefined) this.#drafts.delete(to);
    else this.#drafts.set(to, entry);
    this.#notify();
  }

  /** The pane of `draft` is on screen until the returned function is called. */
  openPane(draft: string): () => void {
    const pane = {};
    this.#panes.set(draft, pane);
    return () => {
      if (this.#panes.get(draft) === pane) this.#panes.delete(draft);
    };
  }

  /** Runs `work` with where the draft is meanwhile. */
  async follow<T>(draft: string, work: (at: DraftTrack) => Promise<T>): Promise<T> {
    const pane = this.#panes.get(draft);
    const track = {
      key: draft,
      onScreen: draft,
      paneOpen: () => pane !== undefined && this.#panes.get(draft) === pane,
    };
    this.#tracks.add(track);
    try {
      return await work(track);
    } finally {
      this.#tracks.delete(track);
    }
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
      created: (threadId, shown) => {
        entry.threadId = threadId;
        for (const [key, held] of this.#drafts) if (held === entry && !shown(key)) this.end(key);
      },
    };
  }

  /** The pane's composer shows `threadId`: a draft that became it ends. */
  arrived(draft: string, threadId: string): void {
    if (this.became(draft, threadId)) this.end(draft);
  }
}
