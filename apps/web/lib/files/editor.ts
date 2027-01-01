/**
 * The file editor (KOBE-463, spec docs/specs/file-editor.md): which workspace files open in it,
 * whether they open read-only, the language mode of the Raw view, and the version (SHA-256) a
 * save names. Pure; the editor is `components/files/file-editor.tsx` (CodeMirror loads lazily).
 */
import { formatBytes, isReadOnlyPath } from "./format";
import type { Project } from "../projects/api";
import { projectFileAccess, projectReadOnlyReason } from "../projects/workspace";
import { TEXT_PREVIEW_MAX_BYTES, type FilePreview } from "./preview";

const TEXT_KINDS: ReadonlySet<FilePreview["kind"]> = new Set([
  "markdown",
  "csv",
  "tsv",
  "json",
  "code",
  "text",
  "html",
]);

/**
 * Text files get Rendered and Raw modes; images, PDFs and unknown files do not. HTML (KOBE-874,
 * html-iteration HI7) too: Rendered is the locked-down frame, Raw the code editor.
 */
export function isTextPreview(preview: FilePreview): boolean {
  return TEXT_KINDS.has(preview.kind);
}

/**
 * Why a text file opens read-only, or undefined when it can be edited: thread uploads are
 * read-only (FE2); a project file is read-only unless the member checked the project out or saves
 * to it directly, a shared folder's unless they can edit it (KOBE-1204), worded by what they may do
 * (`projects`: the chat's projects, folders and checkouts; FP3, CM8); and a read cut at the preview
 * cap cannot be saved whole.
 */
export function editBlockReason(
  path: string,
  truncated: boolean,
  projects?: {
    readonly bySlug: ReadonlyMap<string, Project>;
    readonly checkedOut: ReadonlySet<string>;
    /** The shared folders by slug (KOBE-1204). */
    readonly folders?: ReadonlyMap<string, Project> | undefined;
  },
): string | undefined {
  const access = projectFileAccess(
    path,
    projects?.bySlug ?? new Map(),
    projects?.checkedOut ?? new Set(),
    projects?.folders,
  );
  if (access.kind !== "none") {
    const reason = projectReadOnlyReason(access);
    if (reason !== undefined) return reason;
  } else if (isReadOnlyPath(path)) {
    return "Thread uploads are read-only.";
  }
  if (truncated) {
    return `This file is over ${formatBytes(TEXT_PREVIEW_MAX_BYTES)}, so it opens read-only.`;
  }
  return undefined;
}

/**
 * The note of a file that can't be changed here. With unsaved changes (the member lost the right to
 * edit, or the file was archived, while they typed) it says what to do with them.
 */
export const readOnlyNote = (reason: string, unsaved: boolean): string =>
  unsaved ? `${reason} Your changes are still here, not saved: use Save As to keep them.` : reason;

export type EditorLanguage =
  | "markdown"
  | "json"
  | "csv"
  | "tsv"
  | "python"
  | "javascript"
  | "jsx"
  | "typescript"
  | "tsx"
  | "yaml"
  | "html";

const CODE_LANGUAGES: Readonly<Record<string, EditorLanguage>> = {
  python: "python",
  javascript: "javascript",
  jsx: "jsx",
  typescript: "typescript",
  tsx: "tsx",
  yaml: "yaml",
  json: "json",
};

/** The Raw view's language mode; null is plain text. */
export function editorLanguage(preview: FilePreview): EditorLanguage | null {
  switch (preview.kind) {
    case "markdown":
    case "json":
    case "csv":
    case "tsv":
      return preview.kind;
    case "html":
      return "html";
    case "code":
      return CODE_LANGUAGES[preview.language] ?? null;
    default:
      return null;
  }
}

/** The version of a file's content: SHA-256 as lowercase hex (the listing's `sha256`). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
