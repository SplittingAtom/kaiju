import { auditActorKind, auditQuerySchema } from "@kaiju/db";
import { exportQuerySchema } from "../../../../audit/export/http.js";
import { FORWARD_DESTINATIONS } from "../../../../audit/forward/types.js";
import { untyped, type CatalogDetail } from "../../build.js";
import { arr, bool, dateTime, int, nullable, obj, oneOfStrings, str, uuid } from "../../json.js";

/**
 * Request and response schemas of the "Site: compliance" catalog area (KOBE-771): the site audit
 * log, Workspace and portable-memory break-glass, Workspace and Site-wide legal holds, and the
 * retention maximum. Bodies and queries come from the zod schemas the routes validate with; the
 * answers are built by the handlers without a schema (`untyped`, fields read from the handlers).
 */

// --- Audit -------------------------------------------------------------------------------

const auditEvent = obj({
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
  target: {
    type: "object",
    description:
      "The event's metadata. Workspace events show only allow-listed keys here (no thread, " +
      "entry or run ids); the Workspace's own log keeps the full record.",
  },
  ip: nullable(str),
  userAgent: nullable(str),
  prevHash: str,
  hash: str,
  "viaAgent?": obj({ threadId: uuid, runId: str, toolCallId: str, threadOpen: bool }),
});

const forwardingDestination = obj({
  destination: oneOfStrings(...FORWARD_DESTINATIONS),
  status: oneOfStrings("ok", "retrying", "failing", "pending"),
  behind: { ...nullable(int), description: "Events recorded but not yet delivered." },
  "seq?": int,
  "delivered?": int,
  "failures?": int,
  "nextAttemptAt?": nullable(dateTime),
  "lastSuccessAt?": nullable(dateTime),
  "lastErrorAt?": nullable(dateTime),
  "lastError?": nullable(str),
});

/** KOBE-826: the built-in connectors' Pi server segments before the rename → since. */
export const RENAMED_TOOL_SEGMENTS = {
  type: "object",
  additionalProperties: str,
  description:
    "Pi server segments of the built-in connectors before the rename, each with the segment it " +
    "has had since (`kobe` → `kaiju`); empty when the upgrade renamed nothing. Events keep the " +
    "tool names they were recorded with, so `mcp__kobe__docs_index` is today's " +
    "`mcp__kaiju__docs_index`.",
};

export const auditDetails: Readonly<Record<string, CatalogDetail>> = {
  // Audit
  "get /v1/site/audit": {
    query: auditQuerySchema,
    response: untyped(
      "SiteAuditPage",
      obj({
        events: arr(auditEvent),
        nextCursor: {
          ...nullable(str),
          description: "Opaque: pass as `before` (or `after`) for the next page.",
        },
        renamedToolSegments: RENAMED_TOOL_SEGMENTS,
      }),
    ),
    errors: ["400", "429"],
  },

  "get /v1/site/audit/events/{id}": {
    response: untyped(
      "SiteAuditEventPermalink",
      obj({ event: auditEvent, renamedToolSegments: RENAMED_TOOL_SEGMENTS }),
    ),
    errors: ["400", "404"],
  },

  "get /v1/site/audit/export": {
    query: exportQuerySchema,
    produces: "text/csv",
    responseDescription:
      "The log as an attachment: `text/csv` for `format=csv`, `application/x-ndjson` for " +
      "`format=jsonl`. Streamed; `since` must not be after `until`.",
    errors: ["429"],
  },

  "get /v1/site/audit/forwarding": {
    response: untyped(
      "AuditForwardingHealth",
      obj({ enabled: bool, head: int, destinations: arr(forwardingDestination) }),
    ),
  },

  "get /v1/site/audit/integrity": {
    response: untyped(
      "AuditChainIntegrity",
      obj({
        ok: bool,
        checked: int,
        head: nullable(obj({ seq: int, hash: str })),
        "problem?": obj({
          seq: int,
          kind: oneOfStrings(
            "gap",
            "prev_hash_mismatch",
            "hash_mismatch",
            "pii_mismatch",
            "seal_mismatch",
            "extra_seal",
          ),
        }),
        anchor: {
          ...nullable(obj({ seq: int, hash: str, at: dateTime, mac: str })),
          description: "The head attested with a key outside the database (null for an empty log).",
        },
      }),
    ),
    errors: ["429"],
  },
};
