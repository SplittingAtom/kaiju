import { SEMANTIC_MEMORY_KINDS, SEMANTIC_MEMORY_STATUSES } from "@kaiju/protocol";
import {
  grantEntriesQuerySchema,
  grantThreadsQuerySchema,
  listGrantsQuerySchema,
  requestGrantSchema,
} from "../../../../break-glass/schemas.js";
import {
  listSiteGrantsQuerySchema,
  requestSiteGrantSchema,
  siteGrantItemsQuerySchema,
} from "../../../../site-break-glass/schemas.js";
import { named, untyped, type CatalogDetail, type ErrorStatus } from "../../build.js";
import {
  any,
  arr,
  bool,
  dateTime,
  int,
  nullable,
  obj,
  oneOfStrings,
  refTo,
  str,
  uuid,
} from "../../json.js";
import { person } from "./shared.js";

const grantStatus = oneOfStrings("pending", "active", "denied", "revoked", "expired");

/** Fields both kinds of break-glass grant share (`grantJson` in either route file). */
const grantCommon = {
  requestedBy: person,
  approvedBy: nullable(person),
  decidedBy: nullable(person),
  reason: str,
  legalHold: bool,
  durationMinutes: int,
  status: grantStatus,
  selfApproved: bool,
  requestedAt: dateTime,
  requestExpiresAt: dateTime,
  decidedAt: nullable(dateTime),
  startsAt: nullable(dateTime),
  expiresAt: nullable(dateTime),
  endedAt: nullable(dateTime),
  actions: {
    ...obj({ approve: bool, deny: bool, revoke: bool, read: bool }),
    description: "What the viewer may do (a courtesy; the server decides again).",
  },
};

const teamGrant = obj({
  id: uuid,
  team: obj({ id: uuid, slug: str, name: str }),
  scope: oneOfStrings("team", "user", "thread"),
  subject: nullable(person),
  threadId: nullable(uuid),
  ...grantCommon,
});

const portableGrant = obj({ id: uuid, subject: person, ...grantCommon });

const TeamGrantChanged = untyped(
  "BreakGlassGrantChanged",
  obj({
    grant: teamGrant,
    notified: obj({ recipients: int, "teamAdmins?": int }),
    warnings: arr(obj({ code: oneOfStrings("no_team_admin_notified"), message: str })),
  }),
);

const TeamGrant = untyped("BreakGlassGrantResponse", obj({ grant: teamGrant }));

const PortableGrantChanged = untyped(
  "PortableBreakGlassGrantChanged",
  obj({ grant: portableGrant, notified: obj({ recipients: int }) }),
);

const PortableGrant = untyped("PortableBreakGlassGrantResponse", obj({ grant: portableGrant }));

/** What a reader sees of the grant it reads under (`readGrantJson`). */
const readGrant = obj({
  id: uuid,
  team_id: uuid,
  scope: oneOfStrings("team", "user", "thread"),
  user_id: nullable(uuid),
  thread_id: nullable(uuid),
  expires_at: dateTime,
});

const portableReadGrant = obj({
  id: uuid,
  subject_user_id: uuid,
  expires_at: dateTime,
  workspaces: { ...int, description: "How many Workspaces the person belongs to." },
});

const portableItem = obj({
  id: uuid,
  kind: oneOfStrings(...SEMANTIC_MEMORY_KINDS),
  status: oneOfStrings(...SEMANTIC_MEMORY_STATUSES),
  superseded_by: nullable(uuid),
  pinned: bool,
  tags: arr(str),
  current_version: int,
  statement: str,
  created_at: dateTime,
  updated_at: dateTime,
});

/** Request, approve, deny, revoke: the grant's own refusals (404, 409 state, 429 caps). */
const DECIDE_ERRORS: readonly ErrorStatus[] = ["404", "409"];

/** Reads: unknown grant or thread (404), not active (403, default), per-minute cap (429). */
const READ_ERRORS: readonly ErrorStatus[] = ["404", "429"];

