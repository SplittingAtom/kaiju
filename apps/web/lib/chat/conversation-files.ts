/**
 * A conversation's artifacts and agent-written files as one list (KOBE-1225), for the stack under
 * the title: newest first, each with the folder it is in, so equal names can be told apart. Pure.
 */
import type { FileEntry } from "../files/api";
import { parentPath } from "../files/format";
import { fileName, fileTabId } from "../files/preview";
import { projectSlugOf } from "../projects/workspace";
import type { ArtifactSummaryView } from "./artifacts";

export interface ConversationFile {
  readonly kind: "artifact" | "file";
  /** Its tab's id in the canvas. */
  readonly tabId: string;
  /** The artifact's id or the file's path: what opens it. */
  readonly target: string;
  readonly name: string;
  /** The second line: a file's folder, or that it is an artifact. */
  readonly where: string;
  /** The tooltip: the whole path or title. */
  readonly title: string;
}

/**
 * The folder a workspace path is in, readably: "My files / reports", or a shared folder's or
 * project's own name for a path in its mount (`projects/<name>/…`).
 */
export function folderLabel(path: string): string {
  const folders = parentPath(path).split("/").filter(Boolean);
  const shared = projectSlugOf(path) !== undefined && folders.length > 1;
  return (shared ? folders.slice(1) : ["My files", ...folders]).join(" / ");
}

const timeOf = (iso: string) => Date.parse(iso) || 0;

export function conversationFiles(
  artifacts: readonly ArtifactSummaryView[],
  files: readonly FileEntry[],
): readonly ConversationFile[] {
  const all = [
    ...artifacts.map((a) => ({
      at: timeOf(a.updatedAt),
      item: {
        kind: "artifact" as const,
        tabId: a.id,
        target: a.id,
        name: a.title,
        where: "Artifact",
        title: a.title,
      },
    })),
    ...files.map((f) => ({
      at: timeOf(f.mtime),
      item: {
        kind: "file" as const,
        tabId: fileTabId(f.path),
        target: f.path,
        name: fileName(f.path),
        where: folderLabel(f.path),
        title: f.path,
      },
    })),
  ];
  // The lists are oldest first: reversed, a stable sort puts the later of equal times first.
  return all
    .reverse()
    .sort((a, b) => b.at - a.at)
    .map((x) => x.item);
}

/** What the stack says: "12 files", "4 artifacts", or "12 files and artifacts" for both. */
export function stackLabel(items: readonly ConversationFile[]): string {
  const artifacts = items.filter((i) => i.kind === "artifact").length;
  const noun =
    artifacts === 0 ? "files" : artifacts === items.length ? "artifacts" : "files and artifacts";
  return `${items.length} ${noun}`;
}
