"use client";

import { lazy, Suspense } from "react";
import { useTeamAccess } from "../../admin/console-context";
import type { DraftEditor } from "../use-draft-editor";

// The whole chat comes with it, so it loads when Test opens (KOBE-1204).
const SkillTestPane = lazy(() =>
  import("../test-pane").then((m) => ({ default: m.SkillTestPane })),
);

/**
 * Test (KOBE-963): the Workbench's test chat, only this draft loaded, as it is now; any answer can
 * be saved as an eval case (KOBE-964).
 */
export function BuilderTest({ editor }: { readonly editor: DraftEditor }) {
  const teamId = useTeamAccess().team.id;
  return (
    <Suspense fallback={<p role="status">Loading the test chat…</p>}>
      <SkillTestPane
        teamId={teamId}
        draftId={editor.draft.id}
        flush={editor.flush}
        editor={editor}
      />
    </Suspense>
  );
}
