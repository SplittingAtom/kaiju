"use client";

/**
 * The "Note saved" chip for `memory.updated` (KOBE-158, D24; named so since KOBE-384: items say
 * "Memory saved") with Undo: restores the prior
 * version (history is kept), or deletes the doc when the write created it. The path comes from the
 * agent, so it is shown as plain text with invisible characters escaped, never as markup.
 * **Open** (KOBE-1054, MN-4) opens the note's tab beside the conversation (`note-link.tsx`);
 * disabled with the reason when the member can't open it (undone, deleted, memory off).
 */
import { useContext, useState } from "react";
import { undoMemoryAction, type KaijuEventPayload } from "@kaiju/protocol";
import { describeMemoryError } from "../../lib/memory/api";
import { visible } from "../../lib/security/visible";
import { NoteLinkButton, useChatNotes, useNoteLink } from "../memory/note-link";
import { ChatSessionContext } from "./kaiju-runtime";
import styles from "./chat.module.css";

type Updated = KaijuEventPayload<"memory.updated">;
type Phase = "idle" | "busy" | "undone";

export function MemoryNotice({ payload }: { readonly payload: Updated }) {
  const api = useContext(ChatSessionContext)?.api;
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const undo = undoMemoryAction(payload);
  const { directory, projectId } = useChatNotes();
  const link = useNoteLink(
    { scope: payload.scope, docId: payload.memory_doc_id },
    projectId,
    directory,
    phase === "undone",
  );

  const onUndo = async () => {
    if (!api) return;
    setPhase("busy");
    setError(null);
    const res = await api.undoMemory(payload.memory_doc_id, undo);
    if (res.ok) {
      directory?.forget();
      return setPhase("undone");
    }
    setPhase("idle");
    setError(describeMemoryError(res.error));
  };

  return (
    <p className={styles.notice}>
      Note saved: <span className={styles.toolName}>{visible(payload.path)}</span> (
      {payload.scope === "project" ? "project notes" : "my notes"}){" "}
      <NoteLinkButton
        link={link}
        scope={payload.scope}
        path={payload.path}
        docId={payload.memory_doc_id}
      />
      {phase === "undone" ? (
        <span role="status"> Undone.</span>
      ) : (
        <>
          {" "}
          <button
            type="button"
            aria-label={`Undo memory update ${visible(payload.path)}`}
            disabled={phase === "busy" || !api}
            onClick={() => void onUndo()}
          >
            {phase === "busy" ? "Undoing…" : "Undo"}
          </button>
        </>
      )}
      {error && (
        <span role="alert" className={styles.errorText}>
          {" "}
          {error}
        </span>
      )}
    </p>
  );
}
