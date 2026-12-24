"use client";

/**
 * Open links from chat to memory notes (KOBE-1054, spec docs/specs/memory-notes-view.md MN-4): the
 * **Open** on the Note saved chip and per note of a `recall` answer, and **View note** on a project
 * `remember` approval card. Each checks the member's own `/v1/memory` listing (shared per page,
 * `NoteDirectory`) and opens the note's tab beside the conversation (a sheet on phones) through
 * `requestOpenNote` (KOBE-1053). A note the member can't open (deleted, not saved yet, another
 * project, memory off) shows the link disabled with the reason, never an error. View-only: nothing
 * here writes, and an approval stays exactly the signed decision it was.
 */
import { useContext, useEffect, useState } from "react";
import { FileTextIcon } from "lucide-react";
import {
  noteLinkOf,
  noteTarget,
  recallNoteRefs,
  unavailableText,
  type NoteDirectory,
  type NoteLink,
  type NoteQuery,
} from "../../lib/memory/note-links";
import { requestOpenNote } from "../../lib/memory/note-tabs";
import { visible } from "../../lib/security/visible";
import { ChatSessionContext, useKaijuExtras } from "../chat/kaiju-runtime";
import styles from "../chat/chat.module.css";

const CHECKING: NoteLink = { status: "checking" };

/** Whether `query` can be opened now; checked again when `refreshKey` changes. */
export function useNoteLink(
  query: NoteQuery,
  projectId: string | null,
  directory: NoteDirectory | undefined,
  refreshKey: unknown = 0,
): NoteLink {
  const key = `${query.scope}:${"docId" in query ? `#${query.docId}` : query.path}:${projectId ?? ""}`;
  const [held, setHeld] = useState<{ readonly key: string; readonly link: NoteLink }>({
    key,
    link: CHECKING,
  });
  useEffect(() => {
    const target = noteTarget(query.scope, projectId);
    if (target === null) {
      setHeld({ key, link: { status: "unavailable", reason: "no_project" } });
      return;
    }
    if (directory === undefined) return;
    let live = true;
    const first = directory.list(target);
    void first
      .then(async (listing) => {
        const link = noteLinkOf(listing, query);
        // Written after the shared listing was read (a Note saved chip of this run): read again once.
        if (link.status !== "unavailable" || link.reason !== "missing") return link;
        return noteLinkOf(await directory.again(target, first), query);
      })
      .then((link) => {
        if (live) setHeld({ key, link });
      });
    return () => {
      live = false;
    };
    // `key` names the query; the object itself is rebuilt each render.
  }, [key, directory, refreshKey]);
  return held.key === key ? held.link : CHECKING;
}

/** The chat's shared directory and the conversation's project. */
export function useChatNotes(): {
  readonly directory: NoteDirectory | undefined;
  readonly projectId: string | null;
} {
  const directory = useContext(ChatSessionContext)?.notes;
  const projectId = useKaijuExtras()?.state.summary?.projectId ?? null;
  return { directory, projectId };
}

/**
 * One link: enabled once the note is in the member's listing; disabled with the reason when it is
 * not. A known doc id whose check failed stays enabled (the tab says what went wrong).
 */
export function NoteLinkButton({
  link,
  scope,
  path,
  text = "Open",
  docId,
  missingText,
}: {
  readonly link: NoteLink;
  readonly scope: NoteQuery["scope"];
  /** The note's path, for the button's name (agent text: shown escaped). */
  readonly path: string;
  readonly text?: "Open" | "View note";
  /** The doc the link names when it is already known (Note saved). */
  readonly docId?: string | undefined;
  /** Says why a note is missing, where the caller knows better (a new note awaiting approval). */
  readonly missingText?: string | undefined;
}) {
  const target =
    link.status === "ready"
      ? link.docId
      : link.status === "unavailable" && link.reason === "error"
        ? docId
        : undefined;
  const reason =
    link.status === "unavailable" && target === undefined
      ? link.reason === "missing" && missingText !== undefined
        ? missingText
        : unavailableText(link.reason, scope)
      : undefined;
  const name = `${text === "Open" ? "Open note" : "View note"} ${visible(path)}`;
  return (
    <span className="inline-flex flex-wrap items-baseline gap-1">
      <button
        type="button"
        aria-label={name}
        disabled={target === undefined}
        aria-busy={link.status === "checking" || undefined}
        onClick={() => target !== undefined && requestOpenNote(target)}
      >
        {text}
      </button>
      {reason !== undefined && <span className={styles.hint}>{reason}</span>}
    </span>
  );
}

/** One note of a `recall` answer: its path and Open. */
function RecalledNote({ scope, path }: NoteQuery & { readonly path: string }) {
  const { directory, projectId } = useChatNotes();
  const link = useNoteLink({ scope, path }, projectId, directory);
  return (
    <li className="flex flex-wrap items-baseline gap-1">
      <FileTextIcon aria-hidden className="size-3.5 shrink-0 self-center" />
      <span className={styles.toolName}>{visible(path)}</span>
      <span className={styles.hint}>({scope === "project" ? "project notes" : "my notes"})</span>
      <NoteLinkButton link={link} scope={scope} path={path} />
    </li>
  );
}

/** Under a `recall` call that answered: Open per note the answer showed or listed. */
export function RecallNoteLinks({
  result,
  done,
  failed,
}: {
  readonly result: unknown;
  readonly done: boolean;
  readonly failed: boolean;
}) {
  if (!done || failed) return null;
  const refs = recallNoteRefs(result);
  if (refs.length === 0) return null;
  return (
    <div className={`${styles.notice} kaiju-panel`} role="group" aria-label="Recalled notes">
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {refs.map((ref) => (
          <RecalledNote key={`${ref.scope}/${ref.path}`} scope={ref.scope} path={ref.path} />
        ))}
      </ul>
    </div>
  );
}
