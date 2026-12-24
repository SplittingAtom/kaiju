"use client";

/**
 * Copy to My files (KOBE-1056, spec docs/specs/memory-notes-view.md MN-6 B), from a note's tab and
 * from its ⋯ menu in the Files panel's Memory section: the note's saved Markdown is read again and
 * written as an ordinary file at the top of My files, named after the note
 * (`lib/memory/copy-to-files.ts`). A file of that name is never replaced unasked: the member
 * chooses Keep it or Replace. The outcome says where the copy went, with Open. The note itself is
 * unchanged.
 */
import { useCallback, useRef, useState, type ReactNode } from "react";
import type { ApiError } from "../../lib/api/client";
import type { FileEntry, FilesApi } from "../../lib/files/api";
import { describeMemoryError, type MemoryApi } from "../../lib/memory/api";
import { copyNoteToFiles, replaceNoteCopy, type CopyOutcome } from "../../lib/memory/copy-to-files";
import { visible } from "../../lib/security/visible";
import { ErrorNotice } from "../admin/error-notice";
import { TOOL_BUTTON } from "../files/editor-toolbar";

export const COPY_CHANGED_AGAIN =
  "That file changed again while you decided, so nothing was copied. Replace again to copy over the newest version.";

export type CopyState = { readonly kind: "idle" } | { readonly kind: "working" } | CopyOutcome;

const IDLE: CopyState = { kind: "idle" };

/** One copy at a time: `start` reads the note and copies it; `replace` answers "already exists". */
export function useCopyNote(memory: MemoryApi, files: FilesApi) {
  const [state, setState] = useState<CopyState>(IDLE);
  const text = useRef("");
  const run = useRef(0);
  const settle = (id: number, outcome: CopyOutcome) => {
    if (run.current === id) setState(outcome);
  };
  const start = useCallback(
    async (docId: string) => {
      const id = ++run.current;
      setState({ kind: "working" });
      const read = await memory.get(docId);
      if (!read.ok) {
        const error: ApiError = { ...read.error, message: describeMemoryError(read.error) };
        return settle(id, { kind: "error", error });
      }
      text.current = read.data.content;
      settle(id, await copyNoteToFiles(files, read.data.path, read.data.content));
    },
    [memory, files],
  );
  const replace = useCallback(
    async (path: string) => {
      const id = ++run.current;
      setState({ kind: "working" });
      settle(id, await replaceNoteCopy(files, path, text.current));
    },
    [files],
  );
  const close = useCallback(() => {
    run.current += 1;
    setState(IDLE);
  }, []);
  return { state, start, replace, close };
}

/** The copy's progress and outcome, under the tab's header or the Memory section's heading. */
export function CopyNoteNotice({
  state,
  onReplace,
  onClose,
  onOpenFile,
}: {
  readonly state: CopyState;
  readonly onReplace: (path: string) => void;
  readonly onClose: () => void;
  /** Opens the copy in the artifact column. Absent: no Open button. */
  readonly onOpenFile?: ((entry: FileEntry) => void) | undefined;
}) {
  if (state.kind === "idle") return null;
  const actions = (...buttons: ReactNode[]) => (
    <div className="flex justify-end gap-2">{buttons}</div>
  );
  const closeButton = (label = "Close") => (
    <button key="close" type="button" className={TOOL_BUTTON} onClick={onClose}>
      {label}
    </button>
  );
  return (
    <div
      className="m-0 flex flex-col gap-1.5 rounded-md border p-2 text-xs"
      data-kaiju-copy-note={state.kind}
    >
      {state.kind === "working" && (
        <p role="status" className="m-0">
          Copying to My files…
        </p>
      )}
      {state.kind === "copied" && (
        <>
          <p role="status" className="m-0">
            {`Copied to My files as ${visible(state.path)}. The note is unchanged.`}
          </p>
          {actions(
            onOpenFile && (
              <button
                key="open"
                type="button"
                className={TOOL_BUTTON}
                onClick={() => {
                  onOpenFile(state.entry);
                  onClose();
                }}
              >
                Open
              </button>
            ),
            closeButton(),
          )}
        </>
      )}
      {state.kind === "exists" && (
        <div
          role="alertdialog"
          aria-labelledby="kaiju-copy-note-exists"
          className="flex flex-col gap-1"
        >
          <p id="kaiju-copy-note-exists" className="m-0">
            {`My files already has ${visible(state.path)}. Replace it with this note?`}
          </p>
          {state.changedAgain && (
            <p role="alert" className="m-0">
              {COPY_CHANGED_AGAIN}
            </p>
          )}
          {actions(
            closeButton("Keep it"),
            <button
              key="replace"
              type="button"
              className={`${TOOL_BUTTON} text-destructive border-destructive/40`}
              onClick={() => onReplace(state.path)}
            >
              Replace
            </button>,
          )}
        </div>
      )}
      {state.kind === "error" && (
        <>
          <ErrorNotice error={state.error} />
          {actions(closeButton())}
        </>
      )}
    </div>
  );
}
