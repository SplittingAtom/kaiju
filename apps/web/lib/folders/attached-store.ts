/**
 * What is attached to the projects and conversations on screen (KOBE-1209), read once for all who
 * show it: the composer, the Workspace Rail. A place is read while someone watches it, and again when
 * the Workspace's projects or their folders change ({@link AttachedFoldersStore.reload}).
 * Immutable snapshots for `useSyncExternalStore`.
 */
import type { ApiError, ApiResult } from "../api/client";
import type { AttachedApi, AttachedFolder, AttachedFolders, AttachPlace } from "./attached-api";

export interface AttachedState {
  readonly status: "loading" | "ready" | "error";
  readonly folders: readonly AttachedFolder[];
  readonly limit: number | null;
}

const LOADING: AttachedState = { status: "loading", folders: [], limit: null };
const keyOf = (place: AttachPlace) => `${place.kind}:${place.id}`;

interface Watched {
  readonly place: AttachPlace;
  count: number;
  /** The newest read or change; an older one's answer is dropped. */
  seq: number;
}

export class AttachedFoldersStore {
  readonly api: AttachedApi;
  readonly #watched = new Map<string, Watched>();
  readonly #listeners = new Set<() => void>();
  #states: ReadonlyMap<string, AttachedState> = new Map();

  constructor(api: AttachedApi) {
    this.api = api;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  snapshot = (): ReadonlyMap<string, AttachedState> => this.#states;

  get(place: AttachPlace): AttachedState {
    return this.#states.get(keyOf(place)) ?? LOADING;
  }

  /** Reads the place and keeps it current until the returned function is called. */
  watch(place: AttachPlace): () => void {
    const key = keyOf(place);
    const held = this.#watched.get(key);
    const entry: Watched = held ?? { place, count: 0, seq: 0 };
    entry.count += 1;
    if (held === undefined) {
      this.#watched.set(key, entry);
      void this.#read(entry);
    }
    return () => {
      entry.count -= 1;
      if (entry.count > 0) return;
      this.#watched.delete(key);
      this.#set(key, undefined);
    };
  }

  /** Reads what is on screen again: all of it, or one place. */
  reload(place?: AttachPlace): void {
    for (const entry of this.#watched.values()) {
      if (place === undefined || keyOf(entry.place) === keyOf(place)) void this.#read(entry);
    }
  }

  /** Attaches or detaches; the answer is why it was refused, or undefined once it is done. */
  async change(
    place: AttachPlace,
    folderId: string,
    attach: boolean,
  ): Promise<ApiError | undefined> {
    const entry = this.#watched.get(keyOf(place));
    const seq = entry === undefined ? 0 : ++entry.seq;
    const res = await (attach ? this.api.attach : this.api.detach)(place, folderId);
    if (!res.ok) {
      // The list on screen may be why: someone else changed it.
      if (entry) void this.#read(entry);
      return res.error;
    }
    if (entry && entry.seq === seq) this.#take(entry, res);
    else this.reload(place);
    return undefined;
  }

  async #read(entry: Watched): Promise<void> {
    const seq = ++entry.seq;
    const res = await this.api.list(entry.place);
    if (entry.seq === seq) this.#take(entry, res);
  }

  #take(entry: Watched, res: ApiResult<AttachedFolders>): void {
    const key = keyOf(entry.place);
    if (this.#watched.get(key) !== entry) return;
    if (res.ok) return this.#set(key, { status: "ready", ...res.data });
    // What was read last stays on screen.
    if (this.#states.get(key)?.status !== "ready") {
      this.#set(key, { status: "error", folders: [], limit: null });
    }
  }

  #set(key: string, state: AttachedState | undefined): void {
    const next = new Map(this.#states);
    if (state === undefined) next.delete(key);
    else next.set(key, state);
    this.#states = next;
    for (const listener of [...this.#listeners]) listener();
  }
}
