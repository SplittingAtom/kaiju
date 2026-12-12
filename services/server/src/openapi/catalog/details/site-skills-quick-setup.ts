import { batchSchema } from "../../../skills/quick-setup/types.js";
import { named, untyped, type CatalogDetail } from "../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../json.js";

/**
 * Skills QuickSetup's operations of "Site: skills" (KOBE-993, `routes/site-skill-quick-setup.ts`):
 * answers read from `skills/quick-setup/` (`mode.ts`, `columns.ts`, `evaluate.ts`, `apply.ts`).
 */

const column = oneOfStrings("catalog", "team", "mine");
const verdict = nullable(oneOfStrings("pass", "caution", "block"));
const access = oneOfStrings("required", "default_on", "available", "hidden");
const ref = obj({
  kind: oneOfStrings("catalog", "team_install", "team_skill", "personal"),
  skillId: uuid,
});
const manifestFields = obj({ summary: str, version: str, license: str, changelog: str });

const tile = obj({
  ref,
  name: str,
  description: str,
  semver: nullable(str),
  verdict,
  access: nullable(access),
  pinMode: nullable(oneOfStrings("pinned", "within_major", "latest")),
  hasManifest: bool,
  state: nullable(oneOfStrings("active", "deprecated", "pending_review")),
});

const Batch = named("QuickSetupBatch", batchSchema);

export const siteSkillsQuickSetupDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/site/skills/quick-setup/status": {
    response: untyped("QuickSetupStatus", obj({ on: bool, until: nullable(dateTime) })),
  },
  "get /v1/site/skills/quick-setup/teams": {
    response: untyped(
      "QuickSetupTeams",
      obj({ teams: arr(obj({ id: uuid, name: str, slug: str, member: bool })) }),
    ),
    errors: ["409"],
  },
  "get /v1/site/skills/quick-setup/columns": {
    query: { teamId: uuid },
    response: untyped(
      "QuickSetupColumns",
      obj({ catalog: arr(tile), team: nullable(arr(tile)), mine: arr(tile) }),
    ),
    responseDescription: "`team` is null without `teamId`.",
    errors: ["404", "409"],
  },
  "post /v1/site/skills/quick-setup/preview": {
    body: Batch,
    response: untyped(
      "QuickSetupPreview",
      obj({
        changes: arr(
          obj({
            id: str,
            op: oneOfStrings("add", "move", "remove"),
            name: str,
            from: column,
            to: nullable(column),
            verdict,
            findings: arr(
              obj({
                severity: oneOfStrings("caution", "block"),
                rule: str,
                file: str,
                line: nullable(int),
                message: str,
              }),
            ),
            findingsDigest: nullable(str),
            manifest: nullable(obj({ generated: bool, fields: manifestFields })),
            refusal: nullable(obj({ code: str, message: str })),
          }),
        ),
      }),
    ),
    errors: ["404", "409", "503"],
  },
  "post /v1/site/skills/quick-setup/apply": {
    body: Batch,
    response: untyped(
      "QuickSetupResults",
      obj({ results: arr(obj({ id: str, ok: bool, code: str, message: str })) }),
    ),
    responseDescription:
      "One result per change, in order; a refused change leaves the others applied.",
    errors: ["409", "503"],
  },
};
