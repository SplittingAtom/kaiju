import { skillRestoreSchema } from "@kaiju/protocol";
import { named, untyped, type CatalogDetail } from "../build.js";
import { arr, bool, nullable, obj, str, uuid } from "../json.js";

/** Restoring skills from a backup (KOBE-1195): the Catalog's and a Workspace's answer alike. */
export const listBackupDetail: CatalogDetail = {
  response: untyped(
    "BackedUpSkills",
    obj({
      commit: str,
      skills: arr(
        obj({
          name: str,
          description: nullable(str),
          semver: nullable(str),
          exists: bool,
          problem: nullable(str),
        }),
      ),
    }),
  ),
  errors: ["409", "429", "502"],
};
export const restoreBackupDetail: CatalogDetail = {
  body: named("SkillRestore", skillRestoreSchema),
  response: untyped(
    "SkillRestoreResult",
    obj({ skills: arr(obj({ name: str, draftId: nullable(uuid), "message?": str })) }),
  ),
  errors: ["409", "429", "502"],
};
