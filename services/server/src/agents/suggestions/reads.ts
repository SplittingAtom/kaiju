import { parseToolsSnapshot, sql, type ConnectorExposureKind, type KaijuTx } from "@kaiju/db";
import { exposedTools } from "../../mcp/catalog.js";
import type { OwnedAgentSetup, SuggestionItem, SuggestionName } from "./signal.js";

/**
 * The agent suggestion check's reads (KOBE-1036, spec 5.13), each inside the Workspace's team
 * transaction (`withTeam`) and each stating `team_id`. Privacy (AB-17, §7): memories are only the
 * member's **own** Workspace items (`scope = 'user'` and `owner_user_id` = the member), never
 * another member's, the Workspace's shared items, portable or Site items.
 */

/** The most of the member's memories one check reads (the Site cap per person is 300 by default). */
export const SUGGESTION_ITEMS_MAX = 1000;

interface ItemRow extends Record<string, unknown> {
  id: string;
  kind: string;
  tags: string[];
  statement: string;
  thread_id: string | null;
}

/**
 * The member's own active preference and convention memories in this Workspace, with the current
 * statement and the conversation each was first saved from.
 */
export async function readOwnItems(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  ids?: readonly string[],
): Promise<SuggestionItem[]> {
  if (ids !== undefined && ids.length === 0) return [];
  const only =
    ids === undefined
      ? sql``
      : sql`AND i.id IN (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`;
  const res = await tx.execute<ItemRow>(sql`
    SELECT i.id, i.kind, i.tags, v.statement,
           (SELECT s.source_thread_id FROM semantic_memory_item_versions s
             WHERE s.team_id = i.team_id AND s.item_id = i.id AND s.source_thread_id IS NOT NULL
             ORDER BY s.version LIMIT 1) AS thread_id
      FROM semantic_memory_items i
      JOIN semantic_memory_item_versions v
        ON v.team_id = i.team_id AND v.item_id = i.id AND v.version = i.current_version
     WHERE i.team_id = ${teamId} AND i.scope = 'user' AND i.owner_user_id = ${userId}
       AND i.status = 'active' AND i.kind IN ('preference', 'convention') ${only}
     ORDER BY i.created_at, i.id
     LIMIT ${SUGGESTION_ITEMS_MAX}`);
  return res.rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    tags: r.tags,
    statement: r.statement,
    threadId: r.thread_id,
  }));
}

interface NameRow extends Record<string, unknown> {
  kind: "skill" | "connector";
  name: string;
}

interface ConnectorRow extends Record<string, unknown> {
  id: string;
  name: string;
  url: string;
  exposure: ConnectorExposureKind;
  enabled_tools: string[];
  snapshot: unknown;
}

/**
 * The skill, connector and tool names the member can use here: the Workspace's live skills and
 * installs, the member's own personal skills, the Workspace's enabled active connectors and the
 * tools they expose to agents.
 */
export async function readUsableNames(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<SuggestionName[]> {
  const names = await tx.execute<NameRow>(sql`
    SELECT 'skill' AS kind, s.slug AS name FROM team_skills s
     WHERE s.team_id = ${teamId} AND s.archived_at IS NULL
    UNION
    SELECT 'skill', p.slug FROM personal_skills p
     WHERE p.owner_user_id = ${userId}
    UNION
    SELECT 'skill', r.name FROM team_skill_installs i JOIN registry_skills r ON r.id = i.skill_id
     WHERE i.team_id = ${teamId}`);
  const connectors = await tx.execute<ConnectorRow>(sql`
    SELECT c.id, c.name, c.url, tc.exposure, tc.enabled_tools, c.tools_snapshot AS snapshot
      FROM team_connectors tc JOIN connectors c ON c.id = tc.connector_id
     WHERE tc.team_id = ${teamId} AND c.status = 'active' AND c.deleted_at IS NULL`);
  const out: SuggestionName[] = names.rows.map((r) => ({ name: r.name, kind: r.kind }));
  for (const c of connectors.rows) {
    out.push({ name: c.name, kind: "connector" });
    const tools = exposedTools({
      id: c.id,
      name: c.name,
      url: c.url,
      authKind: "none",
      exposure: c.exposure,
      enabledTools: c.enabled_tools,
      tools: parseToolsSnapshot(c.snapshot),
    });
    for (const t of tools) out.push({ name: t.name, kind: "tool" });
  }
  return out;
}

interface AgentRow extends Record<string, unknown> {
  frontmatter: unknown;
}

/**
 * What the member's own agents already name (their drafts' definitions): personal agents usable
 * here and team agents of this Workspace they created. Archived agents don't count.
 */
export async function readOwnedAgents(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<OwnedAgentSetup[]> {
  const res = await tx.execute<AgentRow>(sql`
    SELECT a.frontmatter FROM site_agents a
     WHERE a.scope = 'personal' AND a.owner_user_id = ${userId} AND a.archived_at IS NULL
       AND (a.bound_team_id IS NULL OR a.bound_team_id = ${teamId})
    UNION ALL
    SELECT a.frontmatter FROM team_agents a
     WHERE a.team_id = ${teamId} AND a.owner_user_id = ${userId} AND a.archived_at IS NULL`);
  return res.rows.map((r) => setupOf(r.frontmatter));
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** The names an agent definition carries (lenient: a stored draft is already validated). */
export function setupOf(frontmatter: unknown): OwnedAgentSetup {
  const fm =
    frontmatter !== null && typeof frontmatter === "object"
      ? (frontmatter as Record<string, unknown>)
      : {};
  const skills = fm.skills;
  const tools = fm.tools;
  return {
    skills:
      skills !== null && typeof skills === "object" && !Array.isArray(skills)
        ? strings((skills as Record<string, unknown>).exclusive)
        : strings(skills),
    // `connectors: all` (every connector the Workspace enables) covers every connector.
    connectors: fm.connectors === "all" ? ["*"] : strings(fm.connectors),
    tools:
      tools !== null && typeof tools === "object"
        ? strings((tools as Record<string, unknown>).allow)
        : [],
  };
}
