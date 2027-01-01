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

/**
 * The save mode of a project created now. Decision 1 makes it `direct`, but a direct project can
 * only be edited in the web app once the server's direct save (KOBE-1202) and the editor
 * (KOBE-1203) exist: KOBE-1203 changes this line to `direct`.
 */
export const NEW_PROJECT_SAVE_MODE: ProjectSaveMode = "review";

/** The mode in force: a folder always saves directly, a Repo always with review. */
export function saveModeOf(project: Pick<ProjectRow, "kind" | "saveMode">): ProjectSaveMode {
  if (project.kind === "folder") return "direct";
  if (project.kind === "repo") return "review";
  return project.saveMode;
}

/** What a member is told when they check out or commit where changes are saved directly. */
export const SAVES_DIRECTLY_MESSAGE =
  "Changes here are saved directly, so there is nothing to check out or commit.";
