import {
  and,
  eq,
  inArray,
  scanTeams,
  siteAgents,
  sql,
  teamAgents,
  VISIBLE_TEAM_STATES,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";

/**
 * What the console homes read from Postgres (KOBE-851): a Workspace's awake sandboxes and its
 * active runs (queued, running, waiting for approval) with the member's and the agent's names,
 * never a thread title. Team reads run in `withTeam()` under RLS; the Site roll-up visits each
 * Workspace with `scanTeams()` (counts only).
 */

export const SESSION_RUN_STATUSES = ["queued", "running", "waiting_approval"] as const;
export type SessionRunStatus = (typeof SESSION_RUN_STATUSES)[number];

export interface AwakeSandbox {
  readonly userId: string;
  readonly memberName: string;
  readonly sandboxId: string | null;
  readonly lastActiveAt: Date;
  readonly awakeSince: Date;
}

export interface ActiveRun {
  readonly userId: string;
  readonly memberName: string;
  readonly status: SessionRunStatus;
  readonly since: Date;
  /** The agent's display name: a team or gallery agent's name, or a generic label. */
  readonly agentName: string;
}

export interface TeamSessionRows {
  readonly sandboxes: readonly AwakeSandbox[];
  readonly runs: readonly ActiveRun[];
  /** `teams.settings.sandbox_idle_minutes`, unvalidated (resolveIdleMinutes checks it). */
  readonly idleSetting: unknown;
}

const DEFAULT_AGENT = "Default agent";
const PERSONAL_AGENT = "Personal agent";

const nameOf = (frontmatter: Record<string, unknown>, slug: string): string =>
  typeof frontmatter.name === "string" && frontmatter.name.trim() ? frontmatter.name : slug;

const memberName = (name: string | null, email: string): string => name?.trim() || email;

/**
 * Agent names by thread pin. Team agents of this team and gallery agents by name; a member's
 * personal agent is theirs alone, so the console says only "Personal agent".
 */
async function agentNames(
  tx: KaijuTx,
  teamId: string,
  pins: readonly { scope: string | null; id: string | null }[],
): Promise<Map<string, string>> {
  const idsOf = (scope: string): string[] => [
    ...new Set(pins.flatMap((p) => (p.scope === scope && p.id ? [p.id] : []))),
  ];
  const teamIds = idsOf("team");
  const galleryIds = idsOf("gallery");
  const out = new Map<string, string>();
  if (teamIds.length > 0) {
    const rows = await tx
      .select({ id: teamAgents.id, slug: teamAgents.slug, frontmatter: teamAgents.frontmatter })
      .from(teamAgents)
      .where(and(eq(teamAgents.teamId, teamId), inArray(teamAgents.id, teamIds)));
    for (const r of rows) out.set(`team:${r.id}`, nameOf(r.frontmatter, r.slug));
  }
  if (galleryIds.length > 0) {
    const rows = await tx
      .select({ id: siteAgents.id, slug: siteAgents.slug, frontmatter: siteAgents.frontmatter })
      .from(siteAgents)
      .where(and(eq(siteAgents.scope, "gallery"), inArray(siteAgents.id, galleryIds)));
    for (const r of rows) out.set(`gallery:${r.id}`, nameOf(r.frontmatter, r.slug));
  }
  return out;
}

function agentLabel(names: Map<string, string>, scope: string | null, id: string | null): string {
  if (scope === null || id === null) return DEFAULT_AGENT;
  if (scope === "personal") return PERSONAL_AGENT;
  return names.get(`${scope}:${id}`) ?? "Agent";
}

export async function readTeamSessions(db: KaijuDb, teamId: string): Promise<TeamSessionRows> {
  return withTeam(db, teamId, async (tx) => {
    const sandboxes = await tx.execute<{
      user_id: string;
      name: string | null;
      email: string;
      sandbox_id: string | null;
      last_active_at: string | Date;
      state_changed_at: string | Date;
    }>(sql`
      SELECT s.user_id, u.name, u.email, s.sandbox_id, s.last_active_at, s.state_changed_at
        FROM sandboxes s
        JOIN users u ON u.id = s.user_id
       WHERE s.team_id = ${teamId} AND s.state = 'running'`);
    // Only names and states: never the thread's title or content.
    const runs = await tx.execute<{
      user_id: string;
      name: string | null;
      email: string;
      status: SessionRunStatus;
      since: string | Date;
      agent_scope: string | null;
      agent_id: string | null;
    }>(sql`
      SELECT t.owner_user_id AS user_id, u.name, u.email, r.status,
             COALESCE(r.started_at, r.created_at) AS since, t.agent_scope, t.agent_id
        FROM runs r
        JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
        JOIN users u ON u.id = t.owner_user_id
       WHERE r.team_id = ${teamId} AND t.team_id = ${teamId}
         AND r.status IN ('queued', 'running', 'waiting_approval')`);
    const team = await tx.execute<{ idle: unknown }>(sql`
      SELECT settings -> 'sandbox_idle_minutes' AS idle FROM teams WHERE id = ${teamId}`);
    const names = await agentNames(
      tx,
      teamId,
      runs.rows.map((r) => ({ scope: r.agent_scope, id: r.agent_id })),
    );
    return {
      sandboxes: sandboxes.rows.map((r) => ({
        userId: r.user_id,
        memberName: memberName(r.name, r.email),
        sandboxId: r.sandbox_id,
        lastActiveAt: new Date(r.last_active_at),
        awakeSince: new Date(r.state_changed_at),
      })),
      runs: runs.rows.map((r) => ({
        userId: r.user_id,
        memberName: memberName(r.name, r.email),
        status: r.status,
        since: new Date(r.since),
        agentName: agentLabel(names, r.agent_scope, r.agent_id),
      })),
      idleSetting: team.rows[0]?.idle ?? null,
    };
  });
}

export interface TeamSessionCounts {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly awakeSandboxes: number;
  readonly activeRuns: number;
}

/** Every working Workspace (not the Site's Registry team) with its counts, by name. */
export async function readSiteSessionCounts(db: KaijuDb): Promise<TeamSessionCounts[]> {
  return scanTeams(db, "site session counts", VISIBLE_TEAM_STATES, async (tx, team) => {
    if (team.registry) return undefined;
    const res = await tx.execute<{ awake: string; active: string }>(sql`
      SELECT
        (SELECT count(*) FROM sandboxes WHERE team_id = ${team.id} AND state = 'running') AS awake,
        (SELECT count(*) FROM runs WHERE team_id = ${team.id}
           AND status IN ('queued', 'running', 'waiting_approval')) AS active`);
    return {
      id: team.id,
      slug: team.slug,
      name: team.name,
      awakeSandboxes: Number(res.rows[0]?.awake ?? 0),
      activeRuns: Number(res.rows[0]?.active ?? 0),
    };
  });
}
