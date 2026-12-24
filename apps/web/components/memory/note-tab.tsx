"use client";

/**
 * A memory note in the artifact column (KOBE-1053, spec docs/specs/memory-notes-view.md MN-1):
 * the tab of kind `note` (`lib/memory/note-tabs.ts`), opened from the Files panel's Memory
 * section, a sheet on phones like every tab. Read-only: the note's Markdown rendered by the chat's
 * Markdown component (no raw HTML, unsafe links dropped), named by its file; **Edit in My memory**
 * leads to where notes are changed today (editing here is KOBE-1055, which replaces the body
 * with the file editor). Read through `/v1/memory/:id`, so access and switches are the server's;
 * it reads again each time the tab comes back on screen, so the agent's newer version shows.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createMemoryApi,
  describeMemoryError,
  type MemoryApi,
  type MemoryDocDetail,
} from "../../lib/memory/api";
import { MEMORY_PAGE_HREF } from "../../lib/memory/tabs";
import { visible } from "../../lib/security/visible";
import { fileName } from "../../lib/files/preview";
import { Markdown } from "../chat/markdown";
import { IconAction } from "../shell/icon-action";

type State =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly note: MemoryDocDetail };

/** The words for a note's group, as the Files panel names it. */
export const noteGroupLabel = (scope: MemoryDocDetail["scope"]): string =>
  scope === "project" ? "Project notes" : "My notes";

export function NoteTabContent({
  teamId,
  docId,
  titleId,
  shown,
  onTitle,
  api: given,
}: {
  readonly teamId: string;
  readonly docId: string;
  /** The column's label for this tab (the `aside` is labelled by it). */
  readonly titleId: string;
  /** The tab is the active one: each time it becomes so, the note is read again. */
  readonly shown: boolean;
  readonly onTitle: (title: string) => void;
  readonly api?: MemoryApi | undefined;
}) {
  const api = useMemo(() => given ?? createMemoryApi(teamId), [given, teamId]);
  const [state, setState] = useState<State>({ status: "loading" });
  const [reads, setReads] = useState(0);
  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current) setReads((n) => n + 1);
    wasShown.current = shown;
  }, [shown]);
  useEffect(() => {
    let live = true;
    void api.get(docId).then((res) => {
      if (!live) return;
      setState(
        res.ok
          ? { status: "ready", note: res.data }
          : { status: "error", message: describeMemoryError(res.error) },
      );
    });
    return () => {
      live = false;
    };
  }, [api, docId, reads]);
  const name = state.status === "ready" ? visible(fileName(state.note.path)) : "Note";
  useEffect(() => {
    if (state.status === "ready") onTitle(name);
  }, [state.status, name, onTitle]);

  return (
    <>
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="m-0 truncate text-sm font-medium">
            {name}
          </h2>
          {state.status === "ready" && (
            <p className="text-muted-foreground m-0 truncate text-xs">
              {`${noteGroupLabel(state.note.scope)} · ${visible(state.note.path)} · version ${state.note.currentVersion}`}
            </p>
          )}
        </div>
        <IconAction
          command="my-memory"
          label="Edit in My memory"
          href={`${MEMORY_PAGE_HREF}?tab=notes`}
          shortcut={null}
          size="sm"
        />
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-3" data-kaiju-note={docId}>
        {state.status === "loading" && <p role="status">Loading the note…</p>}
        {state.status === "error" && (
          <p role="alert" className="text-destructive m-0 text-sm">
            {state.message}
          </p>
        )}
        {state.status === "ready" && <Markdown text={state.note.content} />}
      </div>
    </>
  );
}
