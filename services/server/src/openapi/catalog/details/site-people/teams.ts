import {
  deletionApproveSchema,
  deletionCancelSchema,
  deletionRequestSchema,
} from "../../../../routes/site-team-deletion.js";
import {
  addMembersSchema,
  createTeamSchema,
  memberRoleSchema,
  renameTeamSchema,
} from "../../../../teams/schemas.js";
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
import { teamRole, teamSummary } from "./shared.js";

const SiteTeam = untyped("SiteTeamResponse", obj({ team: teamSummary }));

/** A Workspace's deletion (KOBE-790, `routes/site-team-deletion.ts`). */
const person = nullable(obj({ id: uuid, name: nullable(str) }));

const workspaceDeletion = obj({
  teamId: uuid,
  slug: str,
  name: str,
  state: oneOfStrings("active", "pending_deletion", "deleting", "deleted"),
  rule: oneOfStrings("two_admins", "owner_only"),
  blockers: arr(oneOfStrings("registry_team", "last_workspace", "legal_hold")),
  summary: {
    ...nullable(
      obj({
        members: int,
        leftWithoutWorkspace: arr(obj({ id: uuid, name: str, email: str })),
        threads: int,
        projects: int,
        files: int,
        bytes: int,
        agents: int,
        skills: int,
        schedules: int,
        connectors: int,
      }),
    ),
    description:
      "What the Workspace holds and the members in no other active Workspace (their accounts stay active); null once deleting.",
  },
  grace: obj({
    days: int,
    seconds: num,
    endsAt: {
      ...dateTime,
      description: "When the grace period ends: if approved now, or the stored date once approved.",
    },
  }),
  request: nullable(
    obj({ requestedBy: person, requestedAt: dateTime, reason: str, requesterMayAct: bool }),
  ),
  approval: nullable(
    obj({
      requestedBy: person,
      requestedAt: dateTime,
      reason: str,
      approvedBy: person,
      approvedAt: dateTime,
      selfApproved: bool,
      deleteAfter: dateTime,
      confirmedBy: person,
      confirmedAt: nullable(dateTime),
      confirmationNeeded: bool,
    }),
  ),
  progress: nullable(
    obj({
      startedAt: nullable(dateTime),
      step: str,
      waiting: nullable(str),
      halted: nullable(oneOfStrings("legal_hold", "failed")),
      haltedAt: nullable(dateTime),
      failures: int,
      nextAttemptAt: nullable(dateTime),
      lastError: nullable(obj({ step: str, message: str, at: dateTime })),
      /** Rows deleted per step. */
      rows: { type: "object", additionalProperties: int },
      /** What the site-level settlement withdrew, revoked and cleared (KOBE-796). */
      settlement: nullable(
        obj({
          proposalsWithdrawn: int,
          proposalsKept: int,
          submissionsWithdrawn: int,
          grantsRevoked: int,
          grantsLeftToLapse: int,
          mappingsDeleted: int,
          pointersCleared: int,
        }),
      ),
      /** The nothing-left check that failed last (KOBE-796): `table:<name>`, `objects`, ... */
      verification: nullable(obj({ failedCheck: str, attempts: int, at: dateTime })),
    }),
  ),
  /** A deleted Workspace's tombstone (KOBE-796): when, and the totals it keeps. */
  tombstone: nullable(
    obj({
      deletedAt: dateTime,
      summary: nullable({ type: "object", additionalProperties: true }),
    }),
  ),
  actions: obj({
    request: bool,
    approve: bool,
    deny: bool,
    withdraw: bool,
    cancel: bool,
    confirm: bool,
  }),
});

const WorkspaceDeletion = untyped(
  "WorkspaceDeletionResponse",
  obj({ deletion: workspaceDeletion }),
);

const DELETION_ERRORS =
  "403 `not_allowed`: the approval rule refuses you; 409 `refused` (Registry team, last workspace, grace period), `legal_hold`, `busy` (try again); 400 `slug_mismatch`.";

const teamMember = obj({
  userId: uuid,
  name: str,
  email: str,
  role: teamRole,
  joinedAt: dateTime,
  addedVia: nullable(oneOfStrings("skill_reviewer_grant", "idp", "site_admin")),
  deactivated: bool,
  managedBy: nullable(obj({ providerId: uuid, providerName: str })),
});

