"use client";

import { useEffect, useRef, useState } from "react";
import { WORKSPACE_FOLDER_PLACEHOLDER } from "@kaiju/protocol";
import type { ApiError } from "../../lib/api/client";
import type { FileEntry } from "../../lib/files/api";
import { baseName } from "../../lib/files/tree";
import type { PendingUpload, SeenFile } from "../../lib/projects/direct-files";
import type { DirectAccess, DirectTarget } from "../../lib/projects/direct-files-api";
import { ErrorNotice } from "../admin/error-notice";
import { BUTTON, ConfirmDelete, Inline } from "./file-dialogs";

/**
 * The tree's questions where changes are saved directly (KOBE-1203, SV2), for a project and for a
 * shared folder.
 */

/**
 * Delete, of exactly what the member sees: a file at its listed version, or the folder's files as
 * they are when the question opens. What someone adds or changes meanwhile is never deleted.
 */
export function DirectDelete({
  entry,
  target,
  files,
  busy,
  onConfirm,
  onCancel,
}: {
  readonly entry: FileEntry;
  readonly target: DirectTarget;
  readonly files: DirectAccess["files"];
  readonly busy: boolean;
  onConfirm(seen: readonly SeenFile[]): void;
  onCancel(): void;
}) {
  const { id, path } = target;
  const listed = entry.type === "file" ? entry.sha256 : undefined;
  const [seen, setSeen] = useState<readonly SeenFile[] | null>(
    listed === undefined ? null : [{ path, sha256: listed }],
  );
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    if (listed !== undefined) return;
    let current = true;
    void files.filesAt(id, path).then((res) => {
      if (!current) return;
      if (res.ok) setSeen(res.data);
      else setError(res.error);
    });
    return () => {
      current = false;
    };
  }, [files, id, path, listed]);
  const count = (seen ?? []).filter(
    (f) => baseName(f.path) !== WORKSPACE_FOLDER_PLACEHOLDER,
  ).length;
  const what =
    entry.type === "file"
      ? entry.name
      : `the folder ${entry.name}${seen === null ? "" : count === 1 ? " and its 1 file" : ` and its ${count} files`}`;
  return (
    <>
      <ConfirmDelete
        text={`Delete ${what} from ${target.name} for everyone? Earlier versions stay in its History.`}
        busy={busy || seen === null}
        onConfirm={() => seen !== null && onConfirm(seen)}
        onCancel={onCancel}
      />
      {error && <ErrorNotice error={error} />}
    </>
  );
}

/** Uploaded files whose names are taken: nothing is saved until the member chooses. */
export function UploadTaken({
  pending,
  busy,
  onChoose,
  onCancel,
}: {
  readonly pending: PendingUpload;
  readonly busy: boolean;
  onChoose(how: "replace" | "copy"): void;
  onCancel(): void;
}) {
  const { conflicts } = pending.conflict;
  /** After a Replace: these changed again before it was saved. */
  const again = (pending.accepted?.size ?? 0) > 0;
  const cancel = useRef<HTMLButtonElement>(null);
  // Opened, and after each answer that leaves the question open.
  useEffect(() => {
    if (!busy) cancel.current?.focus();
  }, [pending, busy]);
  const names = conflicts.map((c) => baseName(c.path));
  const shown = names.slice(0, 3).join(", ");
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  // A folder of that name can't be replaced by a file; one deleted by now is saved again.
  const replaceable = conflicts.every((c) => c.current !== undefined || c.reason === "deleted");
  return (
    <Inline role="alertdialog" labelId="kaiju-files-taken" onCancel={onCancel}>
      <p id="kaiju-files-taken" className="m-0">
        {`${shown}${more} ${
          again
            ? "changed once more while you decided"
            : `${names.length === 1 ? "is" : "are"} there already`
        }, so nothing is uploaded yet.${
          replaceable ? " A replaced version stays in History." : ""
        }`}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" ref={cancel} className={BUTTON} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={() => onChoose("copy")}>
          Keep both
        </button>
        {replaceable && (
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() => onChoose("replace")}
          >
            Replace
          </button>
        )}
      </div>
    </Inline>
  );
}
