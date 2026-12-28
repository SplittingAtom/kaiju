import {
  GIT_CONVERSION_FAILURES,
  MARK_READ_IDS_MAX,
  type GitConversionFailure,
  type ListNotificationsQuery,
  type ListNotificationsResponse,
  type MarkNotificationsReadBody,
  type MarkNotificationsReadResponse,
  CONNECTOR_TASK_NOTIFICATION_MESSAGE_MAX,
  type Notification,
  type NotificationKind,
  type SchedulePausedBy,
} from "@kaiju/protocol";
import { sql, withTeam, type KaijuDb, type KaijuTx, makeCursorCodec } from "@kaiju/db";
import { z } from "zod";
import { FAILURE_MESSAGES } from "../git/conversion/refusals.js";

/**
 * The caller's notifications in the active team (KOBE-179; contract in KOBE-176): every query is
 * in `withTeam()` (RLS) and names the caller's `user_id`, so nobody reads or marks anyone
 * else's. Schedule rows whose schedule was deleted since (`schedule_id` set null) are left out:
 * the contract requires the schedule id. Skill rows (KOBE-338) name a catalog skill instead.
 */
export interface Viewer {
  readonly teamId: string;
  readonly userId: string;
}

/** Opaque keyset cursor: the last row's `created_at` (microseconds, as text) and id. */
const cursorSchema = z.strictObject({
  t: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)
    // A real instant (no month 13 or 30 February): Postgres would refuse the cast with a 500.
    .refine((t) => {
      const ms = `${t.slice(0, 23)}Z`;
      const d = new Date(ms);
      return !Number.isNaN(d.getTime()) && d.toISOString() === ms;
    }),
  i: z.uuid(),
});
type Cursor = z.infer<typeof cursorSchema>;

const noticeCursor = makeCursorCodec(cursorSchema);

export function encodeCursor(cursor: Cursor): string {
  return noticeCursor.encode(cursor);
}

/** The cursor, or null when it is not one this server issued. */
export function decodeCursor(raw: string): Cursor | null {
  return noticeCursor.decode(raw) ?? null;
}

type Row = {
  id: string;
  kind: NotificationKind;
  schedule_id: string | null;
  thread_id: string | null;
  run_id: string | null;
  skipped_count: number | null;
  paused_by: SchedulePausedBy | null;
  skill_id: string | null;
  skill_name: string | null;
  skill_semver: string | null;
  actor_name: string | null;
  subject_name: string | null;
  team_role: "team_admin" | "contributor" | "member" | null;
  memory_scope: "team" | "site" | null;
  memory_object_id: string | null;
  related_kind: NotificationKind | null;
  item_count: number | null;
  project_id: string | null;
  git_conversion_id: string | null;
  git_project_id: string | null;
  project_name: string | null;
  git_repository: string | null;
  git_failure: string | null;
  git_connection_id: string | null;
  git_connection_name: string | null;
  git_expires_at: Date | string | null;
  connector_task_id: string | null;
  connector_name: string | null;
  task_failure: Notification["task_failure"] | null;
  task_message: string | null;
  delete_after: Date | string | null;
  /** `agent.roster.*` (KOBE-1146, KOBE-1148): the agent, its name, the roster and the version. */
  agent_id: string | null;
  agent_name: string | null;
  agent_roster: "team" | "site" | null;
  agent_version: number | null;
  /** `connector.input.answered` (KOBE-986): from the request Kaiju answered. */
  input_connector: string | null;
  input_tool: string | null;
  input_kind: "form" | "confirm" | "url" | null;
  input_status: string | null;
  input_reason: string | null;
  read_at: Date | null;
  created_at: Date;
  created_key: string;
};

const iso = (d: Date | string) => new Date(d).toISOString();

