/** Shared folders attached to projects and conversations, and the mark (KOBE-1208/1209). */
import { ATTACHED_FOLDERS_MAX } from "@kaiju/protocol";
import type { FakeCore } from "./core";
import { error, json, type Json } from "./state";

type Own = "conversation" | "marked";

export class FakeAttachedFolders {
  readonly byProject = new Map<string, Set<string>>();
  readonly byThread = new Map<string, Map<string, Own>>();
  /** Folders the owner's sandbox leaves out, and why. */
  readonly unavailable = new Map<string, "folder_limit" | "marked_size">();
  /** Answers the next attach or detach (a thread's creation too) with this refusal. */
  refuseNext: { readonly status: number; readonly body: Json } | undefined;
  readonly #k: FakeCore;

  constructor(k: FakeCore) {
    this.#k = k;
  }

  attachToProject(projectId: string, folderId: string): void {
    const held = this.byProject.get(projectId) ?? new Set();
    this.byProject.set(projectId, held.add(folderId));
  }

  /** What a new conversation starts with: the marked folders (of them `only`), then `ids`. */
  start(threadId: string, ids: readonly string[], only?: readonly string[]): void {
    const held = new Map<string, Own>();
    for (const f of this.#k.projects) {
      const id = String(f["id"]);
      if (f["attach_to_new"] !== true || f["archived_at"]) continue;
      if (only === undefined || only.includes(id)) held.set(id, "marked");
    }
    for (const id of ids) if (!held.has(id)) held.set(id, "conversation");
    this.byThread.set(threadId, held);
  }

  /** The folders its owner attached: a fork starts with them. */
  ownOf(threadId: string): readonly string[] {
    return [...(this.byThread.get(threadId) ?? [])]
      .filter(([, own]) => own === "conversation")
      .map(([id]) => id);
  }

  refusal(): Response | undefined {
    const next = this.refuseNext;
    this.refuseNext = undefined;
    return next && json(next.status, next.body);
  }

  list(kind: "project" | "thread", id: string): Response {
    const sources = new Map<string, string[]>();
    let projectId: string | null | undefined = id;
    if (kind === "thread") {
      for (const [folder, own] of this.byThread.get(id) ?? []) sources.set(folder, [own]);
      projectId = this.#k.threads.get(id)?.project_id;
    }
    for (const folder of this.byProject.get(projectId ?? "") ?? []) {
      sources.set(folder, [...(sources.get(folder) ?? []), "project"]);
    }
    const folders = [...sources].flatMap(([folderId, from]) => {
      const f = this.#k.projects.find((p) => p["id"] === folderId);
      if (!f) return [];
      const why = this.unavailable.get(folderId);
      return [
        {
          id: folderId,
          slug: f["slug"],
          name: f["name"],
          description: f["description"],
          archived_at: f["archived_at"],
          sources: from,
          ...(kind === "thread"
            ? { available: why === undefined, ...(why ? { unavailable_reason: why } : {}) }
            : {}),
        },
      ];
    });
    folders.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return json(200, { folders, limit: ATTACHED_FOLDERS_MAX });
  }

  route(
    kind: "project" | "thread",
    method: string,
    id: string,
    folderId: string | undefined,
  ): Response {
    if (method === "GET" && folderId === undefined) return this.list(kind, id);
    if (folderId === undefined) return error(404, "not_found");
    const refused = this.refusal();
    if (refused) return refused;
    if (!this.#k.projects.some((p) => p["id"] === folderId)) return error(404, "not_found");
    if (kind === "project") {
      if (method === "PUT") this.attachToProject(id, folderId);
      else this.byProject.get(id)?.delete(folderId);
    } else {
      const held = this.byThread.get(id) ?? new Map<string, Own>();
      this.byThread.set(id, held);
      if (method === "DELETE") {
        held.delete(folderId);
        this.unavailable.delete(folderId);
      } else if (!held.has(folderId)) held.set(folderId, "conversation");
    }
    return this.list(kind, id);
  }
}
