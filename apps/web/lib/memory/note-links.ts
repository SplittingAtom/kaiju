/**
 * Open links from chat to memory notes (KOBE-1054, spec docs/specs/memory-notes-view.md MN-4):
 * which notes a `remember` call, a `recall` answer or a project `remember` approval names, and
 * whether the member can open each one now. Pure; the chat's buttons (`components/chat/
 * note-link.tsx`) open the note tab through `requestOpenNote` (KOBE-1053).
 *
 * Everything here comes from the agent (tool input, tool output), so it is only a hint: a scope
 * must be `user` or `project` and a path must pass the protocol's memory path rule, and a link is
 * only offered for a note the member's own `/v1/memory` listing has. The tab reads the note again
 * under the member's access, so a link can never show more than My memory would.
 */
import {
  CONTEXT_MEMORY_SECTION_LABELS,
  MEMORY_INDEX_FILE,
  memoryPathSchema,
} from "@kaiju/protocol";
import type { ApiResult } from "../api/client";
import type { MemoryApi, MemoryDocSummary, MemoryScope, MemoryTarget } from "./api";

export interface NoteRef {
  readonly scope: MemoryScope;
  readonly path: string;
}

const isScope = (v: unknown): v is MemoryScope => v === "user" || v === "project";
const isPath = (v: unknown): v is string =>
  typeof v === "string" && memoryPathSchema.safeParse(v).success;

/** The note a `remember` input (or a project `remember` approval's input) writes, if valid. */
export function rememberNoteRef(input: unknown): NoteRef | null {
  if (input === null || typeof input !== "object") return null;
  const { scope, path } = input as { scope?: unknown; path?: unknown };
  return isScope(scope) && isPath(path) ? { scope, path } : null;
}

/** Most notes one `recall` answer lists (`MEMORY_RECALL_MAX_FILES`). */
const MAX_REFS = 20;
const NONCE = /\(([0-9a-f]{16})\) is saved memory/;
const HEADER = /^scope: (user|project), file: ([^,\s]+)(?:,|$)/;
const LISTED = /^- (user|project)\/(\S+)$/;

/**
 * The notes a `recall` answer shows (sandbox-agent `recallText`): the label line of each fenced
 * file block (`scope: <s>, file: <path>`) and the lines of a fenced listing (`- <s>/<path>`).
 * Only blocks fenced with the answer's own nonce count, and only their first line, so note text
 * inside a block can't add links. Saved memories (semantic items) have no note to open.
 */
export function recallNoteRefs(result: unknown): readonly NoteRef[] {
  if (typeof result !== "string") return [];
  const nonce = NONCE.exec(result)?.[1];
  if (nonce === undefined) return [];
  const begin = `<<<BEGIN UNTRUSTED MEMORY ${nonce}>>>`;
  const end = `<<<END UNTRUSTED MEMORY ${nonce}>>>`;
  const refs: NoteRef[] = [];
  const seen = new Set<string>();
  const add = (scope: string, path: string) => {
    const key = `${scope}/${path}`;
    if (!isScope(scope) || !isPath(path) || seen.has(key) || refs.length >= MAX_REFS) return;
    seen.add(key);
    refs.push({ scope, path });
  };
  const lines = result.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== begin) continue;
    const first = lines[i + 1] ?? "";
    const header = HEADER.exec(first);
    if (header) add(header[1] ?? "", header[2] ?? "");
    else if (LISTED.test(first)) {
      for (let j = i + 1; j < lines.length && lines[j] !== end; j++) {
        const listed = LISTED.exec(lines[j] ?? "");
        if (listed) add(listed[1] ?? "", listed[2] ?? "");
      }
    }
  }
  return refs;
}

/**
 * The MEMORY.md indexes a context section holds (KOBE-1057, MN-5): only the Saved memory section
 * (the notes lane) and only its fenced index blocks, in the order shown. The web finds each one's
 * doc through the member's own listing, so the server's context answer needs no ids.
 */
export function contextIndexRefs(section: {
  readonly kind: string;
  readonly label: string;
  readonly text: string;
}): readonly NoteRef[] {
  if (section.kind !== "memory" || section.label !== CONTEXT_MEMORY_SECTION_LABELS.notes) return [];
  return recallNoteRefs(section.text).filter((ref) => ref.path === MEMORY_INDEX_FILE);
}

