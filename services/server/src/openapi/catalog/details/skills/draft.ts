import {
  skillImportRequestSchema,
  triggerTestEstimateRequestSchema,
  triggerTestRequestSchema,
} from "@kaiju/protocol";
import {
  createSchema,
  forkSchema,
  copyConnectorSkillSchema,
  fromWorkspaceSchema,
  manifestChoiceSchema,
  patchSchema,
  saveSchema,
} from "../../../../routes/skill-drafts/shared.js";
import { TEMPLATE_IDS } from "../../../../skills/drafts/templates.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import {
  arr,
  bool,
  dateTime,
  int,
  nullable,
  num,
  obj,
  oneOfStrings,
  str,
  uuid,
} from "../../json.js";
import { SkillWithVersion, draft, manifestModelAnswer, verdict } from "./shared.js";

const draftFile = obj({
  path: str,
  size: int,
  kind: oneOfStrings("text", "binary"),
  updatedAt: dateTime,
});

const SkillDraftEnvelope = untyped("SkillDraftEnvelope", obj({ draft }));

const SkillDraftChange = untyped(
  "SkillDraftChange",
  obj({
    rev: int,
    "queued?": bool,
    /** A held change only: the earlier held edit of the same path it replaced, or null. */
    "replacedHeld?": nullable(obj({ authorUserId: uuid, queuedAt: dateTime })),
    draft,
  }),
);

/** A file change held during an agent's turn (KOBE-961, SB-10). */
const HELD = {
  "202": {
    response: SkillDraftChange,
    description:
      "An agent turn holds the draft: the change is held (`queued: true`, same revision) and applied on top when the turn ends.",
  },
};

const draftRevision = obj({
  rev: int,
  author: obj({ kind: oneOfStrings("member", "agent"), userId: uuid, name: nullable(str) }),
  runId: nullable(uuid),
  summary: str,
  at: dateTime,
  restoredFrom: nullable(int),
  squashed: int,
  files: arr(obj({ path: str, sha256: str })),
});

const SkillDraftRestored = untyped(
  "SkillDraftRestored",
  obj({ rev: int, restoredFrom: int, draft }),
);

/** `@kaiju/skill-scanner` Finding (its category and severity unions, as written there). */
const scanFinding = obj({
  category: oneOfStrings(
    "network",
    "pipe-to-shell",
    "package-install",
    "obfuscation",
    "secret",
    "file-type",
    "prose",
    "limit",
  ),
  file: str,
  line: int,
  excerpt: str,
  rule: str,
  severity: oneOfStrings("caution", "block"),
});

const TriggerTestEstimateAnswer = untyped(
  "SkillDraftTriggerTestEstimate",
  obj({
    rev: int,
    calls: int,
    prompts: int,
    promptsHash: str,
    model: str,
    costUsd: nullable(num),
  }),
);

