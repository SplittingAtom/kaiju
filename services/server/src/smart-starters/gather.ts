import {
  SMART_STARTER_ITEM_MAX,
  SMART_STARTER_MIN_MEMBERS,
  sql,
  type KaijuTx,
  type SmartStarterResourceKind,
} from "@kaiju/db";
import type { PrivacyMember } from "./privacy.js";
import type { TopicSource } from "./topics.js";

/**
 * What a Smart Starters refresh reads (KOBE-894, spec docs/specs/smart-starters.md §4 rules 1, 3
 * and 5), inside `withTeam()` of the Workspace it serves. Only **counted conversations**: owned by
 * a current, active member who has not opted out; not in Trash or purged; not a builder test,
 * Workbench test or eval thread; not created by a schedule; not a fork or copy (its wording is
 * another conversation's); with at least one message a member sent (a `user` message run).
 */

/** The window (SSD3). */
export const SMART_STARTER_WINDOW_DAYS = 30;
/** Most conversations one refresh reads (newest first): the per-run cap on what is read. */
export const SMART_STARTER_MAX_SOURCES = 2_000;
/** Most resource rows one refresh keeps (most members first). */
export const SMART_STARTER_MAX_RESOURCES = 100;

/** The conditions of a counted conversation `t` in the window starting at `since`. */
const counted = (teamId: string) => sql`
      t.team_id = ${teamId}
  AND t.deleted_at IS NULL
  AND NOT t.is_test AND NOT t.skill_eval AND NOT t.skill_test
  AND t.schedule_id IS NULL
  AND t.forked_from_thread_id IS NULL AND t.forked_at_entry_id IS NULL
  AND EXISTS (SELECT 1 FROM team_members m JOIN users u ON u.id = m.user_id
               WHERE m.team_id = t.team_id AND m.user_id = t.owner_user_id
                 AND u.deactivated_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM smart_starter_opt_outs o
                   WHERE o.team_id = t.team_id AND o.user_id = t.owner_user_id)
  AND EXISTS (SELECT 1 FROM runs r
               WHERE r.team_id = t.team_id AND r.thread_id = t.id
                 AND r.trigger = 'user' AND r.kind = 'message')`;

/** Titles of counted conversations started in the window (newest first, capped). */
export async function readTopicSources(
  tx: KaijuTx,
  teamId: string,
  since: Date,
): Promise<TopicSource[]> {
  const res = await tx.execute<{ user_id: string; title: string }>(sql`
    SELECT t.owner_user_id AS user_id, t.title
      FROM threads t
     WHERE ${counted(teamId)}
       AND t.created_at >= ${since.toISOString()}
       AND t.title IS NOT NULL AND btrim(t.title) <> ''
     ORDER BY t.created_at DESC, t.id
     LIMIT ${SMART_STARTER_MAX_SOURCES}`);
  return res.rows.map((r) => ({ userId: r.user_id, text: r.title }));
}

/** Every member's name and e-mail address (the privacy screen refuses them in a starter). */
export async function readMemberNames(tx: KaijuTx, teamId: string): Promise<PrivacyMember[]> {
  const res = await tx.execute<{ name: string; email: string }>(sql`
    SELECT u.name, u.email FROM team_members m JOIN users u ON u.id = m.user_id
     WHERE m.team_id = ${teamId}`);
  return res.rows;
}

export interface ResourceCount {
  readonly kind: SmartStarterResourceKind;
  readonly projectId: string | null;
  readonly path: string | null;
  readonly connectorId: string | null;
  readonly item: string | null;
  readonly useCount: number;
  readonly memberCount: number;
  readonly lastUsedAt: Date;
}

type UseRow = {
  readonly key_a: string;
  readonly key_b: string | null;
  readonly uses: string | number;
  readonly members: string | number;
  readonly last_at: Date | string;
};

const asDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));

/** Mirrors `smart_starter_resources_path`: relative, no `..` segment, no `//`, 1..1024 bytes. */
function storablePath(path: string): boolean {
  const bytes = Buffer.byteLength(path, "utf8");
  return bytes >= 1 && bytes <= 1024 && !/(^\/|^\.\.\/|\/\.\.\/|\/\.\.$|^\.\.$|\/\/)/u.test(path);
}

/** Projects used in counted conversations active in the window (the conversation's project). */
async function projectUses(tx: KaijuTx, teamId: string, since: string): Promise<ResourceCount[]> {
  const res = await tx.execute<UseRow>(sql`
    SELECT t.project_id::text AS key_a, NULL AS key_b, count(*) AS uses,
           count(DISTINCT t.owner_user_id) AS members, max(t.last_activity_at) AS last_at
      FROM threads t
     WHERE ${counted(teamId)} AND t.project_id IS NOT NULL AND t.last_activity_at >= ${since}
     GROUP BY t.project_id
    HAVING count(DISTINCT t.owner_user_id) >= ${SMART_STARTER_MIN_MEMBERS}`);
  return res.rows.map((r) => ({
    kind: "project" as const,
    projectId: r.key_a,
    path: null,
    connectorId: null,
    item: null,
    useCount: Number(r.uses),
    memberCount: Number(r.members),
    lastUsedAt: asDate(r.last_at),
  }));
}