function toNotification(row: Row): Notification {
  return {
    notification_id: row.id,
    kind: row.kind,
    schedule_id: row.schedule_id,
    thread_id: row.thread_id,
    run_id: row.run_id,
    ...(row.skipped_count !== null && row.skipped_count > 0
      ? { skipped_count: row.skipped_count }
      : {}),
    ...(row.paused_by !== null ? { paused_by: row.paused_by } : {}),
    ...(row.skill_id !== null && row.skill_name !== null
      ? { skill_id: row.skill_id, skill_name: row.skill_name }
      : {}),
    ...(row.skill_semver !== null ? { skill_semver: row.skill_semver } : {}),
    ...(row.actor_name !== null ? { actor_name: row.actor_name } : {}),
    ...(row.subject_name !== null ? { subject_name: row.subject_name } : {}),
    ...(row.team_role !== null ? { team_role: row.team_role } : {}),
    ...(row.memory_scope !== null ? { memory_scope: row.memory_scope } : {}),
    ...(row.memory_object_id !== null ? { memory_object_id: row.memory_object_id } : {}),
    ...(row.related_kind !== null
      ? { related_kind: row.related_kind as NonNullable<Notification["related_kind"]> }
      : {}),
    ...(row.item_count !== null ? { item_count: row.item_count } : {}),
    ...(row.project_id !== null ? { project_id: row.project_id } : {}),
    ...gitFields(row),
    ...inputFields(row),
    ...taskFields(row),
    ...(row.delete_after !== null ? { delete_after: iso(row.delete_after) } : {}),
    ...agentFields(row),
    read_at: row.read_at === null ? null : iso(row.read_at),
    created_at: iso(row.created_at),
  };
}

/**
 * What a git notification names (KOBE-819): a conversion its attempt, project and repository and,
 * when it failed, the code and the same member-safe words the Convert to repo dialog shows (never
 * the stored detail, which may quote the host); an expiry its connection's name and the expiry.
 */
function gitFields(row: Row): Partial<Notification> {
  if (row.git_conversion_id !== null && row.git_repository !== null) {
    const failure = row.git_failure === null ? null : failureOf(row.git_failure);
    return {
      git_conversion_id: row.git_conversion_id,
      git_repository: row.git_repository,
      ...(row.git_project_id !== null ? { project_id: row.git_project_id } : {}),
      ...(row.project_name !== null ? { project_name: row.project_name } : {}),
      ...(failure !== null
        ? { git_failure: failure, git_failure_message: FAILURE_MESSAGES[failure] }
        : {}),
    };
  }
  if (
    row.git_connection_id !== null &&
    row.git_connection_name !== null &&
    row.git_expires_at !== null
  ) {
    return {
      git_connection_id: row.git_connection_id,
      git_connection_name: row.git_connection_name,
      git_expires_at: iso(row.git_expires_at),
    };
  }
  return {};
}

const INPUT_REASONS: readonly string[] = [
  "secret_fields",
  "url_not_allowed",
  "unsupported_request",
  "unattended",
  "remembered_approval",
  "allow_rule",
  "not_shown",
];

/**
 * What a `connector.input.answered` names (KOBE-986): the connector, Pi's tool name, the kind of
 * request and how Kaiju answered it. Never the request's text.
 */
function inputFields(row: Row): Partial<Notification> {
  if (row.kind !== "connector.input.answered" || row.input_connector === null) return {};
  return {
    connector_name: row.input_connector,
    ...(row.input_tool === null ? {} : { tool: row.input_tool }),
    ...(row.input_kind === null ? {} : { input_mode: row.input_kind }),
    input_action: row.input_status === "accepted" ? "accept" : "decline",
    ...(row.input_reason !== null && INPUT_REASONS.includes(row.input_reason)
      ? { input_reason: row.input_reason as NonNullable<Notification["input_reason"]> }
      : {}),
  };
}

/**
 * What a connector task notice names (KOBE-1024): the task, its connector and why it ended (the
 * stored failure code; for the upstream's own failure also its short words, cut). Never a result.
 */
