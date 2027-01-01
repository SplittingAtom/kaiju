"use client";

/**
 * The file editor's answers to an outside change (KOBE-491): the banner while the member has
 * unsaved edits, the same choices after a save found the file changed (409), and Compare: the
 * agent's version against the member's draft in the proposal review's inline diff (Accept keeps
 * the member's text at a change, Reject takes the agent's there; the result stays the draft).
 * KOBE-496: the badge at the top of the editor when someone else changed the file of a clean tab
 * ("<who> changed this file <when>" with Reload), and the banner names who when the stream said.
 */
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import type { ApiError } from "../../lib/api/client";
import type { FilesApi } from "../../lib/files/api";
import { editorLanguage, sha256Hex } from "../../lib/files/editor";
import { describeFileError } from "../../lib/files/format";
import { decodePreviewText, previewOf, TEXT_PREVIEW_MAX_BYTES } from "../../lib/files/preview";
import { ErrorNotice } from "../admin/error-notice";
import { BUTTON, CodeEditor, EditorFallback } from "./text-modes";
import type { ChangedBy } from "./use-outside-change";

export const UPDATED_NOTE = "Updated by the agent just now.";
export const AGENT_CHANGED_BANNER = "The agent changed this file while you were editing.";
export const SAVE_CONFLICT_NOTICE =
  "This file changed since you opened it (the agent, or another save), so nothing was saved.";
export const TAKE_THEIRS_PROMPT = (name: string) =>
  `Discard your unsaved changes to ${name} and take the agent's version?`;

/** One sentence about who changed the file, ending with `tail` ("just now", "while …"). */
function changeSentence(by: ChangedBy | undefined, tail: string): string {
  const actor = by?.actor;
  switch (actor?.kind) {
    case "agent":
      return `The agent changed this file ${tail}.`;
    case "user":
      return `You changed this file in another tab or device ${tail}.`;
    case "sync":
      return actor.name === null
        ? `This project file was changed ${tail}.`
        : `${actor.name} changed this project file ${tail}.`;
    default:
      return `This file changed outside this tab ${tail}.`;
  }
}

