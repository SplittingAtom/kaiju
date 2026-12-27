"use client";

/**
 * The Open link on a Saved memory index in the Context viewer (KOBE-1057, spec
 * docs/specs/memory-notes-view.md MN-5): opens that MEMORY.md as a note tab beside the
 * conversation (a sheet on phones) through the same seam as the chat's Open links. Disabled with
 * the reason when the member's own listing does not have it (memory off, no project).
 */
import type { MemoryScope } from "../../lib/memory/api";
import { NoteLinkButton, useChatNotes, useNoteLink } from "../chat/note-link";
import styles from "./context-viewer.module.css";

export function ContextIndexOpen({
  scope,
  path,
}: {
  readonly scope: MemoryScope;
  readonly path: string;
}) {
  const { directory, projectId } = useChatNotes();
  const link = useNoteLink({ scope, path }, projectId, directory);
  return (
    <span className={styles.indexOpen} data-context-index-open={scope}>
      <span>{scope === "project" ? "Project notes" : "My notes"}</span>
      <NoteLinkButton link={link} scope={scope} path={`${path} (${scope})`} />
    </span>
  );
}
