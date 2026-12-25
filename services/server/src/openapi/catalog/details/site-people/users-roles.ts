import { SITE_GRANTS } from "@kaiju/protocol";
import { inviteSchema } from "../../../../routes/site-invites.js";
import { expectedStateSchema, purgeBodySchema } from "../../../../routes/site-users.js";
import { siteRoleChangeSchema, transferOwnershipSchema } from "../../../../teams/schemas.js";
import { named, untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";
import { teamSummary } from "./shared.js";

const incompleteSteps = {
  ...arr(str),
  description: "Offboarding steps that did not finish (retried later).",
};

const invitation = obj({ id: uuid, email: str, expiresAt: dateTime });

const SiteInviteSent = untyped("SiteInvitationSent", obj({ invitation, emailSent: bool }));

export const usersRolesDetails: Readonly<Record<string, CatalogDetail>> = {
  // Users
  "get /v1/site/users": {
    response: untyped(
      "SiteUserList",
      obj({
        users: arr(
          obj({
            id: uuid,
            name: str,
            email: str,
            siteRole: oneOfStrings("owner", "admin", "user"),
            twoFactorEnabled: bool,
            deactivatedAt: nullable(dateTime),
            createdAt: dateTime,
          }),
        ),
      }),
    ),
  },

  "get /v1/site/users/sign-in-protection": {
    response: untyped(
      "SiteSignInProtection",
      obj({
        throttled: {
          ...arr(obj({ userId: uuid, until: dateTime })),
          description:
            "Accounts past 10 failed sign-in attempts in 15 minutes: one attempt a minute until `until`.",
        },
        unknownClientIp: {
          ...nullable(obj({ since: dateTime })),
          description:
            "Since when (in the last day) requests arrived without a client IP Kaiju can trust; null when none did.",
        },
      }),
    ),
  },

  "post /v1/site/users/{userId}/deactivate": {
    body: named("SiteUserExpectedStateBody", expectedStateSchema),
    bodyOptional: true,
    response: untyped(
      "SiteUserDeactivated",
      obj({
        userId: uuid,
        deactivated: { type: "boolean", enum: [true] },
        teamsWithoutActiveAdmin: {
          ...arr(teamSummary),
          description: "Teams whose only active team admin this was.",
        },
        incompleteSteps,
      }),
    ),
    errors: ["404", "409"],
  },

  "post /v1/site/users/{userId}/portable-memory/purge": {
    body: named("PurgePortableMemoryBody", purgeBodySchema),
    response: untyped(
      "PortableMemoryPurged",
      obj({
        userId: uuid,
        purged: int,
        kept: int,
        remaining: { ...bool, description: "More to purge: call again to continue." },
      }),
    ),
    errors: ["404", "409", "503"],
  },

  "post /v1/site/users/{userId}/reactivate": {
    body: named("SiteUserExpectedStateBody", expectedStateSchema),
    bodyOptional: true,
    response: untyped(
      "SiteUserReactivated",
      obj({ userId: uuid, deactivated: { type: "boolean", enum: [false] }, incompleteSteps }),
    ),
    errors: ["404", "409"],
  },

  // Invitations
  "get /v1/site/invites": {
    response: untyped(
      "SiteInvitationList",
      obj({
        invitations: arr(
          obj({
            id: uuid,
            email: str,
            invitedBy: obj({ id: uuid, name: str }),
            createdAt: dateTime,
            expiresAt: dateTime,
            status: oneOfStrings("pending", "expired"),
          }),
        ),
      }),
    ),
  },

  "post /v1/site/invites": {
    body: named("SiteInviteBody", inviteSchema),
    status: 201,
    response: SiteInviteSent,
    errors: ["409", "429"],
  },

  "delete /v1/site/invites/{id}": {
    query: {
      expectedEmail: {
        type: "string",
        format: "email",
        description: "Revoke only while the invitation is still for this address (else 409).",
      },
    },
    status: 204,
    errors: ["404", "409"],
  },

  "post /v1/site/invites/{id}/resend": {
    body: null,
    response: SiteInviteSent,
    errors: ["404", "429"],
  },

  // Site roles and grants
  "get /v1/site/roles": {
    response: untyped(
      "SiteRoleList",
      obj({
        roles: arr(
          obj({ userId: uuid, name: str, email: str, role: oneOfStrings("owner", "admin") }),
        ),
      }),
    ),
  },

  "put /v1/site/roles/{userId}": {
    body: named("SiteRoleChangeBody", siteRoleChangeSchema),
    response: untyped(
      "SiteRoleChanged",
      obj({ userId: uuid, role: oneOfStrings("admin", "user") }),
    ),
    errors: ["404", "409"],
  },

  "get /v1/site/roles/grants": {
    response: untyped(
      "SiteGrantList",
      obj({
        grants: arr(
          obj({
            userId: uuid,
            name: str,
            email: str,
            grant: oneOfStrings(...SITE_GRANTS),
            grantedBy: uuid,
            grantedAt: dateTime,
            deactivated: bool,
          }),
        ),
      }),
    ),
  },

  "delete /v1/site/roles/grants/{userId}/{grant}": { status: 204, errors: ["404"] },

  "put /v1/site/roles/grants/{userId}/{grant}": {
    body: null,
    response: untyped(
      "SiteGrantGiven",
      obj({ userId: uuid, grant: oneOfStrings(...SITE_GRANTS), changed: bool }),
    ),
    errors: ["404", "409"],
  },

  "post /v1/site/roles/transfer-ownership": {
    body: named("TransferSiteOwnershipBody", transferOwnershipSchema),
    response: untyped("SiteOwnershipTransferred", obj({ ownerUserId: uuid })),
    errors: ["404", "409"],
  },
};
