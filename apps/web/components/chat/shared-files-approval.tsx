"use client";

import { Suspense, useEffect, useId, useState } from "react";
import {
  deleteSharedFilesApprovalSchema,
  isSharedFileTool,
  saveSharedFilesApprovalSchema,
  type SharedFileComparison,
  type SharedFileSide,
  type SharedFilesPlace,
} from "@kaiju/protocol";
import type { ChatApi } from "../../lib/chat/api";
import { editorLanguage } from "../../lib/files/editor";
import { formatBytes } from "../../lib/files/format";
import { previewOf } from "../../lib/files/preview";
import { visible } from "../../lib/security/visible";
import { CodeEditor, EditorFallback } from "../files/text-modes";
import { Button } from "../ui/button";
import styles from "./chat.module.css";

/**
 * The approval card of the agent's `save_shared_files` and `delete_shared_files` (KOBE-1211, Shared
 * Folders AP1): where, the message, every file with what happens to it, and one file's comparison
 * at a time. Everything comes from the input the approval is signed over; a comparison's contents
 * come from the server, which shows only those with the hashes in it. Names and contents are other
 * people's or the agent's text: hidden characters show as escapes.
 */
interface FileRow {
  readonly path: string;
  readonly change: string;
}
interface Change {
  readonly action: string;
  readonly place: SharedFilesPlace;
  readonly message: string;
  readonly files: readonly FileRow[];
}

export const PLACE_KIND = { folder: "shared folder", project: "project" } as const;
/** In a name even a line break is shown as an escape. */
export const NEVER = /(?!)/;
const count = (n: number) => (n === 1 ? "1 file" : `${n} files`);

/** What the card says, or undefined when the input is not one of these tools'. */
export function sharedFilesChange(tool: string, input: unknown): Change | undefined {
  if (!isSharedFileTool(tool)) return undefined;
  if (tool === "save_shared_files") {
    const { data } = saveSharedFilesApprovalSchema.safeParse(input);
    if (!data) return undefined;
    return {
      ...data,
      action: `Save ${count(data.files.length)} to`,
      files: data.files.map((f) => ({
        path: f.path,
        change: [
          f.base_sha256 === null ? "New file" : "Replace",
          formatBytes(f.size_bytes),
          ...(f.executable ? ["executable"] : []),
          `from ${visible(f.from, NEVER)}`,
        ].join(", "),
      })),
    };
  }
  const { data } = deleteSharedFilesApprovalSchema.safeParse(input);
  if (!data) return undefined;
  const moves = data.files.filter((f) => f.move_to !== null).length;
  const deletes = data.files.length - moves;
  const parts = [
    ...(deletes > 0 ? [`Delete ${count(deletes)}`] : []),
    ...(moves > 0 ? [`${deletes > 0 ? "move" : "Move"} ${count(moves)}`] : []),
  ];
  return {
    ...data,
    action: `${parts.join(" and ")} in`,
    files: data.files.map((f) => ({
      path: f.path,
      change: f.move_to === null ? "Delete" : `Move to ${visible(f.move_to, NEVER)}`,
    })),
  };
}

