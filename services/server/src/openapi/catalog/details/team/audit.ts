import { auditActorKind } from "@kaiju/db";
import { untyped, type CatalogDetail } from "../../build.js";
import { RENAMED_TOOL_SEGMENTS } from "../site-compliance/index.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";

const person = obj({ id: uuid, name: str });

// --- Audit and break-glass --------------------------------------------------------------------

const auditQuery = {
  limit: { type: "integer", minimum: 1, maximum: 200, description: "Page size (default 50)." },
  before: { type: "integer", minimum: 1, description: "Cursor: events older than this `seq`." },
  after: {
    type: "integer",
    minimum: 0,
    description: "Cursor: events newer than this `seq`, oldest first. Not with `before`.",
  },
  action: { type: "string", description: "A known audit action (current or historical name)." },
  category: { type: "string", description: "A known audit category." },
  actorId: { type: "string", format: "uuid" },
  since: { type: "string", format: "date-time" },
  until: { type: "string", format: "date-time" },
  q: {
    type: "string",
    minLength: 3,
    maxLength: 200,
    description:
      "Free text matched against the action and the target's values (KOBE-972). Searches are " +
      "rate limited per admin (60 a minute).",
  },
};

const teamAuditEvent = obj({
  id: uuid,
  seq: int,
  at: dateTime,
  teamId: nullable(uuid),
  actor: obj({
    kind: oneOfStrings(...auditActorKind.enumValues),
    id: nullable(str),
    name: nullable(str),
    email: nullable(str),
  }),
  action: str,
  target: { type: "object" },
  "viaAgent?": obj({ threadId: uuid, runId: str, toolCallId: str, threadOpen: bool }),
});

const breakGlassGrant = obj({
  id: uuid,
  status: oneOfStrings("pending", "active", "denied", "revoked", "expired"),
  requestedBy: person,
  approvedBy: nullable(person),
  selfApproved: bool,
  legalHold: bool,
  scope: oneOfStrings("team", "user", "thread", "restricted"),
  subject: nullable(person),
  threadId: nullable(uuid),
  reason: nullable(str),
  startsAt: nullable(dateTime),
  expiresAt: nullable(dateTime),
  endedAt: nullable(dateTime),
});

export const auditDetails: Readonly<Record<string, CatalogDetail>> = {
  "get /v1/team/audit": {
    query: auditQuery,
    response: untyped(
      "TeamAuditPage",
      obj({
        events: arr(teamAuditEvent),
        nextCursor: nullable(str),
        renamedToolSegments: RENAMED_TOOL_SEGMENTS,
      }),
    ),
    errors: ["400", "429"],
  },

  "get /v1/team/audit/events/{id}": {
    response: untyped(
      "TeamAuditEventPermalink",
      obj({ event: teamAuditEvent, renamedToolSegments: RENAMED_TOOL_SEGMENTS }),
    ),
    errors: ["400", "404"],
  },

  "get /v1/team/audit/export": {
    query: {
      format: { type: "string", enum: ["csv", "jsonl"] },
      since: { type: "string", format: "date-time" },
      until: { type: "string", format: "date-time" },
      action: auditQuery.action,
      category: auditQuery.category,
      actorId: auditQuery.actorId,
      q: auditQuery.q,
    },
    requiredQuery: ["format"],
    produces: "text/csv",
    responseDescription:
      "An attachment: CSV (`text/csv`) or JSONL (`application/x-ndjson`) as `format` asks.",
    errors: ["429"],
  },

  "get /v1/team/break-glass": {
    response: untyped(
      "TeamBreakGlassGrants",
      obj({ active: arr(breakGlassGrant), recent: arr(breakGlassGrant) }),
    ),
  },
};
