import { putMemberSkillAddSchema, REGISTRY_VERSION_STATES, SKILL_PIN_MODES } from "@kaiju/protocol";
import { enablementSchema } from "../../../../routes/me-skill-enablements.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { nameRef, access } from "./shared.js";

export const meDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/me/skill-submissions": {
    teamScoped: false,
    response: untyped(
      "SkillSubmissionList",
      obj({
        submissions: arr(
          obj({
            id: uuid,
            name: str,
            semver: str,
            state: oneOfStrings(...REGISTRY_VERSION_STATES),
            submittedAt: dateTime,
            updatedAt: dateTime,
            selfApproved: bool,
            notes: arr(obj({ action: str, note: str, at: dateTime })),
          }),
        ),
      }),
    ),
  },

  "post /v1/me/skill-submissions/{id}/retract": {
    teamScoped: false,
    body: null,
    response: untyped(
      "SkillSubmissionRetracted",
      obj({ id: uuid, state: oneOfStrings("retracted") }),
    ),
    errors: ["404", "409"],
  },

  "get /v1/me/skills/adds": {
    response: untyped(
      "MemberSkillAddList",
      obj({
        adds: arr(
          obj({
            skillId: uuid,
            name: str,
            semver: str,
            pinMode: oneOfStrings(...SKILL_PIN_MODES),
            runs: nullable(str),
            retirement: nullable(
              obj({
                kind: oneOfStrings("revoked", "withdrawn", "deprecated", "suspended"),
                semver: str,
                replacement: nullable(nameRef),
              }),
            ),
            updatedAt: dateTime,
          }),
        ),
      }),
    ),
  },

  "delete /v1/me/skills/adds/{skillId}": {
    response: untyped("MemberSkillAddRemoved", obj({ removed: { type: "boolean", const: true } })),
    errors: ["404"],
  },

  "put /v1/me/skills/adds/{skillId}": {
    body: named("PutMemberSkillAdd", putMemberSkillAddSchema),
    response: untyped(
      "MemberSkillAdded",
      obj({ semver: str, pinMode: oneOfStrings(...SKILL_PIN_MODES), runs: nullable(str) }),
    ),
    errors: ["404", "409"],
  },

  "get /v1/me/skills/enablements": {
    response: untyped(
      "MemberSkillChoices",
      obj({
        personal: arr(obj({ skillId: uuid, name: str, enabled: bool })),
        team: arr(obj({ skillId: uuid, name: str, access, enabled: bool })),
        catalog: arr(obj({ skillId: uuid, name: str, access, enabled: bool, "connector?": str })),
      }),
    ),
  },

  "put /v1/me/skills/enablements": {
    body: named("MemberSkillEnablementBody", enablementSchema),
    response: untyped("MemberSkillEnablement", obj({ enabled: bool })),
    errors: ["404", "409"],
  },
};
