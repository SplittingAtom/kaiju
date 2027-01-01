import { z } from "zod";
import { SKILL_NAME_PATTERN } from "./skill-package/layout.js";

/**
 * Bringing skills back from a backup in git (KOBE-1195): what the Catalog's or a Workspace's backup
 * holds now, and the drafts made from the chosen ones.
 */
export const SKILL_RESTORE_MAX = 20;

export const skillRestoreSchema = z.strictObject({
  /** Folder names as the list gave them. */
  names: z
    .array(z.string().regex(SKILL_NAME_PATTERN))
    .min(1)
    .max(SKILL_RESTORE_MAX)
    .refine((names) => new Set(names).size === names.length),
});
export type SkillRestore = z.infer<typeof skillRestoreSchema>;

export interface BackedUpSkill {
  readonly name: string;
  readonly description: string | null;
  /** From its kaiju.skill.yaml, else the backup's index; null when neither has it. */
  readonly semver: string | null;
  /** A skill with this name is here now, so it can't be brought back. */
  readonly exists: boolean;
  /** Why it can't be brought back; null when it can. */
  readonly problem: string | null;
}

export interface BackedUpSkills {
  readonly commit: string;
  readonly skills: readonly BackedUpSkill[];
}

export type RestoredSkill =
  | { readonly name: string; readonly draftId: string }
  | { readonly name: string; readonly draftId: null; readonly message: string };

export interface SkillRestoreResult {
  readonly skills: readonly RestoredSkill[];
}
