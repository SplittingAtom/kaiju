"use client";

/**
 * The Workspace Rail's **Agent Notes** section (KOBE-1053, spec docs/specs/memory-notes-view.md MN-1,
 * MN-2), below My files: **My notes** (the member's own notes in this Workspace) and, in a
 * project conversation, **Project notes (<project>)** of that project only, each with folders from
 * the note paths. Read-only here: a note opens as a `note` tab in the canvas (a sheet on
 * phones); editing stays in My memory › Notes until KOBE-1055.
 *
 * Everything comes from `/v1/memory` (never the volume), so access and switches are exactly the
 * server's, as on My memory: a scope answered `memory_disabled` is not shown, and with both off
 * nor is the section. Paths are agent-written text, shown with hidden characters escaped.
 * KOBE-1056 (MN-6): each note's ⋯ menu has **Copy to My files** (`copy-note.tsx`); the outcome
 * shows under the section's heading.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { BrainIcon, ChevronRightIcon, FileTextIcon, FolderIcon } from "lucide-react";
import { createFilesApi, type FileEntry, type FilesApi } from "../../lib/files/api";
import {
  createMemoryApi,
  type MemoryApi,
  type MemoryDocSummary,
  type MemoryTarget,
} from "../../lib/memory/api";
import { noteTree, type NoteNode } from "../../lib/memory/note-tree";
import { visible } from "../../lib/security/visible";
import { cn } from "../../lib/utils";
import { ActionMenu, ROW_REVEAL } from "../ui/action-menu";
import { CopyNoteNotice, useCopyNote } from "./copy-note";

type ScopeState =
  | { readonly status: "loading" }
  | { readonly status: "disabled" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly docs: readonly MemoryDocSummary[] };

const LOADING: ScopeState = { status: "loading" };
const ROW =
  "hover:bg-muted flex h-6.5 w-full min-w-0 items-center gap-1 rounded-sm px-0.5 text-start text-xs aria-[current=true]:bg-accent";

/** One scope's notes, read again on `refreshKey` and Try again; earlier notes stay meanwhile. */
function useNotes(api: MemoryApi, target: MemoryTarget | null, refreshKey: number) {
  const scope = target?.scope;
  const projectId = target?.projectId;
  // Whose notes `state` holds: another project's are never shown under this one's name.
  const key = `${scope ?? ""}:${projectId ?? ""}`;
  const [held, setHeld] = useState<{ readonly key: string; readonly state: ScopeState }>({
    key,
    state: LOADING,
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (scope === undefined) return;
    let live = true;
    const set = (state: ScopeState) => setHeld({ key, state });
    void api.list({ scope, projectId }).then((res) => {
      if (!live) return;
      if (res.ok) set({ status: "ready", docs: res.data.docs });
      else if (res.error.code === "memory_disabled") set({ status: "disabled" });
      else set({ status: "error" });
    });
    return () => {
      live = false;
    };
  }, [api, scope, projectId, key, refreshKey, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const state: ScopeState =
    scope === undefined ? { status: "disabled" } : held.key === key ? held.state : LOADING;
  return { state, retry };
}

export function NotesSection({
  teamId,
  activeProjectId,
  projectName,
  refreshKey = 0,
  openId = null,
  onOpenNote,
  onOpenFile,
  onCopied,
  api: given,
  filesApi: givenFiles,
  headed = true,
  onAvailable,
}: {
  /** False in the Workspace Rail's Agent Notes section, whose header names it (KOBE-1129). */
  readonly headed?: boolean | undefined;
  /**
   * Whether there is an Agent Notes section to show (KOBE-1129, WR-1): false once both scopes answered
   * and neither is on (memory switched off), true once one is; undefined while loading.
   */
  readonly onAvailable?: ((available: boolean | undefined) => void) | undefined;
  readonly teamId: string;
  /** The project of the conversation on screen (or the draft's); null: My notes only. */
  readonly activeProjectId: string | null;
  readonly projectName?: string | undefined;
  /** A new value reads the notes again (the Files panel's Refresh). */
  readonly refreshKey?: number | undefined;
  /** The doc of the active note tab, marked in the list. */
  readonly openId?: string | null | undefined;
  readonly onOpenNote: (docId: string) => void;
  /** Opens a file of My files (a copy's Open). Absent: no Open. */
  readonly onOpenFile?: ((entry: FileEntry) => void) | undefined;
  /** A note was copied into My files (the tree lists again). */
  readonly onCopied?: (() => void) | undefined;
  readonly api?: MemoryApi | undefined;
  readonly filesApi?: FilesApi | undefined;
}) {
  const api = useMemo(() => given ?? createMemoryApi(teamId), [given, teamId]);
  const files = useMemo(() => givenFiles ?? createFilesApi(teamId), [givenFiles, teamId]);
  const copy = useCopyNote(api, files);
  const copied = copy.state.kind === "copied";
  useEffect(() => {
    if (copied) onCopied?.();
  }, [copied, onCopied]);
  const onCopy = useCallback((docId: string) => void copy.start(docId), [copy.start]);
  const userTarget = useMemo<MemoryTarget>(() => ({ scope: "user" }), []);
  const projectTarget = useMemo<MemoryTarget | null>(
    () => (activeProjectId === null ? null : { scope: "project", projectId: activeProjectId }),
    [activeProjectId],
  );
  const mine = useNotes(api, userTarget, refreshKey);
  const project = useNotes(api, projectTarget, refreshKey);
  const shown = [mine.state, project.state].some(
    (s) => s.status === "ready" || s.status === "error",
  );
  const loading = [mine.state, project.state].some((s) => s.status === "loading");
  const available = shown ? true : loading ? undefined : false;
  useEffect(() => {
    onAvailable?.(available);
  }, [onAvailable, available]);
  const content = (
    <>
      <CopyNoteNotice
        state={copy.state}
        onReplace={(path) => void copy.replace(path)}
        onClose={copy.close}
        onOpenFile={onOpenFile}
      />
      <NoteGroup
        id="mine"
        label="My notes"
        state={mine.state}
        failure="Your notes could not be read."
        retry={mine.retry}
        openId={openId}
        onOpenNote={onOpenNote}
        onCopy={onCopy}
      />
      <NoteGroup
        id="project"
        label={projectName ? `Project notes (${visible(projectName)})` : "Project notes"}
        state={project.state}
        failure="This project's notes could not be read."
        retry={project.retry}
        openId={openId}
        onOpenNote={onOpenNote}
        onCopy={onCopy}
      />
    </>
  );
  if (!shown) return null;
  if (!headed) {
    return <div className="flex flex-col gap-0.5 px-2 py-1">{content}</div>;
  }
  return (
    <section aria-labelledby="kaiju-files-memory" className="mt-1 flex flex-col gap-0.5">
      <div className="flex h-6.5 items-center gap-1 ps-0.5 text-xs font-medium">
        <BrainIcon aria-hidden className="text-icon-muted size-4 shrink-0" />
        <h4 id="kaiju-files-memory" className="m-0 min-w-0 truncate text-xs font-medium">
          Agent Notes
        </h4>
      </div>
      {content}
    </section>
  );
}

function NoteGroup({
  id,
  label,
  state,
  failure,
  retry,
  openId,
  onOpenNote,
  onCopy,
}: {
  readonly id: string;
  readonly label: string;
  readonly state: ScopeState;
  readonly failure: string;
  readonly retry: () => void;
  readonly openId: string | null;
  readonly onOpenNote: (docId: string) => void;
  readonly onCopy: (docId: string) => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const nodes = useMemo(() => (state.status === "ready" ? noteTree(state.docs) : []), [state]);
  if (state.status === "disabled" || state.status === "loading") return null;
  const headingId = `kaiju-files-memory-${id}`;
  const toggle = (path: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  return (
    <div role="group" aria-labelledby={headingId} className="flex flex-col">
      <p id={headingId} className="text-muted-foreground m-0 ps-1.5 text-xs">
        {label}
      </p>
      {state.status === "error" ? (
        <p role="alert" className="m-0 ps-1.5 text-xs">
          {failure}{" "}
          <button type="button" className="underline" onClick={retry}>
            Try again
          </button>
        </p>
      ) : nodes.length === 0 ? (
        <p className="text-muted-foreground m-0 ps-1.5 text-xs">No notes yet.</p>
      ) : (
        <NoteList
          nodes={nodes}
          depth={0}
          open={open}
          toggle={toggle}
          openId={openId}
          onOpenNote={onOpenNote}
          onCopy={onCopy}
        />
      )}
    </div>
  );
}

function NoteList({
  nodes,
  depth,
  open,
  toggle,
  openId,
  onOpenNote,
  onCopy,
}: {
  readonly nodes: readonly NoteNode<MemoryDocSummary>[];
  readonly depth: number;
  readonly open: ReadonlySet<string>;
  readonly toggle: (path: string) => void;
  readonly openId: string | null;
  readonly onOpenNote: (docId: string) => void;
  readonly onCopy: (docId: string) => void;
}) {
  const indent = { paddingInlineStart: `${0.25 + depth * 0.75}rem` };
  return (
    <ul className="m-0 list-none p-0">
      {nodes.map((node) =>
        node.kind === "folder" ? (
          <li key={`d:${node.path}`}>
            <button
              type="button"
              className={ROW}
              style={indent}
              aria-expanded={open.has(node.path)}
              title={visible(node.path)}
              onClick={() => toggle(node.path)}
            >
              <ChevronRightIcon
                aria-hidden
                className={cn(
                  "size-3 shrink-0 transition-transform",
                  open.has(node.path) && "rotate-90",
                )}
              />
              <FolderIcon aria-hidden className="text-icon-muted size-4 shrink-0" />
              <span className="min-w-0 truncate">{visible(node.name)}</span>
            </button>
            {open.has(node.path) && (
              <NoteList
                nodes={node.children}
                depth={depth + 1}
                open={open}
                toggle={toggle}
                openId={openId}
                onOpenNote={onOpenNote}
                onCopy={onCopy}
              />
            )}
          </li>
        ) : (
          <li key={`n:${node.doc.id}`} className="group/row flex min-w-0 items-center">
            <button
              type="button"
              className={cn(ROW, "flex-1")}
              style={indent}
              aria-label={`Open note ${visible(node.name)}`}
              aria-current={node.doc.id === openId ? "true" : undefined}
              title={visible(node.path)}
              onClick={() => onOpenNote(node.doc.id)}
            >
              <span aria-hidden className="size-3 shrink-0" />
              <FileTextIcon aria-hidden className="text-icon-muted size-4 shrink-0" />
              <span className="min-w-0 truncate">{visible(node.name)}</span>
            </button>
            <ActionMenu
              trigger="file-row-actions"
              label={`Actions for note ${visible(node.name)}`}
              scope="file-menu"
              size="sm"
              className={ROW_REVEAL}
              bindings={{
                "open-file": { label: "Open", onSelect: () => onOpenNote(node.doc.id) },
                "copy-note-to-files": { onSelect: () => onCopy(node.doc.id) },
              }}
            />
          </li>
        ),
      )}
    </ul>
  );
}
