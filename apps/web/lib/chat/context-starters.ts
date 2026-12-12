/**
 * Context-aware starters in the browser (KOBE-1002, spec docs/specs/smart-starters.md §7): what a
 * new conversation's composer holds, as the artifacts `POST /v1/context-starters` takes, and the
 * loader that asks for its chips: the template stage at once, the model stage
 * {@link CONTEXT_STARTERS_DEBOUNCE_MS} after the last change (CSD-1), each new set aborting the
 * previous request, an answer for an older set dropped. A model failure, a cap, the rate limit or
 * an empty reply keeps the template chips, silently (CSD-2); `403 disabled` stops the asking.
 */
import {
  CONTEXT_STARTER_ARTIFACTS_MAX,
  CONTEXT_STARTERS_DEBOUNCE_MS,
  contextStarterArtifactSchema,
  type ContextStarterArtifact,
  type ContextStarterChip,
  type ContextStartersRequest,
  type ContextStartersResponse,
  type ContextStarterSource,
} from "@kaiju/protocol";
import type { AppItem } from "../apps/app-items";
import type { ApiResult } from "../api/client";
import type { DraftFile } from "./attachments";

export { CONTEXT_STARTERS_DEBOUNCE_MS };

/** One request to the server; `signal` aborts it when the attachment set changes. */
export type ContextStartersCall = (
  body: ContextStartersRequest,
  signal: AbortSignal,
) => Promise<ApiResult<ContextStartersResponse>>;

/** The object kinds the server takes; any other item kind is a generic `item`. */
const OBJECT_KINDS = new Set<string>(["table", "view", "item"]);

/**
 * The draft's artifacts in the request's form: finished uploads (one still uploading or failed
 * has no file id yet), `@file` chips, then connector objects whose connector is known (an item
 * restored from a sent message's references has none). One the request schema refuses is left
 * out rather than failing the others. At most {@link CONTEXT_STARTER_ARTIFACTS_MAX}.
 */
export function artifactsOfDraft(draft: {
  readonly files: readonly DraftFile[];
  readonly mentions: readonly string[];
  readonly items: readonly AppItem[];
}): ContextStarterArtifact[] {
  const uploads: ContextStarterArtifact[] = draft.files.flatMap((f) =>
    f.status === "done" && f.fileId !== undefined ? [{ kind: "upload", fileId: f.fileId }] : [],
  );
  const files: ContextStarterArtifact[] = draft.mentions.map((path) => ({
    kind: "workspace_file",
    path,
  }));
  const objects: ContextStarterArtifact[] = draft.items.flatMap((item) => {
    if (item.connectorId === undefined) return [];
    const attach = item.attach;
    const objectKind = attach?.objectKind ?? (OBJECT_KINDS.has(item.kind) ? item.kind : "item");
    return [
      {
        kind: "object" as const,
        connectorId: item.connectorId,
        objectKind: objectKind as "table" | "view" | "item",
        ref: attach?.ref ?? item.name,
        name: item.name,
        ...(attach?.describe === undefined ? {} : { describe: attach.describe }),
        ...(attach?.sample === undefined ? {} : { sample: attach.sample }),
      },
    ];
  });
  return [...uploads, ...files, ...objects]
    .flatMap((a) => {
      const parsed = contextStarterArtifactSchema.safeParse(a);
      return parsed.success ? [parsed.data] : [];
    })
    .slice(0, CONTEXT_STARTER_ARTIFACTS_MAX);
}

export interface ContextStartersView {
  readonly chips: readonly ContextStarterChip[];
  readonly source: ContextStarterSource | null;
  /** A set is attached and its model stage has not answered yet. */
  readonly pending: boolean;
  /**
   * How many times model chips replaced the template chips in this composer, never reset (the
   * row announces each once).
   */
  readonly updates: number;
}

const IDLE: ContextStartersView = { chips: [], source: null, pending: false, updates: 0 };

export interface ContextStarterLoaderOptions {
  /** The server answered `403 disabled`: the Site, the Workspace or the member turned it off. */
  readonly onDisabled?: (() => void) | undefined;
  readonly debounceMs?: number | undefined;
}

/** One composer's context chips, observable with `useSyncExternalStore`. */
export class ContextStarterLoader {
  readonly #call: ContextStartersCall;
  readonly #options: ContextStarterLoaderOptions;
  readonly #listeners = new Set<() => void>();
  #view: ContextStartersView = IDLE;
  #key: string | null = null;
  #abort: AbortController | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(call: ContextStartersCall, options: ContextStarterLoaderOptions = {}) {
    this.#call = call;
    this.#options = options;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): ContextStartersView => this.#view;

  /** The composer's agent and artifacts now; a set already asked for asks nothing new. */
  update(agentId: string | null, artifacts: readonly ContextStarterArtifact[]): void {
    const key = artifacts.length === 0 ? null : JSON.stringify({ agentId, artifacts });
    if (key === this.#key) return;
    this.#key = key;
    this.#cancel();
    if (key === null) {
      this.#set({ ...IDLE, updates: this.#view.updates });
      return;
    }
    const abort = new AbortController();
    this.#abort = abort;
    const body = { agentId, artifacts: [...artifacts] };
    // Only a fresh model answer outranks the template answer; a failed one never drops it.
    let modelFresh = false;
    let modelSettled = false;
    let templateSettled = false;
    // The previous set's chips go at once: they were about other attachments.
    this.#set({ chips: [], source: null, pending: true, updates: this.#view.updates });
    void this.#ask({ ...body, stage: "template" }, abort.signal).then((res) => {
      if (res === undefined || modelFresh) return;
      templateSettled = true;
      this.#set({
        ...this.#view,
        chips: res.ok ? res.data.chips : [],
        source: res.ok ? res.data.source : null,
        pending: !modelSettled,
      });
    });
    this.#timer = setTimeout(() => {
      void this.#ask({ ...body, stage: "model" }, abort.signal).then((res) => {
        if (res === undefined) return;
        modelSettled = true;
        const fresh = res.ok && res.data.source !== "template" && res.data.chips.length > 0;
        if (fresh) {
          modelFresh = true;
          this.#set({
            chips: res.data.chips,
            source: res.data.source,
            pending: false,
            updates: this.#view.updates + 1,
          });
        } else {
          // CSD-2: the template chips stay; still waiting for them if they have not come yet.
          this.#set({ ...this.#view, pending: !templateSettled });
        }
      });
    }, this.#options.debounceMs ?? CONTEXT_STARTERS_DEBOUNCE_MS);
  }

  /** Stops everything in flight (the composer went away); the next update asks afresh. */
  dispose(): void {
    this.#cancel();
    this.#key = null;
  }

  /** The answer, or undefined when it was aborted, stale or turned the feature off. */
  async #ask(
    body: ContextStartersRequest,
    signal: AbortSignal,
  ): Promise<ApiResult<ContextStartersResponse> | undefined> {
    let res: ApiResult<ContextStartersResponse>;
    try {
      res = await this.#call(body, signal);
    } catch {
      res = { ok: false, error: { status: 0, code: "network", message: "" } };
    }
    if (signal.aborted) return undefined;
    if (!res.ok && res.error.status === 403 && res.error.code === "disabled") {
      // The owner stops asking (the member's settings now say off); this set is not asked again.
      this.#cancel();
      this.#set(IDLE);
      this.#options.onDisabled?.();
      return undefined;
    }
    return res;
  }

  #cancel(): void {
    this.#abort?.abort();
    this.#abort = null;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #set(view: ContextStartersView): void {
    this.#view = view;
    for (const listener of this.#listeners) listener();
  }
}