/** Why a note can't be opened from here. */
export type NoteUnavailable =
  /** Memory (or project memory) is off for this Workspace or Site. */
  | "disabled"
  /** Deleted, not yet saved, or not the member's (a shared thread's owner's note). */
  | "missing"
  /** A project note in a conversation that is not (or no longer) in a project. */
  | "no_project"
  /** The listing could not be read. */
  | "error";

export type NoteLink =
  | { readonly status: "checking" }
  | { readonly status: "ready"; readonly docId: string }
  | { readonly status: "unavailable"; readonly reason: NoteUnavailable };

/** What the link names: a known doc (Note saved) or a path in a scope (recall, approvals). */
export type NoteQuery =
  | { readonly scope: MemoryScope; readonly docId: string }
  | { readonly scope: MemoryScope; readonly path: string };

type Listing = ApiResult<{ readonly docs: readonly MemoryDocSummary[] }>;

/** Whether `query` is among the docs the member's listing of its scope returned. */
export function noteLinkOf(listing: Listing, query: NoteQuery): NoteLink {
  if (!listing.ok) {
    return {
      status: "unavailable",
      reason: listing.error.code === "memory_disabled" ? "disabled" : "error",
    };
  }
  const doc = listing.data.docs.find((d) =>
    "docId" in query ? d.id.toLowerCase() === query.docId.toLowerCase() : d.path === query.path,
  );
  return doc === undefined
    ? { status: "unavailable", reason: "missing" }
    : { status: "ready", docId: doc.id.toLowerCase() };
}

/** The listing a query needs: personal notes, or the conversation's project's (null: none). */
export function noteTarget(scope: MemoryScope, projectId: string | null): MemoryTarget | null {
  if (scope === "user") return { scope };
  return projectId === null ? null : { scope, projectId };
}

/** Short reason shown beside a disabled link. */
export function unavailableText(reason: NoteUnavailable, scope: MemoryScope): string {
  switch (reason) {
    case "disabled":
      return scope === "project"
        ? "Project notes are turned off here."
        : "Notes are turned off here.";
    case "missing":
      return scope === "project"
        ? "Not in this project's notes: deleted, or not saved yet."
        : "Not in your notes: deleted, or not saved yet.";
    case "no_project":
      return "This conversation is not in that note's project.";
    case "error":
      return "Could not check this note.";
  }
}

const keyOf = (target: MemoryTarget) => `${target.scope}:${target.projectId ?? ""}`;

/**
 * The member's note listings per scope and project, shared by every link on the page: one
 * request per listing however many chips a thread shows, kept for `ttlMs`. `forget()` drops them
 * (a write or an Undo changed the notes).
 */
export class NoteDirectory {
  readonly #api: Pick<MemoryApi, "list">;
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #held = new Map<string, { readonly at: number; readonly listing: Promise<Listing> }>();

  constructor(api: Pick<MemoryApi, "list">, ttlMs = 5_000, now: () => number = Date.now) {
    this.#api = api;
    this.#ttlMs = ttlMs;
    this.#now = now;
  }

  list(target: MemoryTarget): Promise<Listing> {
    const key = keyOf(target);
    const held = this.#held.get(key);
    if (held !== undefined && this.#now() - held.at < this.#ttlMs) return held.listing;
    const listing = this.#api.list(target);
    this.#held.set(key, { at: this.#now(), listing });
    // A failed read is not kept: the next link asks again.
    void listing.then((res) => {
      if (!res.ok && this.#held.get(key)?.listing === listing) this.#held.delete(key);
    });
    return listing;
  }

  /**
   * The listing again when the one held is still `seen` (a link missed its note, which may have
   * been written since): links that missed in the same listing share the one new read.
   */
  again(target: MemoryTarget, seen: Promise<Listing>): Promise<Listing> {
    const held = this.#held.get(keyOf(target));
    if (held?.listing === seen) this.#held.delete(keyOf(target));
    return this.list(target);
  }

  forget(): void {
    this.#held.clear();
  }
}
