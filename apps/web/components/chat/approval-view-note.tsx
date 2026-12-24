"use client";

/**
 * **View note** on a project `remember` approval card (KOBE-1054, spec memory-notes-view.md MN-4):
 * project notes need the member's approval, so the card links to the note the call would change.
 * While it waits, the tab shows the note as it is now, next to the proposed input on the card;
 * once approved, the saved version (the run's `memory.updated` names the doc). A new note has
 * nothing to show yet: the link is disabled with the reason. View-only: the card's Allow and Deny
 * still post the same signed decision over the canonical input.
 */
import type { KaijuEventPayload } from "@kaiju/protocol";
import { rememberNoteRef, type NoteLink } from "../../lib/memory/note-links";
import { NoteLinkButton, useChatNotes, useNoteLink } from "../memory/note-link";
import { useKaijuExtras } from "./kaiju-runtime";
import styles from "./chat.module.css";

type Requested = KaijuEventPayload<"approval.requested">;
type Resolved = KaijuEventPayload<"approval.resolved">;

/** The doc the approved call saved, from this run's Note saved event for the same tool call. */
function useSavedDoc(toolCallId: string): string | undefined {
  const notices = useKaijuExtras()?.state.live?.notices ?? [];
  for (const n of notices) {
    if (n.type === "memory.updated" && n.payload.tool_call_id === toolCallId) {
      return n.payload.memory_doc_id.toLowerCase();
    }
  }
  return undefined;
}

export function ApprovalViewNote({
  requested,
  resolved,
}: {
  readonly requested: Requested;
  readonly resolved: Resolved | undefined;
}) {
  const ref = requested.tool === "remember" ? rememberNoteRef(requested.input) : null;
  if (ref === null || ref.scope !== "project") return null;
  return <ViewNote path={ref.path} toolCallId={requested.tool_call_id} resolved={resolved} />;
}

function ViewNote({
  path,
  toolCallId,
  resolved,
}: {
  readonly path: string;
  readonly toolCallId: string;
  readonly resolved: Resolved | undefined;
}) {
  const { directory, projectId } = useChatNotes();
  const saved = useSavedDoc(toolCallId);
  // Answered: check again (the approved write may have created the note).
  const checked = useNoteLink({ scope: "project", path }, projectId, directory, resolved?.decision);
  const link: NoteLink = saved === undefined ? checked : { status: "ready", docId: saved };
  return (
    <p className={styles.who}>
      {resolved?.decision === "allowed" ? "Saved note: " : "Current note: "}
      <span className={styles.toolName}>{path}</span>{" "}
      <NoteLinkButton
        link={link}
        scope="project"
        path={path}
        text="View note"
        missingText={resolved === undefined ? "A new note: nothing saved yet." : undefined}
      />
    </p>
  );
}
