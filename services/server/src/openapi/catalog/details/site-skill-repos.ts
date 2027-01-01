import {
  SKILL_REPO_ENTRY_STATES,
  SKILL_REPO_ERRORS,
  SKILL_REPO_KINDS,
  SKILL_REPO_PROBLEMS,
  SKILL_REPO_UPDATE_OUTCOMES,
  skillRepoUpdateSchema,
  updateFromRepoSchema,
} from "@kaiju/protocol";
import { named, untyped, type CatalogDetail } from "../build.js";
import { arr, bool, nullable, obj, oneOfStrings, str, uuid } from "../json.js";
import { fileDiff, packageDiffFields, rawFile } from "./site-skills-json.js";

/** Request and response schemas of the Skills Repos (`routes/site-skill-repos.ts`, KOBE-1188). */

const entry = obj({
  id: uuid,
  name: { type: "string", description: "The skill's directory in the repository." },
  state: oneOfStrings(...SKILL_REPO_ENTRY_STATES),
  problem: nullable(obj({ code: oneOfStrings(...SKILL_REPO_PROBLEMS), message: str })),
  semver: nullable(str),
  installedSemver: nullable(str),
  editedHere: bool,
  catalogSkillId: nullable(uuid),
  summary: nullable(str),
  changelog: nullable(str),
  verdict: nullable(oneOfStrings("pass", "caution", "block")),
  packageHash: nullable(str),
});

const repo = obj({
  id: uuid,
  kind: oneOfStrings(...SKILL_REPO_KINDS),
  tag: nullable(obj({ id: uuid, name: str })),
  url: str,
  branch: str,
  folder: str,
  enabled: bool,
  token: {
    ...nullable(obj({ username: str, hint: str })),
    description: "Whether a token is stored, with a masked hint; never the token.",
  },
  host: obj({ name: str, inCeiling: bool }),
  checking: bool,
  lastCheckedAt: nullable(str),
  commit: nullable(str),
  error: nullable(obj({ code: oneOfStrings(...SKILL_REPO_ERRORS), message: str })),
  skills: arr(entry),
});

const SkillRepoAnswer = untyped("SkillRepoAnswer", obj({ repo }));

export const siteSkillReposDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/skill-repos": {
    response: untyped("SkillRepoList", obj({ available: bool, repos: arr(repo) })),
  },
  "patch /v1/site/skill-repos/{id}": {
    body: named("SkillRepoUpdate", skillRepoUpdateSchema),
    response: SkillRepoAnswer,
    errors: ["404", "409"],
  },
  "get /v1/site/skill-repos/{id}/skills/{skill}/diff": {
    query: { path: { type: "string", description: "Diff only this file." } },
    response: untyped("SkillRepoSkillDiff", {
      anyOf: [
        obj({ against: nullable(obj({ id: uuid, semver: str })), ...packageDiffFields }),
        { ...fileDiff, description: "One file's diff, when `path` is given." },
      ],
    }),
    errors: ["404", "409", "503"],
  },
  "get /v1/site/skill-repos/{id}/skills/{skill}/file": {
    query: { path: { type: "string", description: "The file's path in the package." } },
    requiredQuery: ["path"],
    response: untyped("SkillRepoRawFile", rawFile),
    errors: ["404", "409", "503"],
  },
  "post /v1/site/skill-repos/{id}/update": {
    body: named("UpdateFromRepo", updateFromRepoSchema),
    response: untyped(
      "UpdateFromRepoAnswer",
      obj({
        results: arr(
          obj({
            id: uuid,
            name: nullable(str),
            semver: nullable(str),
            outcome: oneOfStrings(...SKILL_REPO_UPDATE_OUTCOMES),
            message: str,
          }),
        ),
        repo,
      }),
    ),
    errors: ["404", "409", "503"],
  },
  "post /v1/site/skill-repos/{id}/check": {
    body: null,
    status: 202,
    response: SkillRepoAnswer,
    errors: ["404", "409"],
  },
};