export function SharedFilesChange({
  change,
  approvalId,
  api,
}: {
  readonly change: Change;
  readonly approvalId: string;
  /** Absent for a reader of a shared conversation: only the run's user may see the contents. */
  readonly api: Partial<Pick<ChatApi, "compareApprovalFile">> | undefined;
}) {
  const only = change.files.length === 1;
  const [open, setOpen] = useState<number | null>(only ? 0 : null);
  const compare = api?.compareApprovalFile;
  const file = open === null ? undefined : change.files[open];
  return (
    <div data-kaiju-shared-files="">
      <p className={styles.who}>
        {change.action} the {PLACE_KIND[change.place.kind]}{" "}
        <strong>{visible(change.place.name, NEVER)}</strong>. Everyone who uses it gets the change.
      </p>
      <p className={styles.who}>Message: {visible(change.message, NEVER)}</p>
      <div className="max-h-64 overflow-auto">
        <table aria-label="Files in this change" className={styles.toolPre}>
          <tbody>
            {change.files.map((f, i) => (
              <tr key={f.path}>
                <th scope="row">{visible(f.path, NEVER)}</th>
                <td>{f.change}</td>
                {compare !== undefined && !only && (
                  <td>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-pressed={open === i}
                      onClick={() => setOpen(open === i ? null : i)}
                    >
                      Compare<span className="sr-only"> {visible(f.path, NEVER)}</span>
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {compare !== undefined && file !== undefined && open !== null && (
        <Comparison
          key={open}
          path={file.path}
          load={() => compare(approvalId, open)}
          id={`${approvalId}:${open}`}
        />
      )}
    </div>
  );
}

const NOTES: Readonly<Record<Exclude<SharedFileSide["status"], "text">, string>> = {
  none: "",
  binary: "is not a text file, so it can't be shown here.",
  too_large: "is too large to show here.",
  changed:
    "changed in My files after the agent asked. Approving saves nothing: the agent has to ask again.",
  unavailable: "can't be shown.",
};

function noteOf(side: SharedFileSide, which: "before" | "after"): string | undefined {
  if (side.status === "text") return undefined;
  if (side.status === "none") {
    return which === "before" ? "This file is new." : "The file is deleted.";
  }
  return `The ${which === "before" ? "version in the folder" : "new version"} ${NOTES[side.status]}`;
}

/** Tabs and line breaks are kept; every other hidden character shows as an escape. */
const textOf = (side: SharedFileSide) =>
  side.status === "text" ? visible(side.text, /[\n\t]/) : "";

function Comparison({
  path,
  load,
  id,
}: {
  readonly path: string;
  readonly load: () => ReturnType<ChatApi["compareApprovalFile"]>;
  /** Of what `load` reads: read again only when this changes. */
  readonly id: string;
}) {
  const label = useId();
  const [state, setState] = useState<SharedFileComparison | "loading" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState("loading");
    load()
      .then((res) => {
        if (live) setState(res.ok ? res.data : "failed");
      })
      .catch(() => {
        if (live) setState("failed");
      });
    return () => {
      live = false;
    };
    // `load` is made anew on every render; `id` says what it reads.
  }, [id, attempt]);
  const name = visible(path, NEVER);
  return (
    <section aria-labelledby={label} className="mt-2 flex min-w-0 flex-col gap-1">
      <p id={label} className="m-0 text-sm font-medium">
        Changes to {name}
      </p>
      {state === "loading" && <p role="status">Loading the comparison…</p>}
      {state === "failed" && (
        <p role="alert" className={styles.errorText}>
          The comparison could not be loaded.{" "}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </Button>
        </p>
      )}
      {typeof state === "object" && <Sides comparison={state} name={name} />}
    </section>
  );
}

function Sides({
  comparison: { path, before, after },
  name,
}: {
  readonly comparison: SharedFileComparison;
  readonly name: string;
}) {
  const notes = [noteOf(before, "before"), noteOf(after, "after")].filter((n) => n !== undefined);
  const moved = before.status === "text" && after.status === "text" && before.text === after.text;
  return (
    <>
      {(moved ? [...notes, "The content stays the same."] : notes).map((note) => (
        <p key={note} role="note" className={styles.hint}>
          {note}
        </p>
      ))}
      {(before.status === "text" || after.status === "text") && (
        <div className="h-72 min-w-0 overflow-auto rounded-md border">
          <Suspense fallback={<EditorFallback />}>
            <CodeEditor
              value={textOf(after)}
              original={textOf(before)}
              readOnly
              language={editorLanguage(previewOf(path))}
              label={`Changes to ${name}`}
            />
          </Suspense>
        </div>
      )}
    </>
  );
}
