"use client";

import { useTeamAccess } from "../../admin/console-context";
import { SkillTestPane } from "../test-pane";
import type { DraftEditor } from "../use-draft-editor";

/**
 * Test (KOBE-963): the Workbench's test chat, only this draft loaded, as it is now; any answer can
 * be saved as an eval case (KOBE-964).
 */
export function BuilderTest({ editor }: { readonly editor: DraftEditor }) {
  const teamId = useTeamAccess().team.id;
  return (
    <SkillTestPane teamId={teamId} draftId={editor.draft.id} flush={editor.flush} editor={editor} />
  );
}
