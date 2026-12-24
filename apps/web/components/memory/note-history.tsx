"use client";

/**
 * A memory note's History in the editor (KOBE-1055, MN-3): the note's versions newest first, each
 * with what wrote it, when and its size, and **Restore** on every earlier one: the memory API
 * writes that version's content as the newest version (history is never rewritten). Restore
 * waits while the member has unsaved changes.
 */
import type { MemoryVersionInfo, MemoryVersionSource } from "../../lib/memory/api";
import { versionTime } from "../../lib/files/versions";
import { TOOL_BUTTON } from "../files/editor-toolbar";

/** Who wrote a version, from the API's `source`. */
export const VERSION_SOURCE: Record<MemoryVersionSource, string> = {
  agent: "written by the agent",
  approval: "written by the agent, approved by a person",
  panel: "edited by a person",
  restore: "restored from an earlier version",
};

export const RESTORE_WAITS = "Save or discard your unsaved changes first.";

export function NoteHistory({
  name,
  versions,
  current,
  dirty,
  busy,
  onRestore,
  onClose,
}: {
  /** The note's file name. */
  readonly name: string;
  readonly versions: readonly MemoryVersionInfo[];
  readonly current: number;
  readonly dirty: boolean;
  readonly busy: boolean;
  onRestore(version: number): void;
  onClose(): void;
}) {
  const newestFirst = [...versions].sort((a, b) => b.version - a.version);
  return (
    <section
      aria-label={`History of ${name}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
      data-kaiju-note-history=""
    >
      <div role="toolbar" aria-label="History" className="flex flex-wrap items-center gap-1">
        <button type="button" className={`${TOOL_BUTTON} ms-auto`} onClick={onClose}>
          Close History
        </button>
      </div>
      {dirty && (
        <p role="note" className="text-muted-foreground m-0 text-xs">
          {RESTORE_WAITS}
        </p>
      )}
      <ul
        aria-label={`Versions of ${name}`}
        className="m-0 min-h-0 flex-1 list-none overflow-auto p-0"
      >
        {newestFirst.map((v) => (
          <li
            key={v.version}
            className="flex items-center gap-2 border-b py-1.5 text-sm"
            data-kaiju-note-version={v.version}
          >
            <span className="min-w-0 flex-1">
              {`Version ${v.version} · ${VERSION_SOURCE[v.source]} · ${versionTime(v.createdAt)} · ${v.sizeBytes} bytes`}
            </span>
            {v.version === current ? (
              <span className="text-muted-foreground text-xs">Current</span>
            ) : (
              <button
                type="button"
                className={TOOL_BUTTON}
                disabled={dirty || busy}
                aria-label={`Restore version ${v.version}`}
                onClick={() => onRestore(v.version)}
              >
                Restore
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
