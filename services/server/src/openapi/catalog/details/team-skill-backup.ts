import { teamSkillBackupSetSchema } from "@kaiju/protocol";
import { named, untyped, type CatalogDetail } from "../build.js";
import { arr, int, nullable, obj, str, uuid } from "../json.js";
import { listBackupDetail, restoreBackupDetail } from "./skill-restore.js";

/** Request and response schemas of a Workspace's skill backup (KOBE-1194). */
const Answer = untyped(
  "TeamSkillBackupAnswer",
  obj({
    backup: nullable(
      obj({
        connectionId: uuid,
        connectionName: str,
        repository: str,
        branch: str,
        pushed: int,
        pending: int,
        failed: int,
        lastPushedAt: nullable(str),
        error: nullable(str),
        nextAttemptAt: nullable(str),
        failures: arr(
          obj({
            skillId: uuid,
            version: int,
            name: str,
            semver: str,
            attempts: int,
            lastError: str,
            nextAttemptAt: nullable(str),
          }),
        ),
      }),
    ),
  }),
);

export const teamSkillBackupDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/skill-backup": { response: Answer },
  "put /v1/team/skill-backup": {
    body: named("TeamSkillBackupSet", teamSkillBackupSetSchema),
    response: Answer,
    errors: ["409", "429", "502"],
  },
  "delete /v1/team/skill-backup": { status: 204 },
  "get /v1/team/skill-backup/skills": listBackupDetail,
  "post /v1/team/skill-backup/restore": restoreBackupDetail,
  "post /v1/team/skill-backup/retry": { body: null, response: Answer, errors: ["409"] },
};
