import {
  and,
  eq,
  siteAgents,
  sql,
  teamAgents,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { isRostered } from "../roster.js";
import { pendingTransfer } from "../roster-transfer.js";
import {
  AGENT_CAPS,
  TEAM,
  lockAgent,
  lockKey,
  pickSlug,
  toRecord,
  type AgentRecord,
} from "../store.js";
import { notifyAgentDraftChanged } from "./revisions.js";
import { turnState } from "./turn.js";

/**
 * Make team-owned (KOBE-1030, Agent builder 5.12, AB-10): a member's never-published personal draft
 * becomes an agent of the Workspace they are in, keeping its id, with its revisions, prompt texts
 * and held changes and its test scenarios (KOBE-1032), in one transaction: the site-wide rows are copied
 * into the team tables and the personal agent row removed (its site-wide twins go with it). One
 * way. Refused after the first publish, for a draft bound to another team, with a pending transfer
 * or roster entry, and while an agent turn holds the draft. The builder's own test chats in this
 * Workspace follow the draft; open tabs keep working (the id is the same).
 */

export type OwnerSwitchError =
  | "not_found"
  | "published"
  | "archived"
  | "bound_elsewhere"
  | "transfer_pending"
  | "rostered"
  | "agent_turn"
  | "limit_reached";

export type OwnerSwitchResult =
  | { readonly ok: true; readonly agent: AgentRecord }
  | { readonly ok: false; readonly error: OwnerSwitchError };

export interface OwnerSwitch {
  readonly agentId: string;
  /** The draft's owner, who makes the switch (a Contributor or Team admin of `teamId`). */
  readonly userId: string;
  readonly teamId: string;
}

/**
 * Copies the draft's site-wide builder rows into the team tables (blobs first: keys), and its
 * test scenarios with their ids (KOBE-1032): the personal row's delete then cascades the
 * site-wide copies, never the scenarios themselves.
 */
async function moveDraftState(tx: KaijuTx, teamId: string, agentId: string): Promise<void> {
  await tx.execute(sql`
    INSERT INTO team_agent_scenarios (team_id, agent_id, id, title, prompt, expected, position,
           created_by, created_at, updated_by, updated_at)
    SELECT ${teamId}, agent_id, id, title, prompt, expected, position, created_by, created_at,
           updated_by, updated_at
      FROM site_agent_scenarios WHERE agent_id = ${agentId}`);
  await tx.execute(sql`
    INSERT INTO team_agent_draft_blobs (team_id, agent_id, sha256, text_content, size, created_at)
    SELECT ${teamId}, agent_id, sha256, text_content, size, created_at
      FROM site_agent_draft_blobs WHERE agent_id = ${agentId}`);
  await tx.execute(sql`
    INSERT INTO team_agent_draft_revisions (team_id, agent_id, rev, author_kind, author_user_id,
           run_id, summary, fields, frontmatter, memory, prompt_sha256, scenarios, restored_from,
           squashed, created_at)
    SELECT ${teamId}, agent_id, rev, author_kind, author_user_id, run_id, summary, fields,
           frontmatter, memory, prompt_sha256, scenarios, restored_from, squashed, created_at
      FROM site_agent_draft_revisions WHERE agent_id = ${agentId}`);
  await tx.execute(sql`
    INSERT INTO team_agent_draft_held_changes (team_id, agent_id, field, kind, value, value_sha256,
           author_user_id, run_id, classification, created_at)
    SELECT ${teamId}, agent_id, field, kind, value, value_sha256, author_user_id, run_id,
           classification, created_at
      FROM site_agent_draft_held_changes WHERE agent_id = ${agentId}`);
}

export async function makeTeamOwned(db: KaijuDb, input: OwnerSwitch): Promise<OwnerSwitchResult> {
  const personal = { scope: "personal", ownerUserId: input.userId } as const;
  const [seen] = await db
    .select({
      currentVersion: siteAgents.currentVersion,
      boundTeamId: siteAgents.boundTeamId,
      builderRunId: siteAgents.builderRunId,
      builderTeamId: siteAgents.builderTeamId,
    })
    .from(siteAgents)
    .where(
      and(
        eq(siteAgents.id, input.agentId),
        eq(siteAgents.scope, "personal"),
        eq(siteAgents.ownerUserId, input.userId),
      ),
    );
  if (!seen) return { ok: false, error: "not_found" };
  if (seen.currentVersion !== null) return { ok: false, error: "published" };
  if (seen.boundTeamId !== null && seen.boundTeamId !== input.teamId)
    return { ok: false, error: "bound_elsewhere" };
  // Cross-team reads (scanTeams) must run outside the team transaction below.
  if (await pendingTransfer(db, input.agentId)) return { ok: false, error: "transfer_pending" };
  if (await isRostered(db, input.agentId)) return { ok: false, error: "rostered" };
  if ((await turnState(db, seen)).active) return { ok: false, error: "agent_turn" };

  return withTeam(db, input.teamId, async (tx): Promise<OwnerSwitchResult> => {
    const agent = await lockAgent(tx, personal, input.agentId);
    if (!agent) return { ok: false, error: "not_found" };
    if (agent.currentVersion !== null) return { ok: false, error: "published" };
    if (agent.archivedAt) return { ok: false, error: "archived" };
    if (agent.builderRunId !== seen.builderRunId) return { ok: false, error: "agent_turn" };
    // Serializes creates in the team, so the cap and the slug can't race (as insertAgent does).
    const team = { scope: "team", teamId: input.teamId } as const;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey(team)}, 0))`);
    const existing = await tx
      .select({ slug: teamAgents.slug, archivedAt: teamAgents.archivedAt })
      .from(teamAgents)
      .where(eq(teamAgents.teamId, input.teamId));
    if (existing.filter((r) => r.archivedAt === null).length >= AGENT_CAPS.team)
      return { ok: false, error: "limit_reached" };
    const slug = pickSlug(new Set(existing.map((r) => r.slug)), agent.slug);
    if (slug === null) return { ok: false, error: "limit_reached" };
    const [row] = await tx
      .insert(teamAgents)
      .values({
        teamId: input.teamId,
        id: agent.id,
        ownerUserId: input.userId,
        slug,
        status: agent.status,
        frontmatter: agent.frontmatter,
        prompt: agent.prompt,
        revision: agent.revision,
        draftMemory: agent.draftMemory,
        createdAt: agent.createdAt,
        updatedAt: new Date(),
        forkedFromAgentId: agent.forkedFromAgentId,
        forkedFromVersion: agent.forkedFromVersion,
      })
      .returning(TEAM);
    if (!row) throw new Error("team agent insert returned no row");
    await moveDraftState(tx, input.teamId, agent.id);
    await tx
      .delete(siteAgents)
      .where(
        and(
          eq(siteAgents.id, agent.id),
          eq(siteAgents.scope, "personal"),
          eq(siteAgents.ownerUserId, input.userId),
        ),
      );
    // The builder's test chats here run the draft (no version): they follow it to the team.
    await tx.execute(sql`
      UPDATE threads SET agent_scope = 'team'
       WHERE team_id = ${input.teamId} AND agent_id = ${agent.id} AND agent_scope = 'personal'
         AND is_test AND agent_version IS NULL`);
    await recordAudit(tx, {
      action: "agent.draft.owner_switched",
      teamId: input.teamId,
      target: {
        agentId: agent.id,
        scope: "team",
        slug,
        fromScope: "personal",
        fromSlug: agent.slug,
      },
    });
    await notifyAgentDraftChanged(tx, agent.id);
    return { ok: true, agent: toRecord("team", row) };
  });
}