export const teamsDetails: Readonly<Record<string, CatalogDetail>> = {
  // Teams and members
  "get /v1/site/teams": {
    response: untyped(
      "SiteTeamList",
      obj({
        teams: arr(
          obj({
            id: uuid,
            slug: str,
            name: str,
            createdAt: dateTime,
            state: oneOfStrings("active", "pending_deletion", "deleting", "deleted"),
            deletionRequested: bool,
            deleteAfter: nullable(dateTime),
            deletedAt: nullable(dateTime),
            deletionStep: nullable(str),
          }),
        ),
      }),
    ),
  },

  "post /v1/site/teams": {
    body: named("CreateSiteTeamBody", createTeamSchema),
    status: 201,
    response: SiteTeam,
    errors: ["404", "409"],
  },

  "patch /v1/site/teams/{teamId}": {
    body: named("RenameSiteTeamBody", renameTeamSchema),
    response: SiteTeam,
    errors: ["404"],
  },

  "get /v1/site/teams/{teamId}/candidates": {
    query: { q: { type: "string", description: "Name or email to search for (up to 200 chars)." } },
    response: untyped(
      "SiteTeamCandidateList",
      obj({ candidates: arr(obj({ userId: uuid, name: str, email: str })) }),
    ),
    responseDescription: "Active, verified users not yet in the team (never the caller).",
    errors: ["404"],
  },

  "get /v1/site/teams/{teamId}/deletion": {
    response: WorkspaceDeletion,
    errors: ["404"],
  },

  "post /v1/site/teams/{teamId}/deletion": {
    body: named("RequestWorkspaceDeletionBody", deletionRequestSchema),
    status: 201,
    response: WorkspaceDeletion,
    responseDescription: DELETION_ERRORS,
    errors: ["400", "403", "404", "409"],
  },

  "post /v1/site/teams/{teamId}/deletion/approve": {
    body: named("ApproveWorkspaceDeletionBody", deletionApproveSchema),
    response: untyped(
      "WorkspaceDeletionApproved",
      obj({
        deletion: workspaceDeletion,
        effects: obj({
          done: obj({}),
          failed: arr(str),
          sandboxesLeft: int,
          stopped: bool,
        }),
      }),
    ),
    responseDescription: `What each stop did (\`effects.done\`, counts) and which failed (retried by the notices job). ${DELETION_ERRORS}`,
    errors: ["400", "403", "404", "409"],
  },

  "post /v1/site/teams/{teamId}/deletion/deny": {
    body: null,
    response: WorkspaceDeletion,
    errors: ["403", "404", "409"],
  },

  "post /v1/site/teams/{teamId}/deletion/withdraw": {
    body: null,
    response: WorkspaceDeletion,
    errors: ["403", "404", "409"],
  },

  "post /v1/site/teams/{teamId}/deletion/confirm": {
    body: null,
    response: WorkspaceDeletion,
    responseDescription: DELETION_ERRORS,
    errors: ["403", "404", "409"],
  },

  "post /v1/site/teams/{teamId}/deletion/cancel": {
    body: named("CancelWorkspaceDeletionBody", deletionCancelSchema),
    response: untyped(
      "WorkspaceDeletionCancelled",
      obj({
        deletion: workspaceDeletion,
        effects: obj({ schedulesResumed: int, noticesRemoved: int, failed: arr(str) }),
      }),
    ),
    errors: ["400", "403", "404", "409"],
  },

  "get /v1/site/teams/{teamId}/members": {
    response: untyped("SiteTeamMemberList", obj({ members: arr(teamMember) })),
    errors: ["404"],
  },

  "post /v1/site/teams/{teamId}/members": {
    body: named("AddSiteTeamMembersBody", addMembersSchema),
    status: 201,
    response: untyped(
      "SiteTeamMembersAdded",
      obj({ added: arr(obj({ userId: uuid, role: teamRole })) }),
    ),
    responseDescription: "Added; a refusal names the `userId` it is about.",
    errors: ["404", "409"],
  },

  "delete /v1/site/teams/{teamId}/members/{userId}": {
    query: {
      expectedRole: {
        ...teamRole,
        description: "Refuse with 409 `changed_since_approval` unless the role is still this one.",
      },
    },
    status: 204,
    errors: ["404", "409"],
  },

  "patch /v1/site/teams/{teamId}/members/{userId}": {
    body: named("SiteTeamMemberRoleBody", memberRoleSchema),
    response: untyped("SiteTeamMemberRole", obj({ userId: uuid, role: teamRole })),
    errors: ["404", "409"],
  },

  "post /v1/site/teams/{teamId}/members/{userId}/take-over": {
    body: null,
    response: untyped(
      "SiteTeamMemberTakenOver",
      obj({ userId: uuid, managedBy: { type: "null" } }),
    ),
    errors: ["404", "409"],
  },
};
