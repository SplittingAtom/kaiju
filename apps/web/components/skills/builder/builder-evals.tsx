"use client";

import { useTeamAccess } from "../../admin/console-context";
import { EvalTab } from "../draft-editor-page";
import type { DraftEditor } from "../use-draft-editor";
import type { Ask } from "./ask-kaiju";

/**
 * Evals (KOBE-963): the Workbench's cases, estimate and Run (what runs is what was estimated:
 * a draft that moved on shows the new estimate first), progress, scorecards and history.
 */
export function BuilderEvals({
  editor,
  active,
  refresh,
  ask,
}: {
  readonly editor: DraftEditor;
  readonly active: boolean;
  readonly refresh: number;
  /** KOBE-964: Improve from failures puts its request in the conversation's composer. */
  readonly ask?: Ask | undefined;
}) {
  const teamId = useTeamAccess().team.id;
  return <EvalTab teamId={teamId} editor={editor} active={active} refresh={refresh} ask={ask} />;
}
