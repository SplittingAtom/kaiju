import { CONNECTOR_SKILL_DECLINE_REASONS, CONNECTOR_SKILL_STATES } from "@kaiju/db";
import { approveSkillSchema, rejectSkillSchema } from "../../../connectors/skill-review/decide.js";
import { named, untyped, type CatalogDetail } from "../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../json.js";

/**
 * Request and response schemas of a connector's skills (KOBE-1018, Skills over MCP MS-C), part of
 * the "Site: platform" area: the Skills section, a skill's review, its files, Approve and Reject.
 */

const verdict = nullable(oneOfStrings("pass", "caution", "block"));

const skillItem = obj({
  id: uuid,
  uri: str,
  name: str,
  displayName: str,
  state: oneOfStrings(...CONNECTOR_SKILL_STATES),
  description: nullable(str),
  approved: nullable(obj({ versionId: uuid, skillId: uuid, kaijuName: str, semver: str })),
  waiting: nullable(obj({ manifestHash: str, files: int, bytes: int })),
  declinedReason: nullable(oneOfStrings(...CONNECTOR_SKILL_DECLINE_REASONS)),
  listedAt: dateTime,
});

const reviewFile = obj({
  path: str,
  uri: str,
  sha256: str,
  size: int,
  text: bool,
  "mimeType?": str,
});

const finding = obj({
  key: str,
  rule: str,
  file: str,
  line: int,
  severity: str,
  category: str,
  excerpt: str,
  caution: bool,
});

const reviewFields = {
  skill: skillItem,
  kaijuName: str,
  frontmatter: { type: "object" },
  ignoredFields: arr(str),
  manifestHash: nullable(str),
  review: nullable(
    obj({ fetchedAt: dateTime, files: arr(reviewFile), verdict, findings: arr(finding) }),
  ),
  approvedFiles: nullable(arr(reviewFile)),
};
const reviewView = obj(reviewFields);

export const connectorSkillsDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/connectors/{id}/skills": {
    response: untyped("SiteConnectorSkills", obj({ skills: arr(skillItem) })),
    errors: ["404"],
  },
  "get /v1/site/connectors/{id}/catalog-skills/{skillId}/optouts": {
    response: untyped(
      "SiteConnectorSkillOptouts",
      obj({ count: int, workspaces: arr(obj({ id: uuid, name: str })) }),
    ),
    responseDescription: "Workspaces being deleted are left out.",
    errors: ["404"],
  },
  "get /v1/site/connectors/{id}/skills/{skillId}": {
    response: untyped("SiteConnectorSkillReview", reviewView),
    responseDescription: "`review` is null until the review is opened (its files fetched).",
    errors: ["404"],
  },
  "post /v1/site/connectors/{id}/skills/{skillId}/review": {
    body: null,
    response: untyped("SiteConnectorSkillReviewOpened", obj({ ...reviewFields, fetched: bool })),
    responseDescription:
      "`fetched`: this open fetched the files (only the first open of a manifest does).",
    errors: ["404", "409", "422", "502", "503"],
  },
  "get /v1/site/connectors/{id}/skills/{skillId}/file": {
    query: {
      path: { type: "string", description: "The file's path in the skill." },
      version: {
        type: "string",
        enum: ["review", "approved"],
        description: "The reviewed manifest's file (default) or the approved version's.",
      },
    },
    requiredQuery: ["path"],
    response: untyped(
      "SiteConnectorSkillFile",
      obj({
        file: obj({
          path: str,
          sha256: str,
          size: int,
          "text?": str,
          "truncated?": bool,
          "binary?": { type: "boolean", const: true },
          "mimeType?": str,
        }),
      }),
    ),
    responseDescription:
      "A text file as JSON text (never served as its own type); a binary by size.",
    errors: ["404", "503"],
  },
  "post /v1/site/connectors/{id}/skills/{skillId}/approve": {
    body: named("ApproveSiteConnectorSkillBody", approveSkillSchema),
    response: untyped(
      "SiteConnectorSkillApproved",
      obj({
        approved: obj({ skillId: uuid, versionId: uuid, kaijuName: str, semver: str, first: bool }),
      }),
    ),
    errors: ["404", "409", "422", "503"],
  },
  "post /v1/site/connectors/{id}/skills/{skillId}/reject": {
    body: named("RejectSiteConnectorSkillBody", rejectSkillSchema),
    response: untyped(
      "SiteConnectorSkillRejected",
      obj({ rejected: { type: "boolean", const: true }, approvedKept: bool }),
    ),
    errors: ["404", "409"],
  },
};