/** Project files counted conversations read or wrote in the window (the thread-file map). */
async function projectFileUses(
  tx: KaijuTx,
  teamId: string,
  since: string,
): Promise<ResourceCount[]> {
  const res = await tx.execute<UseRow>(sql`
    SELECT l.project_id::text AS key_a, l.path AS key_b, count(DISTINCT t.id) AS uses,
           count(DISTINCT t.owner_user_id) AS members, max(l.last_at) AS last_at
      FROM thread_file_links l
      JOIN threads t ON t.team_id = l.team_id AND t.id = l.thread_id
     WHERE l.team_id = ${teamId} AND l.project_id IS NOT NULL AND l.deleted_at IS NULL
       AND l.last_at >= ${since} AND ${counted(teamId)}
     GROUP BY l.project_id, l.path
    HAVING count(DISTINCT t.owner_user_id) >= ${SMART_STARTER_MIN_MEMBERS}`);
  return res.rows
    .filter((r) => r.key_b !== null && storablePath(r.key_b))
    .map((r) => ({
      kind: "project_file" as const,
      projectId: r.key_a,
      path: r.key_b,
      connectorId: null,
      item: null,
      useCount: Number(r.uses),
      memberCount: Number(r.members),
      lastUsedAt: asDate(r.last_at),
    }));
}

type ToolUseRow = {
  readonly tool: string;
  readonly user_id: string;
  readonly thread_id: string;
  readonly last_at: Date | string;
};

/** The members and conversations that used a connector (or one of its tools), and when last. */
interface Tally {
  readonly members: Set<string>;
  readonly threads: Set<string>;
  last: Date;
}

const tallyOf = (map: Map<string, Tally>, key: string): Tally => {
  let t = map.get(key);
  if (!t) {
    t = { members: new Set(), threads: new Set(), last: new Date(0) };
    map.set(key, t);
  }
  return t;
};

/**
 * Connector use: tool results of connector tools in runs of counted conversations in the window,
 * counted only for tools pinned in a connector the Workspace has enabled (matched on the Pi tool
 * name the snapshot stores), so a tool name a sandbox reported but no admin approved is never
 * counted or stored. One row per connector and one per tool (`item`: the pinned upstream name).
 */
async function connectorUses(tx: KaijuTx, teamId: string, since: string): Promise<ResourceCount[]> {
  const pinned = await tx.execute<{ id: string; pi_name: string | null; name: string | null }>(sql`
    SELECT c.id, s.tool ->> 'pi_name' AS pi_name, s.tool ->> 'name' AS name
      FROM team_connectors tc
      JOIN connectors c ON c.id = tc.connector_id
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(c.tools_snapshot) = 'array' THEN c.tools_snapshot ELSE '[]'::jsonb END
      ) AS s(tool)
     WHERE tc.team_id = ${teamId} AND c.deleted_at IS NULL AND c.status = 'active'`);
  const byPiName = new Map<string, { readonly connectorId: string; readonly name: string }>();
  for (const t of pinned.rows) {
    if (t.pi_name && t.name) byPiName.set(t.pi_name, { connectorId: t.id, name: t.name });
  }
  if (byPiName.size === 0) return [];
  const res = await tx.execute<ToolUseRow>(sql`
    SELECT e.payload ->> 'tool' AS tool, t.owner_user_id AS user_id, t.id AS thread_id,
           max(e.created_at) AS last_at
      FROM runs r
      JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
      JOIN run_events e ON e.team_id = r.team_id AND e.run_id = r.id AND e.type = 'tool.result'
     WHERE r.team_id = ${teamId} AND r.created_at >= ${since} AND ${counted(teamId)}
       AND e.payload ->> 'tool' LIKE 'mcp\\_\\_%'
     GROUP BY 1, 2, 3`);
  const connectorsTally = new Map<string, Tally>();
  const tools = new Map<string, Tally>();
  for (const row of res.rows) {
    const tool = byPiName.get(row.tool);
    if (!tool) continue;
    const last = asDate(row.last_at);
    const add = (t: Tally) => {
      t.members.add(row.user_id);
      t.threads.add(row.thread_id);
      if (last > t.last) t.last = last;
    };
    add(tallyOf(connectorsTally, tool.connectorId));
    if (tool.name.length <= SMART_STARTER_ITEM_MAX) {
      add(tallyOf(tools, `${tool.connectorId}\u0000${tool.name}`));
    }
  }
  const rows = (map: Map<string, Tally>, withItem: boolean): ResourceCount[] =>
    [...map.entries()]
      .filter(([, t]) => t.members.size >= SMART_STARTER_MIN_MEMBERS)
      .map(([key, t]) => {
        const [connectorId = "", item = ""] = key.split("\u0000");
        return {
          kind: "connector" as const,
          projectId: null,
          path: null,
          connectorId,
          item: withItem ? item : null,
          useCount: t.threads.size,
          memberCount: t.members.size,
          lastUsedAt: t.last,
        };
      });
  return [...rows(connectorsTally, false), ...rows(tools, true)];
}

/** Resource popularity in the window (SS3, SSD9): only resources >= 3 distinct members used. */
export async function readResourceCounts(
  tx: KaijuTx,
  teamId: string,
  since: Date,
): Promise<ResourceCount[]> {
  const from = since.toISOString();
  const all = [
    ...(await projectUses(tx, teamId, from)),
    ...(await projectFileUses(tx, teamId, from)),
    ...(await connectorUses(tx, teamId, from)),
  ];
  return all
    .sort(
      (a, b) =>
        b.memberCount - a.memberCount ||
        b.useCount - a.useCount ||
        b.lastUsedAt.getTime() - a.lastUsedAt.getTime(),
    )
    .slice(0, SMART_STARTER_MAX_RESOURCES);
}
