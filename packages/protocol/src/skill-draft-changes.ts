import { z } from "zod";
import { timestampSchema, uuidSchema } from "./common.js";

/**
 * Live changes of one Workbench skill draft (KOBE-961, skill builder SB-8..SB-10), additive.
 * `GET /v1/skills/drafts/<id>/changes?team=<team>` is an SSE stream for a draft the caller may
 * edit (its author; the team's Builders and Team admins once it is shared): the same rule as every
 * draft route, rechecked on each read, so it can carry nothing of a draft the caller can't open.
 *
 * Query: `team` (required: EventSource cannot send `X-Kaiju-Team`; another active team answers
 * 409 `team_mismatch`).
 *
 * Framing: `event: skill_draft.state` once right after connecting (the catch-up: the client
 * compares `rev` with what it shows, so a change made while the stream was down shows up after
 * any reconnect), then `event: skill_draft.changed` whenever the draft gets a new revision, its
 * queued edits change, or an agent turn starts or stops holding it. `data` is one
 * {@link skillDraftChangeSchema} JSON. A draft deleted, or no longer shared with the caller, sends
 * one last change with `gone: true` and the stream ends. Postgres is the record; the server's
 * LISTEN/NOTIFY hint only makes it re-read. Keep-alives and `retry:` as for run streams.
 */
export const SKILL_DRAFT_CHANGE_EVENT_TYPES = ["skill_draft.state", "skill_draft.changed"] as const;
export type SkillDraftChangeEventType = (typeof SKILL_DRAFT_CHANGE_EVENT_TYPES)[number];

/** Longest author display name on the wire; the server shortens longer names. */
export const SKILL_DRAFT_CHANGE_NAME_MAX = 200;
/** A revision's one-line summary (the database's cap). */
export const SKILL_DRAFT_SUMMARY_MAX = 200;

/** Who made the newest revision: a member, or a member's agent (`run_id`). */
export const skillDraftRevisionAuthorSchema = z.strictObject({
  kind: z.enum(["member", "agent"]),
  user_id: uuidSchema,
  /** The member's display name (for an agent: whose agent). */
  name: z.string().min(1).max(SKILL_DRAFT_CHANGE_NAME_MAX).nullable(),
  run_id: uuidSchema.nullable(),
});
export type SkillDraftRevisionAuthor = z.infer<typeof skillDraftRevisionAuthorSchema>;

export const skillDraftChangeSchema = z.strictObject({
  draft_id: uuidSchema,
  /** The draft's revision (its `ETag`); 0 with `gone`. */
  rev: z.number().int().nonnegative(),
  /** The newest kept revision (its number may trail `rev`: sharing moves `rev` too). */
  revision: z
    .strictObject({
      rev: z.number().int().positive(),
      author: skillDraftRevisionAuthorSchema,
      summary: z.string().min(1).max(SKILL_DRAFT_SUMMARY_MAX),
      at: timestampSchema,
      /** The revision whose files it put back (a restore or an Undo). */
      restored_from: z.number().int().positive().nullable(),
    })
    .nullable(),
  /** An agent turn holds the draft: builder edits wait and are applied when it ends (SB-10). */
  agent_turn: z.boolean(),
  /** Builder edits waiting for the agent's turn to end. */
  queued_edits: z.number().int().nonnegative(),
  /** The draft is gone for the caller (deleted, or no longer shared with them); the stream ends. */
  gone: z.boolean(),
});
export type SkillDraftChange = z.infer<typeof skillDraftChangeSchema>;

export const skillDraftChangesQuerySchema = z.strictObject({ team: uuidSchema });
export type SkillDraftChangesQuery = z.infer<typeof skillDraftChangesQuerySchema>;

/** One SSE message of the stream. `data` is always a single line. */
export function formatSkillDraftChange(
  type: SkillDraftChangeEventType,
  change: SkillDraftChange,
): string {
  return `event: ${type}\ndata: ${JSON.stringify(change)}\n\n`;
}
