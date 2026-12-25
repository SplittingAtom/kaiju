import { z } from "zod";
import { agentMemorySettingSchema } from "@kaiju/protocol";
import {
  agentMemoryBodySchema,
  publishBodySchema,
  rollbackSchema,
} from "../../../../agents/schemas.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { agentDefinitionShape, agentDetail, agentFrontmatter } from ".././agent-shapes.js";

export // -------------------------------------------------------------------------------------- Agents

const AgentDraftBody = named(
  "AgentDraftBody",
  // KOBE-1030: `memory` sets the draft's memory setting (null: as the current version).
  z.strictObject({
    ...agentDefinitionShape,
    memory: agentMemorySettingSchema.nullable().optional(),
  }),
);

export const AgentMemoryBody = named("AgentMemoryBody", agentMemoryBodySchema);

export const AgentRollbackBody = named("AgentRollbackBody", rollbackSchema);

export const AgentPublishBody = named("AgentPublishBody", publishBodySchema);

export /** Publish… (KOBE-1033, Agent builder 5.9): reach, change summary and the Orbit decision. */
const AgentPublishPlan = untyped(
  "AgentPublishPlan",
  obj({
    nextVersion: int,
    replaces: nullable(int),
    draftRevision: int,
    reach: obj({}),
    changes: obj({}),
    orbit: obj({}),
    canOverride: bool,
  }),
);

export const PUBLISH_GATE_NOTE =
  "KOBE-1033: a version that widens power or reaches a team or the site needs a fresh Orbit run " +
  "at or above the Site minimum (202 starts it; 422 `orbit_below_minimum` lists the failing " +
  "cases of a fresh result below it). Body: `override.reason` (Site admins: publish anyway), " +
  "`rerun`, `orbitTeamId` (gallery: the Workspace to run Orbit in). 403 " +
  "`member_session_required` for an agent caller. KOBE-1038 (AB-20): a request that would start " +
  "an Orbit run needs `confirmOrbit: true` (the member saw the estimate in Publish…'s " +
  "`orbit.estimate`); without it 409 `orbit_confirm_required` with `estimate`, and 409 " +
  "`budget_exhausted` / `budget_would_exceed` when the member's budget here refuses it.";

export // Agent builder (KOBE-1030, AGB-1): draft revisions, held changes, Undo and the live stream.
const agentDraftRevision = obj({
  rev: int,
  author: obj({ kind: oneOfStrings("member", "agent"), userId: uuid, name: nullable(str) }),
  runId: nullable(uuid),
  summary: str,
  fields: arr(str),
  at: dateTime,
  restoredFrom: nullable(int),
  squashed: int,
});

export const agentDraftHeld = obj({
  field: str,
  kind: oneOfStrings("queued", "widening"),
  value: {},
  removed: bool,
  author: obj({ userId: uuid, name: nullable(str) }),
  runId: nullable(uuid),
  classification: nullable(
    obj({ direction: str, added: arr(str), removed: arr(str), "granted?": arr(str) }),
  ),
  at: dateTime,
});

export const AgentDraftRevisions = untyped(
  "AgentDraftRevisions",
  obj({
    agent: agentDetail,
    agentTurn: bool,
    revisions: arr(agentDraftRevision),
    held: arr(agentDraftHeld),
  }),
);

export const AgentDraftRevisionState = untyped(
  "AgentDraftRevisionState",
  obj({ rev: int, frontmatter: agentFrontmatter, prompt: str, memory: nullable(str) }),
);

export const AgentDraftRestored = untyped(
  "AgentDraftRestored",
  obj({ restoredFrom: int, agent: agentDetail }),
);

export const AgentDraftDecided = untyped("AgentDraftDecided", obj({ agent: agentDetail }));

export const AgentDraftHeldSave = untyped(
  "AgentDraftHeldSave",
  obj({ agent: agentDetail, held: arr(str), agentTurn: bool }),
);

export const DRAFT_HELD_SAVE = {
  "202": {
    response: AgentDraftHeldSave,
    description: "An agent turn holds the draft: the changed fields are held and applied after it.",
  },
} as const;

export /** The Agent builder's draft routes, the same under `/v1/agents` and the gallery console. */
function agentDraftDetails(prefix: string, team: boolean): Record<string, CatalogDetail> {
  return {
    [`get ${prefix}/{id}/draft/revisions`]: {
      response: AgentDraftRevisions,
      responseDescription:
        "The kept revisions, newest first (the last 100; older ones squashed), and the held changes.",
      errors: ["404"],
    },
    [`get ${prefix}/{id}/draft/revisions/{rev}`]: {
      response: AgentDraftRevisionState,
      responseDescription: "The draft as that revision holds it.",
      errors: ["404"],
    },
    [`post ${prefix}/{id}/draft/revisions/{rev}/restore`]: {
      body: null,
      response: AgentDraftRestored,
      responseDescription: "Under `If-Match`; a new member revision with that revision's state.",
      errors: ["403", "404", "409", "428"],
    },
    [`post ${prefix}/{id}/draft/undo`]: {
      body: null,
      response: AgentDraftRestored,
      responseDescription:
        "Under `If-Match`; back one step. 409 `nothing_to_undo`, `agent_turn` or `stale_revision` (with the current draft).",
      errors: ["403", "404", "409", "428"],
    },
    [`post ${prefix}/{id}/draft/held/{setting}/confirm`]: {
      body: null,
      response: AgentDraftDecided,
      responseDescription:
        "Applied as a member revision. 403 `member_session_required` for an agent caller, `admin_required` on a Dangerous agent.",
      errors: ["400", "403", "404", "409"],
    },
    [`post ${prefix}/{id}/draft/held/{setting}/dismiss`]: {
      body: null,
      response: AgentDraftDecided,
      responseDescription: "The pending change dropped; the draft unchanged.",
      errors: ["403", "404"],
    },
    [`get ${prefix}/{id}/draft/changes`]: {
      ...(team ? { query: { team: uuid }, requiredQuery: ["team"] } : {}),
      produces: "text/event-stream",
      responseDescription:
        "`agent_draft.state`, then `agent_draft.changed` on each new revision, held change or agent turn; `gone: true` ends it.",
      errors: team ? ["400", "404", "409", "429"] : ["404", "429"],
    },
  };
}

export const PUBLISH_ERRORS = ["404", "409", "429"] as const;

export /**
 * Draft saves and publishes need `If-Match` with the agent's ETag (428 without; a stale publish
 * is 412, a stale draft save 409 `stale_revision` with the current draft, KOBE-1030).
 */
const IF_MATCH = ["412", "428"] as const;

export const DRAFT_MEDIA = ["text/markdown", "text/x-markdown", "text/plain"];
