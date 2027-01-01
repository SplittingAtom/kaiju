import { z } from "zod";
import { registryMirrorBranchSchema } from "./skill-registry-settings.js";

/**
 * A Workspace's backup of its own skills to a repository of one of its git connections (KOBE-1194),
 * `/v1/team/skill-backup`. Workspace admins only; nothing of it is shown to the Site.
 */
export const teamSkillBackupSetSchema = z.strictObject({
  connectionId: z.uuid(),
  /** The repository's name in the connection's organization. */
  repository: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/),
  branch: registryMirrorBranchSchema.default("main"),
});
export type TeamSkillBackupSet = z.infer<typeof teamSkillBackupSetSchema>;

export interface TeamSkillBackupFailure {
  readonly skillId: string;
  readonly version: number;
  readonly name: string;
  readonly semver: string;
  readonly attempts: number;
  readonly lastError: string;
  readonly nextAttemptAt: string | null;
}

export interface TeamSkillBackup {
  readonly connectionId: string;
  readonly connectionName: string;
  /** `organization/repository`. */
  readonly repository: string;
  readonly branch: string;
  readonly pushed: number;
  readonly pending: number;
  readonly failed: number;
  readonly lastPushedAt: string | null;
  /** Why nothing can be pushed at all now, and when Kaiju tries again. */
  readonly error: string | null;
  readonly nextAttemptAt: string | null;
  readonly failures: readonly TeamSkillBackupFailure[];
}
