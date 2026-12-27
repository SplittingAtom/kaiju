import { TEAM_ROLES } from "@kaiju/db";
import { TEAM_PERMISSIONS } from "../../../../authz/permissions.js";
import { memberRoleSchema } from "../../../../teams/schemas.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";

/**
 * Request and response schemas of the Team catalog area, first half (KOBE-771): the team and its
 * members, MCP Apps, audit, break-glass, budgets, connectors and egress. Bodies are the zod schemas
 * the routes validate with; `untyped(...)` marks answers the routes build without a schema (the
 * fields read from the handler and the store function it calls). The rest of the area is in
 * `team-admin.ts`.
 */

const role = oneOfStrings(...TEAM_ROLES);

// --- Team and members -------------------------------------------------------------------------

const TeamOverview = untyped(
  "TeamOverview",
  obj({
    team: obj({
      id: uuid,
      slug: str,
      name: str,
      state: oneOfStrings("active", "pending_deletion"),
      deleteAfter: nullable(dateTime),
    }),
    role,
    memorySteward: bool,
    permissions: arr(oneOfStrings(...Object.keys(TEAM_PERMISSIONS))),
  }),
);

const teamMember = obj({
  userId: uuid,
  name: str,
  email: str,
  role,
  joinedAt: dateTime,
  addedVia: nullable(oneOfStrings("skill_reviewer_grant", "idp", "site_admin")),
  deactivated: bool,
  managedBy: nullable(obj({ providerId: uuid, providerName: str })),
});

const expectedRoleQuery = {
  expectedRole: {
    type: "string",
    enum: [...TEAM_ROLES],
    description: "Act only while the role is still this one (else 409 `changed_since_approval`).",
  },
};

export const membersDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team": { response: TeamOverview },

  "get /v1/team/members": {
    response: untyped("TeamMemberList", obj({ members: arr(teamMember) })),
  },

  "patch /v1/team/members/{userId}": {
    body: named("ChangeTeamMemberRoleBody", memberRoleSchema),
    response: untyped("TeamMemberRoleChanged", obj({ userId: uuid, role })),
    errors: ["404", "409"],
  },

  "delete /v1/team/members/{userId}": {
    query: expectedRoleQuery,
    status: 204,
    errors: ["404", "409"],
  },

  "post /v1/team/members/{userId}/take-over": {
    body: null,
    response: untyped("TeamMemberTakenOver", obj({ userId: uuid, managedBy: { type: "null" } })),
    responseDescription: "The membership is the team's own now (403 `cannot_take_over_self`).",
    errors: ["404", "409"],
  },

  "get /v1/team/sso-mappings": {
    response: untyped(
      "TeamSsoMappingList",
      obj({
        mappings: arr(
          obj({ id: uuid, providerId: uuid, providerName: str, claimValue: str, role }),
        ),
      }),
    ),
    responseDescription: "The mappings; 404 while single sign-on is switched off on the site.",
    errors: ["404"],
  },
};
