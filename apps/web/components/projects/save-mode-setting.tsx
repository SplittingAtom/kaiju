"use client";

import { useState } from "react";
import type { Project, SaveMode } from "../../lib/projects/api";
import { savesDirectly } from "../../lib/projects/workspace";
import { Button, ChoiceGroup, Radio } from "../ui/console";

/** The two modes' names (Shared Folders, decision 3): the same words wherever they show. */
export const SAVE_MODE_LABEL: Readonly<Record<SaveMode, string>> = {
  direct: "Save directly",
  review: "Review changes",
};

const HINT: Readonly<Record<SaveMode, string>> = {
  direct:
    "Every save is a version that everyone in the project sees at once. Kept in the history: each version for 30 days, then the last of each day for a year.",
  review:
    "Editors check the project out, change files on their own and commit when they are done. The history keeps the newest 1,000 commits.",
};

/**
 * How a project's files are saved (KOBE-1203, SV5): its owners switch it. The server refuses Save
 * directly while someone has changes nobody else has, and its message names them. A Repo always
 * reviews changes and a shared folder never does, so neither shows this.
 */
export function SaveModeSetting({
  project,
  canManage,
  pending,
  onSave,
}: {
  readonly project: Project;
  readonly canManage: boolean;
  readonly pending: boolean;
  onSave(mode: SaveMode): void;
}) {
  const now: SaveMode = savesDirectly(project) ? "direct" : "review";
  const [chosen, setChosen] = useState<SaveMode>(now);
  if (project.kind === "repo" || project.kind === "folder" || project.saveMode === undefined) {
    return null;
  }
  return (
    <form
      aria-label="How files are saved"
      className="my-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canManage && chosen !== now) onSave(chosen);
      }}
    >
      <ChoiceGroup legend="How files are saved" stacked>
        {(["direct", "review"] as const).map((mode) => (
          <Radio
            key={mode}
            name="save-mode"
            label={SAVE_MODE_LABEL[mode]}
            hint={HINT[mode]}
            checked={chosen === mode}
            disabled={!canManage || pending}
            onChange={() => setChosen(mode)}
          />
        ))}
      </ChoiceGroup>
      {canManage && (
        <Button type="submit" className="mt-2" disabled={pending || chosen === now}>
          Change how files are saved
        </Button>
      )}
    </form>
  );
}
