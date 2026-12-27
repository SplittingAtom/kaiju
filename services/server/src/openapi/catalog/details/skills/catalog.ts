import { addSchema, reassignSchema } from "../../../../routes/catalog-maintainers.js";
import { querySchema as catalogQuerySchema } from "../../../../routes/skill-catalog.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, nullable, num, obj, str, uuid } from "../../json.js";
import {
  anyObject,
  shown,
  nameRef,
  packageFile,
  catalogScorecard,
  formatQuery,
  ZIP_EXPORT,
} from "./shared.js";

const usageWindow = obj({ from: dateTime, to: dateTime });

// --- Catalog (`skills/catalog-browse.ts`) ---

const catalogCard = {
  id: uuid,
  name: str,
  summary: str,
  publisher: str,
  status: str,
  topics: arr(str),
  latest: obj({ versionId: uuid, semver: str, verdict: str, approvedAt: nullable(dateTime) }),
  score: nullable(obj({ passRate: nullable(num), lift: nullable(num), cases: nullable(num) })),
  teamsInstalled: shown,
  usage: obj({ members: shown, thumbsUp: shown }),
  state: obj({
    installed: nullable(obj({ semver: nullable(str), pinMode: str, access: str })),
    addedByMe: bool,
    myAdd: nullable(obj({ semver: str, pinMode: str })),
    blocked: bool,
  }),
};

const maintainer = obj({
  userId: uuid,
  name: str,
  email: str,
  deactivated: bool,
  addedAt: dateTime,
});

const CatalogSkillInstallRequested = untyped(
  "CatalogSkillInstallRequested",
  obj({ requested: { type: "boolean", const: true }, alreadyRequested: bool }),
);

const MaintainerList = untyped("CatalogSkillMaintainerList", obj({ maintainers: arr(maintainer) }));

export const catalogDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/skills/catalog": {
    query: catalogQuerySchema,
    response: untyped(
      "CatalogSkillPage",
      obj({
        skills: arr(obj(catalogCard)),
        tags: arr(str),
        membersMayAdd: bool,
        usageWindow,
      }),
    ),
  },

  "get /v1/skills/catalog/{skillId}": {
    response: untyped(
      "CatalogSkillDetail",
      obj({
        ...catalogCard,
        skillMd: nullable(str),
        files: arr(packageFile),
        versions: arr(
          obj({
            id: uuid,
            semver: str,
            state: str,
            approvedAt: nullable(dateTime),
            changelog: nullable(str),
            verdict: str,
          }),
        ),
        authoritativeScorecard: nullable(catalogScorecard),
        license: nullable(str),
        egress: arr(obj({ host: str, enabledHere: bool, inCeiling: bool })),
        packages: anyObject,
        maintainers: arr(str),
        agents: arr(nameRef),
        canRequestEgress: bool,
        membersMayAdd: bool,
        canBlock: bool,
        replacement: nullable(nameRef),
        canDeprecate: bool,
        usageWindow,
      }),
    ),
    errors: ["404"],
  },

  "get /v1/skills/catalog/{skillId}/maintainers": {
    teamScoped: false,
    response: MaintainerList,
    errors: ["404"],
  },

  "post /v1/skills/catalog/{skillId}/maintainers": {
    teamScoped: false,
    body: named("AddCatalogSkillMaintainerBody", addSchema),
    response: MaintainerList,
    errors: ["404", "409"],
  },

  "put /v1/skills/catalog/{skillId}/maintainers": {
    teamScoped: false,
    body: named("ReassignCatalogSkillMaintainersBody", reassignSchema),
    response: MaintainerList,
    errors: ["404", "409"],
  },

  "delete /v1/skills/catalog/{skillId}/maintainers/{userId}": {
    teamScoped: false,
    response: MaintainerList,
    errors: ["404", "409"],
  },

  "post /v1/skills/catalog/{skillId}/request": {
    body: null,
    status: 202,
    response: CatalogSkillInstallRequested,
    responseDescription: "Requested; the Team admins are emailed.",
    otherSuccess: {
      "200": {
        response: CatalogSkillInstallRequested,
        description: "Already requested (`alreadyRequested: true`); nobody is emailed again.",
      },
    },
    errors: ["404", "409", "429"],
  },

  "get /v1/skills/catalog/{skillId}/usage": {
    teamScoped: false,
    response: untyped(
      "CatalogSkillUsage",
      obj({
        totals: obj({
          teamsInstalled: shown,
          members: shown,
          runs: shown,
          thumbsUp: shown,
          optOuts: shown,
        }),
        /** Published versions, newest first, then "other". */
        versions: arr(str),
        perVersion: obj({
          teamsRunning: nullable(arr(shown)),
          members: nullable(arr(shown)),
          runs: nullable(arr(shown)),
          thumbsUp: nullable(arr(shown)),
        }),
        window: usageWindow,
        refreshedAt: dateTime,
      }),
    ),
    responseDescription:
      "The last 30 finished UTC days; any query parameter is refused (400). `perVersion` columns are null when withheld.",
    errors: ["404"],
  },

  "get /v1/skills/catalog/{skillId}/versions/{semver}/export": {
    query: formatQuery,
    requiredQuery: ["format"],
    produces: "application/zip",
    responseDescription: ZIP_EXPORT,
    errors: ["404", "413", "422", "429", "503"],
  },
};