export const draftDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/skills/drafts": {
    query: { cursor: { ...str, description: "`next` from the previous page." } },
    response: untyped("SkillDraftList", obj({ drafts: arr(draft), next: nullable(str) })),
  },

  "post /v1/skills/drafts": {
    body: named("CreateSkillDraftBody", createSchema),
    status: 201,
    response: SkillDraftEnvelope,
    errors: ["409", "413", "422"],
  },

  "delete /v1/skills/drafts/{id}": { status: 204, errors: ["404"] },

  "get /v1/skills/drafts/{id}": {
    response: untyped(
      "SkillDraftDetail",
      obj({ draft, files: arr(draftFile), "agentTurn?": bool }),
    ),
    responseDescription: "The draft and its files; the `ETag` header is the draft's revision.",
    errors: ["404"],
  },

  "patch /v1/skills/drafts/{id}": {
    body: named("PatchSkillDraftBody", patchSchema),
    response: SkillDraftEnvelope,
    responseDescription: "Under `If-Match: <rev>`; a stale revision is 409 with who changed it.",
    errors: ["404", "409", "428"],
  },

  "get /v1/skills/drafts/{id}/bump": {
    query: { destination: oneOfStrings("team", "personal") },
    requiredQuery: ["destination"],
    response: untyped(
      "SkillDraftBump",
      obj({
        rev: int,
        latest: nullable(obj({ skillId: uuid, semver: str })),
        kind: nullable(oneOfStrings("major", "minor", "patch")),
        suggested: nullable(str),
        reasons: arr(str),
      }),
    ),
    errors: ["404", "429", "503"],
  },

  "get /v1/skills/drafts/{id}/changes": {
    query: { team: uuid },
    requiredQuery: ["team"],
    produces: "text/event-stream",
    responseDescription:
      "`skill_draft.state`, then `skill_draft.changed` on each new revision, held edit or agent turn; `gone: true` ends it.",
    errors: ["400", "404", "409", "429"],
  },

  "get /v1/skills/drafts/{id}/revisions": {
    response: untyped(
      "SkillDraftRevisions",
      obj({
        draft,
        agentTurn: bool,
        revisions: arr(draftRevision),
        queued: arr(
          obj({
            path: str,
            deleted: bool,
            author: obj({ userId: uuid, name: nullable(str) }),
            queuedAt: dateTime,
          }),
        ),
      }),
    ),
    responseDescription: "The kept revisions, newest first (the last 100; older ones squashed).",
    errors: ["404"],
  },

  "get /v1/skills/drafts/{id}/revisions/{rev}/files/{path}": {
    produces: "application/octet-stream",
    responseDescription: "The file's bytes at that revision, typed as the current file read.",
    errors: ["404"],
  },

  "post /v1/skills/drafts/{id}/revisions/{rev}/restore": {
    body: null,
    response: SkillDraftRestored,
    responseDescription: "Under `If-Match: <rev>`; a new revision with that revision's files.",
    errors: ["404", "409", "428", "429"],
  },

  "post /v1/skills/drafts/{id}/undo": {
    body: null,
    response: SkillDraftRestored,
    responseDescription:
      "Under `If-Match: <rev>`; back one step (repeated Undos walk back). 409 `nothing_to_undo` or `agent_turn`.",
    errors: ["404", "409", "428", "429"],
  },

  "delete /v1/skills/drafts/{id}/files/{path}": {
    response: SkillDraftChange,
    otherSuccess: HELD,
    responseDescription: "Under `If-Match: <rev>`; the new revision.",
    errors: ["404", "409", "428", "429"],
  },

  "get /v1/skills/drafts/{id}/files/{path}": {
    produces: "application/octet-stream",
    responseDescription:
      "The file's bytes: `text/plain; charset=utf-8` for a text file, `application/octet-stream` otherwise.",
    errors: ["404"],
  },

  "put /v1/skills/drafts/{id}/files/{path}": {
    body: null,
    rawBody: ["application/octet-stream"],
    response: SkillDraftChange,
    otherSuccess: HELD,
    responseDescription: "The file's raw bytes, under `If-Match: <rev>`; the new revision.",
    errors: ["404", "409", "413", "422", "428", "429"],
  },

  "post /v1/skills/drafts/{id}/manifest": {
    body: named("SkillDraftManifestBody", manifestChoiceSchema),
    bodyOptional: true,
    status: 201,
    response: untyped(
      "SkillDraftManifestCreated",
      obj({ rev: int, draft, ...manifestModelAnswer }),
    ),
    responseDescription: "Under `If-Match: <rev>`. The version number inside is a placeholder.",
    errors: ["404", "409", "413", "422", "428", "429", "502", "503"],
  },

  "post /v1/skills/drafts/{id}/trigger-test/estimate": {
    body: named("SkillDraftTriggerTestEstimateBody", triggerTestEstimateRequestSchema),
    response: TriggerTestEstimateAnswer,
    responseDescription:
      "Nothing is stored. Send the result back as `estimated` with the same prompts to run it.",
    errors: ["400", "404", "422", "503"],
  },

  "post /v1/skills/drafts/{id}/trigger-test": {
    body: named("SkillDraftTriggerTestBody", triggerTestRequestSchema),
    response: untyped(
      "SkillDraftTriggerTest",
      obj({
        rev: int,
        model: str,
        generated: bool,
        results: arr(obj({ prompt: str, shouldTrigger: bool, triggers: bool, reason: str })),
      }),
    ),
    responseDescription:
      "409 `estimate_stale` (with `estimate`) when the draft, the prompts or the model moved on since the estimate.",
    errors: ["400", "404", "409", "413", "422", "429", "502", "503"],
  },

  "get /v1/skills/drafts/{id}/scan": {
    response: untyped(
      "SkillDraftScan",
      obj({
        rev: int,
        verdict,
        findings: arr(scanFinding),
        scripts: arr(str),
        skipped: arr(str),
        ruleSetVersion: str,
      }),
    ),
    errors: ["404", "422", "429", "503"],
  },

  "post /v1/skills/drafts/{id}/versions": {
    body: named("SaveSkillDraftVersionBody", saveSchema),
    status: 201,
    response: SkillWithVersion,
    responseDescription:
      "Under `If-Match: <rev>` (the revision the author saw). A team version starts pending review.",
    errors: ["404", "409", "413", "428", "429", "503"],
  },

  "post /v1/skills/drafts/fork": {
    body: named("ForkSkillDraftBody", forkSchema),
    status: 201,
    response: SkillDraftEnvelope,
    errors: ["404", "409", "413", "422", "429", "503"],
  },

  "post /v1/skills/drafts/copy-connector-skill": {
    body: named("CopyConnectorSkillBody", copyConnectorSkillSchema),
    status: 201,
    response: SkillDraftEnvelope,
    errors: ["403", "404", "409", "422", "429", "503"],
  },

  "post /v1/skills/drafts/from-workspace": {
    body: named("SkillDraftFromWorkspaceBody", fromWorkspaceSchema),
    status: 201,
    response: SkillDraftEnvelope,
    responseDescription: "A new draft.",
    otherSuccess: {
      "200": {
        response: untyped(
          "SkillDraftFromWorkspace",
          obj({ draft, created: { type: "boolean", const: false } }),
        ),
        description: "The folder was saved into the existing draft it saves into.",
      },
    },
    errors: ["404", "409", "413", "422", "429", "503"],
  },

  "post /v1/skills/drafts/import": {
    body: named("SkillImportRequest", skillImportRequestSchema),
    status: 201,
    response: SkillDraftEnvelope,
    errors: ["409", "413", "422", "429", "503"],
  },

  "get /v1/skills/drafts/saves": {
    query: { threadId: { ...uuid, description: "The conversation." } },
    requiredQuery: ["threadId"],
    response: untyped(
      "SkillDraftSaveList",
      obj({
        saves: arr(
          obj({
            toolCallId: str,
            draftId: uuid,
            name: str,
            created: bool,
            "newBecause?": oneOfStrings("shared", "edited"),
          }),
        ),
      }),
    ),
    errors: ["404"],
  },

  "get /v1/skills/drafts/templates": {
    response: untyped(
      "SkillDraftTemplateList",
      obj({ templates: arr(obj({ id: oneOfStrings(...TEMPLATE_IDS), title: str, summary: str })) }),
    ),
  },

  "post /v1/skills/drafts/upload": {
    body: null,
    rawBody: ["application/zip", "text/markdown", "application/octet-stream"],
    query: { kind: oneOfStrings("zip", "skill_md") },
    requiredQuery: ["kind"],
    status: 201,
    response: SkillDraftEnvelope,
    responseDescription: "The bytes are read as `kind` says, whatever the content type.",
    errors: ["409", "413", "422", "429"],
  },
};
