import { agentScope } from "@kaiju/db";
import { renameSchema } from "../../../../routes/team-skill-lifecycle.js";
import { accessSchema, offerSchema } from "../../../../routes/skill-reach.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import {
  access,
  skill,
  skillVersion,
  SkillWithVersion,
  formatQuery,
  ZIP_EXPORT,
} from "./shared.js";

export const skillDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/skills": {
    query: {
      scope: {
        ...oneOfStrings("team", "personal"),
        description: "Only the team's or only my personal skills (default both).",
      },
    },
    response: untyped("SkillList", obj({ skills: arr(skill) })),
  },

  "post /v1/skills": {
    body: null,
    rawBody: [
      "application/zip",
      "application/x-zip-compressed",
      "application/octet-stream",
      "text/markdown",
      "text/x-markdown",
      "text/plain",
    ],
    multipart: {
      bundle: { type: "string", format: "binary", description: "The zip or SKILL.md." },
      semver: { ...str, description: "The version number (MAJOR.MINOR.PATCH)." },
      changelog: { ...str, description: "One changelog line (form field only)." },
    },
    query: {
      scope: oneOfStrings("team", "personal"),
      semver: {
        ...str,
        description: "The version number (MAJOR.MINOR.PATCH); default the next minor.",
      },
    },
    requiredQuery: ["scope"],
    status: 201,
    response: SkillWithVersion,
    responseDescription: "The skill and its new version; a team version starts pending review.",
    errors: ["409", "413", "415", "422", "429", "503"],
  },

  "get /v1/skills/{id}": {
    response: untyped("SkillEnvelope", obj({ skill })),
    errors: ["404"],
  },

  "put /v1/skills/{id}/access": {
    body: named("SetSkillAccessBody", accessSchema),
    response: untyped(
      "SkillAccessSet",
      obj({ access, requiredCount: int, "warning?": oneOfStrings("many_required") }),
    ),
    errors: ["404", "409"],
  },

  "get /v1/skills/{id}/catalog-copy": {
    response: untyped(
      "TeamSkillCatalogCopy",
      obj({
        catalogCopy: nullable(obj({ skillId: uuid, name: str, semver: str })),
        freedNameDefault: nullable(obj({ name: str, semver: str })),
      }),
    ),
    errors: ["404"],
  },

  "get /v1/skills/{id}/delete-preview": {
    response: untyped(
      "TeamSkillDeletePreview",
      obj({
        slug: str,
        archived: bool,
        access,
        versions: arr(str),
        membersOn: int,
        membersOff: int,
        promotionOpen: bool,
        agents: arr(
          obj({
            id: uuid,
            scope: str,
            name: str,
            via: nullable(oneOfStrings("named", "offer")),
            inDraft: bool,
          }),
        ),
      }),
    ),
    errors: ["404"],
  },

  "delete /v1/skills/{id}": {
    response: untyped(
      "TeamSkillDeleted",
      obj({ deleted: bool, defaultSkillInstalled: nullable(obj({ name: str, semver: str })) }),
    ),
    errors: ["404", "409"],
  },

  "get /v1/skills/deleted": {
    response: untyped(
      "DeletedTeamSkills",
      obj({
        skills: arr(
          obj({
            id: uuid,
            slug: str,
            description: str,
            latestSemver: nullable(str),
            deletedAt: dateTime,
            restoreUntil: dateTime,
            nameTaken: bool,
          }),
        ),
      }),
    ),
  },

  "post /v1/skills/deleted/{id}/restore": {
    body: null,
    response: untyped("TeamSkillRestored", obj({ skill: nullable(skill) })),
    errors: ["404", "409"],
  },

  "post /v1/skills/{id}/archive": {
    body: null,
    response: untyped(
      "TeamSkillArchived",
      obj({ skill, defaultSkillInstalled: nullable(obj({ name: str, semver: str })) }),
    ),
    errors: ["404"],
  },

  "post /v1/skills/{id}/unarchive": {
    body: null,
    response: untyped("TeamSkillUnarchived", obj({ skill })),
    errors: ["404", "409"],
  },

  "put /v1/skills/{id}/name": {
    body: named("RenameTeamSkillBody", renameSchema),
    response: untyped(
      "TeamSkillRenamed",
      obj({ skill, defaultSkillInstalled: nullable(obj({ name: str, semver: str })) }),
    ),
    errors: ["404", "409"],
  },

  "post /v1/skills/{id}/replace-with-catalog": {
    body: null,
    response: untyped(
      "TeamSkillReplaced",
      obj({
        skill,
        install: obj({
          skillId: uuid,
          name: str,
          semver: str,
          pinMode: oneOfStrings("latest"),
          access,
        }),
      }),
    ),
    errors: ["404", "409"],
  },

  "put /v1/skills/{id}/offer": {
    body: named("SetSkillOfferBody", offerSchema),
    response: untyped("SkillOfferSet", obj({ offerToAll: bool })),
    errors: ["404", "409"],
  },

  "get /v1/skills/{id}/reach": {
    response: untyped(
      "SkillReach",
      obj({
        offerToAll: bool,
        access,
        approved: bool,
        agents: arr(
          obj({
            id: uuid,
            scope: oneOfStrings(...agentScope.enumValues),
            slug: str,
            name: str,
            via: nullable(oneOfStrings("named", "offer")),
            exclusive: bool,
            inDraft: bool,
            canEdit: bool,
          }),
        ),
      }),
    ),
    errors: ["404"],
  },

  "get /v1/skills/{id}/usage": {
    response: untyped(
      "SkillUsage",
      obj({
        uses: int,
        lastUsedAt: nullable(dateTime),
        agents: arr(
          obj({
            agentId: nullable(uuid),
            scope: nullable(oneOfStrings(...agentScope.enumValues)),
            name: nullable(str),
            uses: int,
          }),
        ),
      }),
    ),
    responseDescription: "An agent the caller can't see is counted without its id, scope or name.",
    errors: ["404"],
  },

  "get /v1/skills/{id}/versions": {
    response: untyped("SkillVersionList", obj({ versions: arr(skillVersion) })),
    errors: ["404"],
  },

  "get /v1/skills/{id}/versions/{version}": {
    response: SkillWithVersion,
    errors: ["404"],
  },

  "get /v1/skills/{id}/versions/{version}/bundle": {
    produces: "application/zip",
    responseDescription: "The version's stored zip as an attachment.",
    errors: ["404", "422", "503"],
  },

  "get /v1/skills/{id}/versions/{version}/export": {
    query: formatQuery,
    requiredQuery: ["format"],
    produces: "application/zip",
    responseDescription: ZIP_EXPORT,
    errors: ["404", "409", "413", "422", "429", "503"],
  },
};