function taskFields(row: Row): Partial<Notification> {
  if (row.connector_task_id === null) return {};
  const message =
    row.kind === "mcp.task.failed" && row.task_failure === "task_failed"
      ? (row.task_message ?? "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, CONNECTOR_TASK_NOTIFICATION_MESSAGE_MAX)
      : "";
  return {
    connector_task_id: row.connector_task_id,
    ...(row.connector_name !== null && row.connector_name !== ""
      ? { connector_name: row.connector_name }
      : {}),
    ...(row.task_failure !== null ? { task_failure: row.task_failure } : {}),
    ...(message !== "" ? { task_message: message } : {}),
  };
}

/** What an agents roster notice names (KOBE-1146, KOBE-1148): never the agent's definition. */
function agentFields(row: Row): Partial<Notification> {
  if (row.agent_id === null || row.agent_roster === null) return {};
  const name = (row.agent_name ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return {
    agent_id: row.agent_id,
    agent_roster: row.agent_roster,
    ...(name !== "" ? { agent_name: name } : {}),
    ...(row.agent_version !== null && row.kind === "agent.roster.pinned_behind"
      ? { agent_version: row.agent_version }
      : {}),
  };
}

const failureOf = (code: string): GitConversionFailure =>
  (GIT_CONVERSION_FAILURES as readonly string[]).includes(code)
    ? (code as GitConversionFailure)
    : "internal_error";

// A deletion notice (KOBE-790) names the day its Workspace will be deleted; a cancel removes the
// notices with that day, so one without it is never listed.
// team-walker-ok: the notification's own Workspace (`team_id` of the row), one team.
const deleteAfter = sql`(SELECT t.delete_after FROM teams t WHERE t.id = notifications.team_id)`;

// A schedule notification needs its schedule (the contract names it); a skill notification
// (KOBE-338) names a catalog skill instead, and a Site admin's new version (KOBE-495) its version
// and the admin; a team notification (KOBE-638) the admin and, for team admins, the member; a
// memory notification (KOBE-645) what its kind names.
const mine = (v: Viewer) =>
  sql`team_id = ${v.teamId} AND user_id = ${v.userId}
    AND (schedule_id IS NOT NULL
      OR kind IN ('skill.member_add.blocked', 'skill.version.site_published')
      OR kind LIKE 'team.%' OR kind LIKE 'memory.%' OR kind LIKE 'git.%' OR kind LIKE 'mcp.task.%'
      OR kind = 'connector.input.answered' OR kind LIKE 'agent.roster.%')
    AND (kind NOT LIKE 'team.deletion.%' OR ${deleteAfter} IS NOT NULL)`;

async function unreadCount(tx: KaijuTx, v: Viewer): Promise<number> {
  const res = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM notifications WHERE ${mine(v)} AND read_at IS NULL`);
  return res.rows[0]?.n ?? 0;
}

/** Newest first; `cursor` must come from `decodeCursor` (null = first page). */
export async function listNotifications(
  db: KaijuDb,
  v: Viewer,
  query: Omit<ListNotificationsQuery, "cursor">,
  cursor: Cursor | null,
): Promise<ListNotificationsResponse> {
  return withTeam(db, v.teamId, async (tx) => {
    const res = await tx.execute<Row>(sql`
      SELECT id, kind, schedule_id, thread_id, run_id, skipped_count, paused_by, skill_id,
             (SELECT r.name FROM registry_skills r WHERE r.id = notifications.skill_id)
               AS skill_name,
             skill_semver,
             (SELECT u.name FROM users u WHERE u.id = notifications.actor_user_id) AS actor_name,
             (SELECT u.name FROM users u WHERE u.id = notifications.subject_user_id)
               AS subject_name,
             team_role, memory_scope, memory_object_id, related_kind, item_count, project_id,
             git_conversion_id, git_failure, git_connection_id, git_expires_at,
             CASE WHEN kind LIKE 'team.deletion.%' THEN ${deleteAfter} END AS delete_after,
             (SELECT c.organization || '/' || c.repository_name FROM git_conversions c
               WHERE c.team_id = notifications.team_id AND c.id = notifications.git_conversion_id)
               AS git_repository,
             (SELECT c.project_id FROM git_conversions c
               WHERE c.team_id = notifications.team_id AND c.id = notifications.git_conversion_id)
               AS git_project_id,
             (SELECT p.name FROM git_conversions c
                JOIN projects p ON p.team_id = c.team_id AND p.id = c.project_id
               WHERE c.team_id = notifications.team_id AND c.id = notifications.git_conversion_id)
               AS project_name,
             (SELECT g.display_name FROM git_connections g
               WHERE g.team_id = notifications.team_id AND g.id = notifications.git_connection_id)
               AS git_connection_name,
             (SELECT e.request->>'connector' FROM mcp_elicitations e
               WHERE e.team_id = notifications.team_id AND e.id = notifications.elicitation_id)
               AS input_connector,
             (SELECT e.tool FROM mcp_elicitations e
               WHERE e.team_id = notifications.team_id AND e.id = notifications.elicitation_id)
               AS input_tool,
             (SELECT e.request->>'kind' FROM mcp_elicitations e
               WHERE e.team_id = notifications.team_id AND e.id = notifications.elicitation_id)
               AS input_kind,
             (SELECT e.status FROM mcp_elicitations e
               WHERE e.team_id = notifications.team_id AND e.id = notifications.elicitation_id)
               AS input_status,
             (SELECT e.reason FROM mcp_elicitations e
               WHERE e.team_id = notifications.team_id AND e.id = notifications.elicitation_id)
               AS input_reason,
             agent_id, agent_roster, agent_version,
             (SELECT COALESCE(a.frontmatter->>'name', a.slug) FROM site_agents a
               WHERE a.id = notifications.agent_id) AS agent_name,
             connector_task_id,
             (SELECT c.name FROM connector_tasks ct JOIN connectors c ON c.id = ct.connector_id
               WHERE ct.team_id = notifications.team_id AND ct.id = notifications.connector_task_id)
               AS connector_name,
             (SELECT ct.failure FROM connector_tasks ct
               WHERE ct.team_id = notifications.team_id AND ct.id = notifications.connector_task_id)
               AS task_failure,
             (SELECT ct.status_message FROM connector_tasks ct
               WHERE ct.team_id = notifications.team_id AND ct.id = notifications.connector_task_id)
               AS task_message,
             read_at, created_at,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_key
        FROM notifications
       WHERE ${mine(v)}
         ${query.unread ? sql`AND read_at IS NULL` : sql``}
         ${cursor ? sql`AND (created_at, id) < (${cursor.t}::timestamptz, ${cursor.i}::uuid)` : sql``}
       ORDER BY created_at DESC, id DESC
       LIMIT ${query.limit + 1}`);
    const page = res.rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      notifications: page.map(toNotification),
      unread_count: await unreadCount(tx, v),
      next_cursor:
        res.rows.length > query.limit && last
          ? encodeCursor({ t: last.created_key, i: last.id })
          : null,
    };
  });
}

/** Marks the caller's listed (or all) notifications read; already-read ones are not counted. */
export async function markNotificationsRead(
  db: KaijuDb,
  v: Viewer,
  body: MarkNotificationsReadBody,
): Promise<MarkNotificationsReadResponse> {
  const ids = (body.notification_ids ?? []).slice(0, MARK_READ_IDS_MAX);
  return withTeam(db, v.teamId, async (tx) => {
    const res = await tx.execute(sql`
      UPDATE notifications SET read_at = now()
       WHERE ${mine(v)} AND read_at IS NULL
         ${
           body.all
             ? sql``
             : sql`AND id IN (${sql.join(
                 ids.map((id) => sql`${id}::uuid`),
                 sql`, `,
               )})`
         }`);
    return { updated: res.rowCount ?? 0, unread_count: await unreadCount(tx, v) };
  });
}
