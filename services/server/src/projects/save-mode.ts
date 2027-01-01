import type { ProjectSaveMode } from "@kaiju/protocol";
import type { ProjectRow } from "./access.js";

/**
 * How a project's or shared folder's files are saved (KOBE-1201, Shared Folders section 4).
 * {@link saveModeOf} is the one place the mode is decided; `loadAccess` hands it out as
 * `access.saveMode`, and every read and write path takes it from there.
 *
 * In `direct` mode there are no working copies: checkout and commit refuse `saves_directly`, and
 * the switch (`switch-save-mode.ts`) ends the ones that exist.
 */

/** The save mode of a project created now (spec decision 1); its owner can switch it. */
export const NEW_PROJECT_SAVE_MODE: ProjectSaveMode = "direct";

/** The mode in force: a folder always saves directly, a Repo always with review. */
export function saveModeOf(project: Pick<ProjectRow, "kind" | "saveMode">): ProjectSaveMode {
  if (project.kind === "folder") return "direct";
  if (project.kind === "repo") return "review";
  return project.saveMode;
}

/** What a member is told when they check out or commit where changes are saved directly. */
export const SAVES_DIRECTLY_MESSAGE =
  "Changes here are saved directly, so there is nothing to check out or commit.";

/** KOBE-1203, SV2: a delete that names no version could remove a save nobody saw. */
export const DELETE_WITH_SAVE_MESSAGE =
  "Changes here are saved directly now. Reload the page, then delete it again. Through the API: POST /v1/projects/{id}/save, which names the version you saw.";
