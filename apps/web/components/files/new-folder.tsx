"use client";

import { useState, type FormEvent } from "react";
import { FolderPlusIcon } from "lucide-react";
import { WORKSPACE_DROP_FOLDER } from "@kaiju/protocol";
import { cn } from "../../lib/utils";
import { takesUploads, where } from "./file-browser-parts";

/** Longest folder name (bytes on the server: a workspace path segment). */
const NAME_MAX = 255;

/**
 * Whether New folder may target `folder` (KOBE-1133): where uploads go, except the drop folder
 * `uploads/`, which takes files only.
 */
export function takesNewFolder(
  folder: string,
  checkedOut: ReadonlySet<string> | undefined,
): boolean {
  return folder !== WORKSPACE_DROP_FOLDER && takesUploads(folder, checkedOut);
}

/** New folder in the My Files section's header (KOBE-1133, WR-9): opens the inline name field. */
export function NewFolderButton({
  folder,
  busy,
  onClick,
}: {
  readonly folder: string;
  readonly busy: boolean;
  onClick(): void;
}) {
  const label = `New folder in ${where(folder)}`;
  return (
    <button
      type="button"
      className={cn(
        "hover:bg-muted flex size-6 shrink-0 items-center justify-center rounded-md p-0",
        busy && "pointer-events-none opacity-50",
      )}
      title={label}
      aria-label={label}
      disabled={busy}
      data-kaiju-new-folder=""
      onClick={onClick}
    >
      <FolderPlusIcon aria-hidden className="size-3.5" />
    </button>
  );
}

/**
 * The inline name field above My files (the rail's inline editor pattern, as the Threads panel's
 * New folder): Enter or Create creates, Escape or Cancel closes. The server checks the name; a
 * refusal (shown as a toast by the caller) keeps the field open with the name to correct.
 */
export function NewFolderForm({
  folder,
  busy,
  onCreate,
  onCancel,
}: {
  readonly folder: string;
  readonly busy: boolean;
  /** Whether the folder was created (the field then closes). */
  onCreate(name: string): Promise<boolean>;
  onCancel(): void;
}) {
  const [name, setName] = useState("");
  const label = `New folder in ${where(folder)}`;
  const empty = name.trim() === "";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy || empty) return;
    void onCreate(name.trim());
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5" data-kaiju-new-folder-form="">
      <input
        aria-label={label}
        placeholder="Folder name"
        // An inline field the member opened on purpose: it takes the focus.
        autoFocus
        maxLength={NAME_MAX}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        className="bg-background h-7 min-w-0 rounded-md border px-2 text-sm"
      />
      <span className="flex gap-2">
        <button type="submit" className="text-xs font-medium underline" disabled={busy || empty}>
          Create
        </button>
        <button type="button" className="text-xs underline" onClick={onCancel}>
          Cancel
        </button>
      </span>
    </form>
  );
}
