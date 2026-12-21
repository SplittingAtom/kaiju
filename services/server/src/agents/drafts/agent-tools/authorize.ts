import { AGENT_DRAFT_AGENT_RESULT_MAX_BYTES } from "@kaiju/protocol";
import { getMembership, sql, withTeam, type KaijuDb, type TeamRole } from "@kaiju/db";
import { agentAccess, canCreateAgent } from "../../access.js";
import { findVisibleAgent, type AgentLocation, type AgentRecord } from "../../store.js";

/**
 * Who an agent draft tool call acts for, and on what (KOBE-1034, Agent builder 5.6, AB-1, §7).
 * This file is the one place the agent draft tools are authorized; every tool calls
 * {@link agentToolContext} first and reaches an agent only through {@link editableAgent} (or
 * {@link mayCreateDraft} to start one). The connection's gate has already checked the capability,
 * the run lease and the allowed call (`sandbox-wire/agent-draft-tool.ts`); this re-checks against
 * server state:
 *
 * - the run is this member's own active, interactive message run (a member's send: never a
 *   scheduled run, never a builder test chat, Workbench test chat, skill eval, scenario run or
 *   Orbit execution, which all run in their own flagged threads), and the member is still in the
 *   team;
 * - an agent is reached only if the member may edit it today (`agentAccess(...).edit`: their own
 *   personal agent, a team agent of this team they created or, as a team admin, any). Gallery
 *   agents are edited in the Site console only, so they are not reachable here; anything else is
 *   "not found" (no existence oracle);
 * - a new draft needs `team.personal.create` (`canCreateAgent(role, "personal")`).
 *
 * What a tool may then do with the agent is the drafts service's rule (AGB-1): widenings only as
 * pending changes, never Dangerous mode, never publish, assign, propose, confirm or dismiss.
 */

/** Where an agent's draft tool call acts: the connection's member and the checked run. */
export interface AgentToolTarget {
  readonly teamId: string;
  readonly userId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly toolCallId: string;
}

/** The member a checked call acts for. */
export interface AgentToolContext extends AgentToolTarget {
  readonly db: KaijuDb;
  readonly role: TeamRole;
}

/** A tool's answer: the JSON the model gets, or an error (and, when audited, why). */
export type AgentToolOutcome =
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      /** Set when the refusal is a security event the caller audits. */
      readonly refusal?: "run_not_active" | "not_own_run" | "not_interactive";
    };

export type AgentToolFailure = Extract<AgentToolOutcome, { ok: false }>;

export const refused = (
  code: string,
  message: string,
  refusal?: AgentToolFailure["refusal"],
): AgentToolFailure => ({ ok: false, code, message, ...(refusal ? { refusal } : {}) });

interface RunRow extends Record<string, unknown> {
  status: string;
  kind: string;
  trigger: string;
  owner_user_id: string;
  is_test: boolean;
  skill_test: boolean;
  skill_eval: boolean;
  scheduled: boolean;
}

/**
 * The member's context for this call after the server's own run checks (see the module comment).
 * Refusals of a foreign, ended or non-interactive run carry `refusal` so the gate audits them.
 */
export async function agentToolContext(
  db: KaijuDb,
  target: AgentToolTarget,
): Promise<{ readonly ok: true; readonly ctx: AgentToolContext } | AgentToolFailure> {
  const res = await withTeam(db, target.teamId, (tx) =>
    tx.execute<RunRow>(sql`
      SELECT r.status, r.kind, r.trigger, t.owner_user_id, t.is_test, t.skill_test, t.skill_eval,
             (t.schedule_id IS NOT NULL) AS scheduled
        FROM runs r JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
       WHERE r.team_id = ${target.teamId} AND r.id = ${target.runId}
         AND t.team_id = ${target.teamId} AND r.thread_id = ${target.threadId}`),
  );
  const row = res.rows[0];
  if (!row || (row.status !== "running" && row.status !== "waiting_approval"))
    return refused("not_allowed", "The run has ended, so nothing was done.", "run_not_active");
  if (row.owner_user_id !== target.userId || row.kind !== "message")
    return refused(
      "not_allowed",
      "Agent drafts work only in your own conversations.",
      "not_own_run",
    );
  if (row.trigger !== "user" || row.scheduled)
    return refused(
      "not_allowed",
      "Agent drafts are never changed by a scheduled run.",
      "not_interactive",
    );
  if (row.is_test || row.skill_test || row.skill_eval)
    return refused(
      "not_allowed",
      "A test chat, scenario run or eval never changes or tests agent drafts.",
      "not_interactive",
    );
  const role = await getMembership(db, target.teamId, target.userId);
  if (role === null) return refused("forbidden", "You are no longer a member of this team.");
  return { ok: true, ctx: { ...target, db, role } };
}

export const AGENT_NOT_FOUND =
  "No agent with that id that you may edit. Call read_agent_draft without agent_id to list this conversation's drafts.";

/** An agent the member may edit (AB-1), and where it lives; null otherwise (no oracle). */
export async function editableAgent(
  ctx: Pick<AgentToolContext, "db" | "teamId" | "userId" | "role">,
  agentId: string,
): Promise<{ readonly agent: AgentRecord; readonly location: AgentLocation } | null> {
  const agent = await findVisibleAgent(ctx.db, { teamId: ctx.teamId, userId: ctx.userId }, agentId);
  if (!agent || agent.scope === "gallery") return null;
  if (!agentAccess({ userId: ctx.userId, role: ctx.role }, agent).edit) return null;
  const location: AgentLocation =
    agent.scope === "team"
      ? { scope: "team", teamId: ctx.teamId }
      : { scope: "personal", ownerUserId: ctx.userId };
  return { agent, location };
}

/** Whether the member may start a personal draft here (`team.personal.create`). */
export const mayCreateDraft = (ctx: AgentToolContext): boolean =>
  canCreateAgent(ctx.role, "personal");

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/**
 * Keeps a result under {@link AGENT_DRAFT_AGENT_RESULT_MAX_BYTES} (the kaiju-tools reply line is
 * 64 KiB): the long texts named in `texts` are cut, longest first, and listed in `truncated`;
 * anything still too large is replaced by a short note.
 */
export function fitResult(
  result: Record<string, unknown>,
  texts: readonly string[] = [],
): Record<string, unknown> {
  let out = { ...result };
  const truncated: string[] = [];
  const byLength = [...texts].sort(
    (a, b) => String(out[b] ?? "").length - String(out[a] ?? "").length,
  );
  for (const key of byLength) {
    if (size(out) <= AGENT_DRAFT_AGENT_RESULT_MAX_BYTES) break;
    const value = out[key];
    if (typeof value !== "string") continue;
    const over = size(out) - AGENT_DRAFT_AGENT_RESULT_MAX_BYTES + 256;
    out = { ...out, [key]: value.slice(0, Math.max(0, value.length - over)) };
    truncated.push(key);
  }
  if (truncated.length > 0) out = { ...out, truncated };
  return size(out) <= AGENT_DRAFT_AGENT_RESULT_MAX_BYTES
    ? out
    : { note: "The answer was too large to return; ask for fewer parts." };
}