/** "just now", "5 min ago", or the time of day (older than an hour), from `at`. */
export function changedWhen(at: string | null | undefined, now: number = Date.now()): string {
  if (!at) return "just now";
  const ms = now - Date.parse(at);
  if (!Number.isFinite(ms) || ms < 60_000) return "just now";
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ago`;
  return `at ${new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

/** The badge's text: who changed the file and when; with no word on who, no "when" either. */
export function changedBadgeText(by: ChangedBy | undefined, now?: number): string {
  if (!by?.actor) return "This file changed outside this tab.";
  return changeSentence(by, changedWhen(by.at, now));
}

export const LIVE_OFF_NOTE =
  "Live updates are off for this tab: more than 32 files are open. Changes show when you return to the window.";

/**
 * Someone else changed the file of a clean tab (KOBE-496): nothing was replaced; Reload reads it
 * in place. It sits inside {@link ChangesStatus}, which stays mounted, so screen readers announce
 * the text when it appears (a live region mounted with its text already in it often is not).
 */
export function ChangedBadge({
  by,
  name,
  onReload,
}: {
  readonly by: ChangedBy | undefined;
  readonly name: string;
  onReload(): void;
}) {
  return (
    <div
      data-kaiju-changed-badge=""
      className="bg-muted/50 flex flex-wrap items-center gap-2 rounded-md border px-2 py-1 text-sm"
    >
      <p className="min-w-0 flex-1">{changedBadgeText(by)}</p>
      <button type="button" className={BUTTON} aria-label={`Reload ${name}`} onClick={onReload}>
        Reload
      </button>
    </div>
  );
}

/** The always-mounted live region at the top of the editor that the badge appears in. */
export function ChangesStatus({ children }: { readonly children?: ReactNode }) {
  return (
    <div role="status" data-kaiju-changes-status="">
      {children}
    </div>
  );
}

/** The agent's version as read for Compare. */
export interface Theirs {
  readonly text: string;
  readonly sha256: string;
}

export function OutsideChoices({
  mode,
  by,
  direct = false,
  busy,
  comparing,
  onCompare,
  onKeepMine,
  onTakeTheirs,
}: {
  /** `banner`: found while editing; `conflict`: a save was refused. */
  readonly mode: "banner" | "conflict";
  /** Who changed it, when the change stream said (KOBE-496); the agent otherwise. */
  readonly by?: ChangedBy | undefined;
  /** The file is saved directly: anyone may have changed it, so the agent isn't assumed. */
  readonly direct?: boolean | undefined;
  readonly busy: boolean;
  readonly comparing: boolean;
  onCompare(): void;
  onKeepMine(): void;
  onTakeTheirs(): void;
}) {
  return (
    <div role="alert" className="rounded-md border p-2 text-sm">
      <p>
        {mode === "banner"
          ? `${bannerText(by, direct)} Nothing was replaced.`
          : `${SAVE_CONFLICT_NOTICE} Keep mine saves your version over it.`}
      </p>
      <div className="mt-1 flex flex-wrap gap-1">
        <button
          type="button"
          className={BUTTON}
          aria-pressed={comparing}
          disabled={busy}
          onClick={onCompare}
        >
          Compare
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={onKeepMine}>
          Keep mine
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={onTakeTheirs}>
          Take theirs
        </button>
      </div>
    </div>
  );
}

function bannerText(by: ChangedBy | undefined, direct: boolean): string {
  const kind = by?.actor?.kind;
  if (kind === "agent" || (kind === undefined && !direct)) return AGENT_CHANGED_BANNER;
  return changeSentence(by, "while you were editing here");
}

/** Reads the file's current synced content for Compare (the whole text, or an error). */
export async function readTheirs(api: FilesApi, path: string): Promise<Theirs | ApiError> {
  const read = await api.read(path, TEXT_PREVIEW_MAX_BYTES);
  if (!read.ok) return describeFileError(read.error);
  const text = read.data.truncated ? null : decodePreviewText(read.data.bytes, false);
  if (text === null) {
    return { status: 413, code: "too_large", message: "This file is too large to compare here." };
  }
  return { text, sha256: await sha256Hex(read.data.bytes) };
}

/** The member's draft (editable) against the agent's version, or `whose`. */
export function CompareView({
  read,
  whose = "the agent's version",
  path,
  name,
  draft,
  onDraft,
  onTheirs,
}: {
  read(): Promise<Theirs | ApiError>;
  readonly whose?: string | undefined;
  readonly path: string;
  readonly name: string;
  readonly draft: string;
  onDraft(text: string): void;
  /** The version compared against: Keep mine saves over exactly this one. */
  onTheirs?(theirs: Theirs): void;
}) {
  const [state, setState] = useState<Theirs | ApiError | null>(null);
  // Read once per Compare, not again when the caller re-renders.
  const report = useRef(onTheirs);
  report.current = onTheirs;
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    let current = true;
    void reader.current().then((res) => {
      if (!current) return;
      setState(res);
      if ("sha256" in res) report.current?.(res);
    });
    return () => {
      current = false;
    };
  }, [path]);
  if (state === null) {
    return (
      <p role="status" aria-live="polite" aria-label={`Loading ${whose} of ${name}`}>
        Loading {whose}…
      </p>
    );
  }
  if (!("sha256" in state)) return <ErrorNotice error={state} />;
  return (
    <section aria-label={`Compare ${name}`} className="flex min-h-0 flex-1 flex-col gap-2">
      <p className="text-muted-foreground text-xs">
        Your version against {whose}: Accept keeps your text at a change, Reject takes the other.
        The result stays unsaved until you save.
      </p>
      <Suspense fallback={<EditorFallback />}>
        <CodeEditor
          value={draft}
          original={state.text}
          language={editorLanguage(previewOf(path))}
          label={`Your ${name} against ${whose}`}
          onChange={onDraft}
        />
      </Suspense>
    </section>
  );
}