export const breakGlassDetails: Readonly<Record<string, CatalogDetail>> = {
  // Workspace break-glass
  "get /v1/site/break-glass": {
    query: listGrantsQuerySchema,
    response: untyped(
      "BreakGlassGrantList",
      obj({ grants: arr(teamGrant), selfApprovalAllowed: bool }),
    ),
  },

  "post /v1/site/break-glass": {
    body: named("RequestBreakGlassBody", requestGrantSchema),
    status: 201,
    response: TeamGrantChanged,
    errors: ["404", "429"],
  },

  "get /v1/site/break-glass/{id}": { response: TeamGrant, errors: ["404"] },

  "post /v1/site/break-glass/{id}/approve": {
    body: null,
    response: TeamGrantChanged,
    errors: DECIDE_ERRORS,
  },

  "post /v1/site/break-glass/{id}/deny": {
    body: null,
    response: TeamGrantChanged,
    errors: DECIDE_ERRORS,
  },

  "post /v1/site/break-glass/{id}/revoke": {
    body: null,
    response: TeamGrantChanged,
    errors: DECIDE_ERRORS,
  },

  "get /v1/site/break-glass/{id}/threads": {
    query: grantThreadsQuerySchema,
    response: untyped(
      "BreakGlassThreadPage",
      obj({ grant: readGrant, threads: arr(refTo("Thread")), next_cursor: nullable(str) }),
    ),
    errors: READ_ERRORS,
  },

  "get /v1/site/break-glass/{id}/threads/{threadId}": {
    response: untyped("BreakGlassThread", obj({ grant: readGrant, thread: refTo("Thread") })),
    errors: READ_ERRORS,
  },

  "get /v1/site/break-glass/{id}/threads/{threadId}/entries": {
    query: grantEntriesQuerySchema,
    response: untyped(
      "BreakGlassEntryPage",
      obj({
        grant: readGrant,
        entries: arr(
          obj({
            entry_id: str,
            parent_id: nullable(str),
            seq: int,
            type: str,
            payload: { ...any, description: "`{}` when the body was offloaded to object storage." },
            payload_offloaded: bool,
            created_at: dateTime,
          }),
        ),
        next_after: nullable(int),
      }),
    ),
    errors: READ_ERRORS,
  },

  // Portable-memory break-glass
  "get /v1/site/portable-break-glass": {
    query: listSiteGrantsQuerySchema,
    response: untyped(
      "PortableBreakGlassGrantList",
      obj({ grants: arr(portableGrant), selfApprovalAllowed: bool }),
    ),
  },

  "post /v1/site/portable-break-glass": {
    body: named("RequestPortableBreakGlassBody", requestSiteGrantSchema),
    status: 201,
    response: PortableGrantChanged,
    errors: ["404", "429"],
  },

  "get /v1/site/portable-break-glass/{id}": { response: PortableGrant, errors: ["404"] },

  "post /v1/site/portable-break-glass/{id}/approve": {
    body: null,
    response: PortableGrantChanged,
    errors: DECIDE_ERRORS,
  },

  "post /v1/site/portable-break-glass/{id}/deny": {
    body: null,
    response: PortableGrantChanged,
    errors: DECIDE_ERRORS,
  },

  "get /v1/site/portable-break-glass/{id}/items": {
    query: siteGrantItemsQuerySchema,
    response: untyped(
      "PortableBreakGlassItemPage",
      obj({ grant: portableReadGrant, items: arr(portableItem), next_after: nullable(uuid) }),
    ),
    errors: READ_ERRORS,
  },

  "get /v1/site/portable-break-glass/{id}/items/{itemId}": {
    response: untyped(
      "PortableBreakGlassItem",
      obj({
        grant: portableReadGrant,
        item: portableItem,
        versions: arr(obj({ version: int, statement: str, actor_kind: str, created_at: dateTime })),
      }),
    ),
    errors: READ_ERRORS,
  },

  "post /v1/site/portable-break-glass/{id}/revoke": {
    body: null,
    response: PortableGrantChanged,
    errors: DECIDE_ERRORS,
  },
};
