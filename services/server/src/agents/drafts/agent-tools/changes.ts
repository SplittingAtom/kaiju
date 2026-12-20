import type { AgentDraftChanges } from "@kaiju/protocol";
import type { AgentDraftField, AgentDraftState } from "@kaiju/agent-file";
import { withDraftField } from "@kaiju/agent-file";
import { sql, withTeam, type KaijuTx } from "@kaiju/db";
import { listSkillChoices } from "../../../skills/enablements.js";
import type { AgentToolContext } from "./authorize.js";

/**
 * `edit_agent_draft`'s changes as draft fields (KOBE-1034, spec 5.6 `AgentDraftChanges`): `null`
 * clears a field, a prompt patch replaces exact, unique text. Values are not validated here: the
 * drafts service validates the whole agent (`@kaiju/agent-file`) before it saves anything.
 */

export class ChangeError extends Error {
  constructor(
    readonly code: "invalid_input" | "patch_failed",
    message: string,
  ) {
    super(message);
  }
}

function occurrences(text: string, part: string): number {
  let n = 0;
  for (let i = text.indexOf(part); i !== -1; i = text.indexOf(part, i + part.length)) n += 1;
  return n;
}

/** The prompt after the change, from `current`; throws {@link ChangeError}. */
export function nextPrompt(
  current: string,
  change: NonNullable<AgentDraftChanges["prompt"]>,
): string {
  if ("replace" in change) return change.replace;
  let text = current;
  for (const [i, e] of change.patch.entries()) {
    const found = occurrences(text, e.old_text);
    if (found !== 1)
      throw new ChangeError(
        "patch_failed",
        `Prompt edit ${i + 1}'s old_text occurs ${found} times; it must occur exactly once. Read the draft again and make old_text unique.`,
      );
    text = text.replace(e.old_text, () => e.new_text);
  }
  return text;
}

const orUndefined = <T>(v: T | null): T | undefined => (v === null ? undefined : v);

/** The draft fields `changes` sets (slug is not a draft field: only a create uses it). */
export function fieldChanges(
  changes: AgentDraftChanges,
  currentPrompt: string,
): Map<AgentDraftField, unknown> {
  const out = new Map<AgentDraftField, unknown>();
  const set = (field: AgentDraftField, value: unknown) => out.set(field, value);
  if (changes.name !== undefined) set("name", changes.name);
  if (changes.role !== undefined) set("role", orUndefined(changes.role));
  if (changes.description !== undefined) set("description", orUndefined(changes.description));
  if (changes.icon !== undefined) set("icon", orUndefined(changes.icon));
  if (changes.model !== undefined) set("model", orUndefined(changes.model));
  if (changes.starters !== undefined)
    set(
      "starters",
      changes.starters === null || changes.starters.length === 0 ? undefined : changes.starters,
    );
  if (changes.skills !== undefined)
    set(
      "skills",
      changes.skills === null
        ? undefined
        : changes.skills.exclusive
          ? { exclusive: changes.skills.names }
          : changes.skills.names,
    );
  if (changes.connectors !== undefined) set("connectors", orUndefined(changes.connectors));
  if (changes.tools_allow !== undefined) set("tools.allow", orUndefined(changes.tools_allow));
  if (changes.tools_deny !== undefined) set("tools.deny", orUndefined(changes.tools_deny));
  if (changes.approval_mode !== undefined) set("approval_mode", orUndefined(changes.approval_mode));
  if (changes.memory !== undefined) set("memory", changes.memory);
  if (changes.prompt !== undefined) set("prompt", nextPrompt(currentPrompt, changes.prompt));
  return out;
}

/** `state` with every field change applied (not validated). */
export function applied(
  state: AgentDraftState,
  fields: ReadonlyMap<AgentDraftField, unknown>,
): AgentDraftState {
  let next = state;
  for (const [field, value] of fields) next = withDraftField(next, field, value);
  return next;
}

/**
 * The skill names of `changes` that are not a saved skill the member may use in this Workspace
 * (their personal skills, the team's skills and installs, Kaiju's skills): AB-9, a draft-only
 * skill is added once the member saved a version in the skill builder.
 */
export async function unsavedSkills(
  ctx: AgentToolContext,
  changes: AgentDraftChanges,
): Promise<string[]> {
  const names = changes.skills?.names ?? [];
  if (names.length === 0) return [];
  const choices = await listSkillChoices(ctx.db, ctx.teamId, ctx.userId);
  const saved = new Set([
    ...choices.personal.map((c) => c.name),
    ...choices.team.map((c) => c.name),
    ...choices.catalog.map((c) => c.name),
  ]);
  return names.filter((n) => !saved.has(n));
}

/** Notes that this conversation's agent saw `agentId` at `rev` (read without `agent_id` lists it). */
export async function markTold(ctx: AgentToolContext, agentId: string, rev: number): Promise<void> {
  await withTeam(ctx.db, ctx.teamId, (tx) => markToldInTx(tx, ctx, agentId, rev));
}

export async function markToldInTx(
  tx: KaijuTx,
  ctx: Pick<AgentToolContext, "teamId" | "threadId">,
  agentId: string,
  rev: number,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO agent_draft_thread_told (team_id, agent_id, thread_id, told_rev, told_at)
    VALUES (${ctx.teamId}, ${agentId}, ${ctx.threadId}, ${rev}, now())
    ON CONFLICT (team_id, agent_id, thread_id)
    DO UPDATE SET told_rev = GREATEST(agent_draft_thread_told.told_rev, EXCLUDED.told_rev),
                  told_at = now()`);
}

/** The agents this conversation's agent worked on, newest first (ids only). */
export async function conversationAgents(ctx: AgentToolContext): Promise<string[]> {
  const res = await withTeam(ctx.db, ctx.teamId, (tx) =>
    tx.execute<{ agent_id: string }>(sql`
      SELECT agent_id FROM agent_draft_thread_told
       WHERE team_id = ${ctx.teamId} AND thread_id = ${ctx.threadId}
       ORDER BY told_at DESC LIMIT 20`),
  );
  return res.rows.map((r) => r.agent_id);
}
