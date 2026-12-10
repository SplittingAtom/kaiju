"use client";

import { useTeamAccess } from "../../admin/console-context";
import { EvalTab } from "../draft-editor-page";
import type { DraftEditor } from "../use-draft-editor";

/**
 * Evals (KOBE-963): the Workbench's cases, estimate and Run (what runs is what was estimated:
 * a draft that moved on shows the new estimate first), progress, scorecards and history.
 */
export function BuilderEvals({
  editor,
  active,
  refresh,
}: {
  readonly editor: DraftEditor;
  readonly active: boolean;
  readonly refresh: number;
}) {
  const teamId = useTeamAccess().team.id;
  return <EvalTab teamId={teamId} editor={editor} active={active} refresh={refresh} />;
}
