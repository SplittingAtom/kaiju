import { z } from "zod";
import { timestampSchema, uuidSchema } from "./common.js";

/**
 * Live changes of one agent draft (KOBE-1030, Agent builder AGB-1, spec docs/specs/agent-builder.md
 * 5.2), additive. `GET /v1/agents/<id>/draft/changes?team=<team>` (team and personal agents) and
 * `GET /v1/site/gallery/agents/<id>/draft/changes` (gallery agents, site admins) are SSE streams
 * for a draft the caller may edit, rechecked on each read, so they carry nothing of a draft the
 * caller can't open.
 *
 * Query: `team` (team and personal agents: EventSource cannot send `X-Kaiju-Team`; another active
 * team answers 409 `team_mismatch`).
 *
 * Framing: `event: agent_draft.state` once right after connecting (the catch-up: the client
 * compares `rev` with what it shows), then `event: agent_draft.changed` whenever the draft gets a
 * new revision, its held changes or pending widenings change, or an agent turn starts or stops
 * holding it. `data` is one {@link agentDraftChangeSchema} JSON. A draft deleted, moved out of the
 * caller's reach or no longer editable by them sends one last change with `gone: true` and the
 * stream ends. Postgres is the record; the server's LISTEN/NOTIFY hint only makes it re-read.
 */
export const AGENT_DRAFT_CHANGE_EVENT_TYPES = ["agent_draft.state", "agent_draft.changed"] as const;
export type AgentDraftChangeEventType = (typeof AGENT_DRAFT_CHANGE_EVENT_TYPES)[number];

/** Longest author display name on the wire; the server shortens longer names. */
export const AGENT_DRAFT_CHANGE_NAME_MAX = 200;
/** A revision's one-line summary (the database's cap). */
export const AGENT_DRAFT_SUMMARY_MAX = 200;
/** Draft fields a revision may name (`@kaiju/agent-file` `AGENT_DRAFT_FIELDS` has 13). */
const FIELDS_MAX = 32;

export const agentDraftRevisionAuthorSchema = z.strictObject({
  kind: z.enum(["member", "agent"]),
  user_id: uuidSchema,
  /** The member's display name (for an agent: whose agent). */
  name: z.string().min(1).max(AGENT_DRAFT_CHANGE_NAME_MAX).nullable(),
  run_id: uuidSchema.nullable(),
});

export const agentDraftChangeSchema = z.strictObject({
  agent_id: uuidSchema,
  /** The draft's revision (its `ETag`); 0 with `gone`. */
  rev: z.number().int().nonnegative(),
  /** The newest kept revision: who changed which fields ("Dana changed Starters"). */
  revision: z
    .strictObject({
      rev: z.number().int().positive(),
      author: agentDraftRevisionAuthorSchema,
      summary: z.string().min(1).max(AGENT_DRAFT_SUMMARY_MAX),
      /** Draft field names (`@kaiju/agent-file` `AGENT_DRAFT_FIELDS`) it changed. */
      fields: z.array(z.string().min(1).max(64)).max(FIELDS_MAX),
      at: timestampSchema,
      /** The revision it put back (a restore or an Undo). */
      restored_from: z.number().int().positive().nullable(),
    })
    .nullable(),
  /** An agent turn holds the draft: member edits wait and are applied when it ends (5.2). */
  agent_turn: z.boolean(),
  /** Member edits waiting for the agent's turn to end. */
  held_changes: z.number().int().nonnegative(),
  /** The agent's widening proposals waiting for a member's Confirm (5.5). */
  pending_widenings: z.number().int().nonnegative(),
  /** The draft is gone for the caller; the stream ends. */
  gone: z.boolean(),
});
export type AgentDraftChange = z.infer<typeof agentDraftChangeSchema>;

export const agentDraftChangesQuerySchema = z.strictObject({ team: uuidSchema });

/** One SSE message of the stream. `data` is always a single line. */
export function formatAgentDraftChange(
  type: AgentDraftChangeEventType,
  change: AgentDraftChange,
): string {
  return `event: ${type}\ndata: ${JSON.stringify(change)}\n\n`;
}
