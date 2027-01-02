/**
 * The shared folders of one conversation as the composer and the rail show them (KOBE-1209, AT1,
 * AT2, AT9), pure: a conversation's own list from the server, or what a new one will start with.
 */
import { MEMBER_FOLDERS_MAX, type AttachedFolderSource } from "@kaiju/protocol";
import type { Project } from "../projects/api";
import type { AttachedFolder } from "./attached-api";
import type { NewDraft } from "../chat/new-drafts";

export type ConversationFolder = Pick<
  AttachedFolder,
  "id" | "slug" | "name" | "archivedAt" | "sources" | "available" | "unavailableReason"
>;

const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
  a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);

/** The folders every new conversation gets, by name. */
export const markedFolders = (folders: Iterable<Project>): readonly Project[] =>
  [...folders].filter((f) => f.attachToNew === true && f.archivedAt === null).sort(byName);

/** What a conversation not created yet will have: marked, attached here, and its project's. */
export function draftConversationFolders(
  folders: Iterable<Project>,
  draft: Pick<NewDraft, "added" | "removed">,
  ofProject: readonly AttachedFolder[],
): readonly ConversationFolder[] {
  const all = [...folders];
  const sources = new Map<string, AttachedFolderSource[]>();
  for (const f of markedFolders(all)) {
    if (!draft.removed.includes(f.id)) sources.set(f.id, ["marked"]);
  }
  for (const id of draft.added) {
    if (!sources.has(id)) sources.set(id, ["conversation"]);
  }
  for (const { id } of ofProject) sources.set(id, [...(sources.get(id) ?? []), "project"]);
  const known = new Map<string, Pick<Project, "id" | "slug" | "name" | "archivedAt">>([
    ...ofProject.map((f) => [f.id, f] as const),
    ...all.map((f) => [f.id, f] as const),
  ]);
  return [...sources]
    .flatMap(([id, from]) => {
      const f = known.get(id);
      return f === undefined
        ? []
        : [{ id, slug: f.slug, name: f.name, archivedAt: f.archivedAt, sources: from }];
    })
    .sort(byName);
}

/** Only its project has it: it comes off on the project's page, not here. */
export const isProjectOnly = (folder: Pick<ConversationFolder, "sources">): boolean =>
  folder.sources.every((s) => s === "project");

/** How many count against the conversation's own limit (marked and project ones come on top). */
export const ownCount = (folders: readonly ConversationFolder[]): number =>
  folders.filter((f) => f.sources.includes("conversation")).length;

/** Why the agent can't read an attached folder, and what to do, or undefined. */
export function unavailableText(folder: ConversationFolder): string | undefined {
  if (folder.available !== false) return undefined;
  return folder.unavailableReason === "marked_size"
    ? "The agent can't read it here: the folders every new conversation gets are too large together. Untick it, then tick it again to use it in this conversation."
    : `The agent can't read it here: you have more than ${MEMBER_FOLDERS_MAX} shared folders open. Take some off your other conversations.`;
}

/** Where a folder comes from, in words, or undefined when the member attached it here. */
export function sourceText(folder: ConversationFolder): string | undefined {
  if (folder.sources.includes("project")) return "From the project";
  return folder.sources.includes("marked") ? "Attached to every new conversation" : undefined;
}
