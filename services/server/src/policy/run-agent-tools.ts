import { explicitToolNames } from "@kaiju/agent-file";
import { sql, type KaijuTx, type TeamRole } from "@kaiju/db";
import { toolManifestSchema, withCurrentNames } from "../agents/manifest.js";
import type { SiteRole } from "../authz/permissions.js";
import { CODEMODE_TOOL, MEMORY_TOOLS } from "@kaiju/protocol";
import { readRunMemoryPlan } from "../agents/run-memory.js";
import { mayUseDangerousMode } from "./dangerous-mode.js";

/**
 * The run's agent as the per-call policy check needs it (KOBE-481, KOBE-476), read inside the
 * run's team transaction on every call:
 *
 * - `toolsDeny`: the agent's own `tools.deny`, from the run's published version (its frozen
 *   manifest) or, for a draft's test chat, the draft. The engine denies a matching call in every
 *   mode, built-in or MCP.
 * - `toolsAllow` (KOBE-776): the agent's own `tools.allow`, from the same place. The engine
 *   refuses a call it limits and doesn't match (`agent_tool_deny`; `policy/agent-allow.ts`:
 *   connector tools whenever it is not empty, by their `mcp__<server>__<tool>` name; built-ins
 *   only when it names one). Empty or absent narrows nothing. It never removes a prompt.
 * - `dangerousTools`: when the published version is in Dangerous mode (AC1), the tools its
 *   `tools.allow` names one by one (never a glob). Empty unless the run is interactive (not
 *   scheduled, not a skill eval) and **whoever published that version** is still active and still
 *   a site admin or an admin of this team; otherwise the agent behaves as in its default mode.
 *   Drafts never run in Dangerous mode. The caller also requires an `auto` site floor.
 *
 * - KOBE-646: an agent version whose memory setting is `off` (for a test chat, the current
 *   version's) also denies the memory tools (`remember`, `recall`), the server's own line behind
 *   the sandbox, which lists them only when `run.start.memory` came.
 *
 * - KOBE-1076: `codemode` is denied unless the run's version (or draft) has it on, so a run without
 *   an agent never has it, whatever its sandbox loaded. Calls inside a script are decided like any.
 *
 * An unreadable version throws (the call is then denied).
 */
export interface RunAgentTools {
  readonly toolsAllow: readonly string[];
  readonly toolsDeny: readonly string[];
  readonly dangerousTools: readonly string[];
}

/** No agent: nothing narrowed, but codemode is an agent's setting (KOBE-1076). */
const NONE: RunAgentTools = { toolsAllow: [], toolsDeny: [CODEMODE_TOOL], dangerousTools: [] };

/** The deny entries with codemode's switch: only an explicit `true` in the agent file is on. */
const withCodemode = (deny: readonly string[], on: unknown): readonly string[] =>
  on === true ? deny : [...deny, CODEMODE_TOOL];

interface RunAgentRow extends Record<string, unknown> {
  readonly agent_scope: "team" | "personal" | "gallery" | null;
  readonly agent_id: string | null;
  readonly agent_version: number | null;
  readonly trigger: string;
  readonly skill_eval: boolean;
}

interface VersionRow extends Record<string, unknown> {
  readonly tool_manifest: unknown;
  readonly published_by: string | null;
  readonly codemode: unknown;
}

export async function loadRunAgentTools(
  tx: KaijuTx,
  run: { readonly teamId: string; readonly runId: string },
): Promise<RunAgentTools> {
  const tools = await agentTools(tx, run);
  const plan = await readRunMemoryPlan(tx, run);
  return plan.notes ? tools : { ...tools, toolsDeny: [...tools.toolsDeny, ...MEMORY_TOOLS] };
}

async function agentTools(
  tx: KaijuTx,
  run: { readonly teamId: string; readonly runId: string },
): Promise<RunAgentTools> {
  const res = await tx.execute<RunAgentRow>(sql`
    SELECT t.agent_scope, t.agent_id, r.agent_version, r.trigger, t.skill_eval
      FROM runs r JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
     WHERE r.team_id = ${run.teamId} AND r.id = ${run.runId}`);
  const row = res.rows[0];
  if (!row || row.agent_scope === null || row.agent_id === null) return NONE;
  if (row.agent_version === null) {
    return {
      ...(await draftTools(tx, run.teamId, row.agent_scope, row.agent_id)),
      dangerousTools: [],
    };
  }
  const version =
    row.agent_scope === "team"
      ? await tx.execute<VersionRow>(sql`
          SELECT tool_manifest, published_by, frontmatter->'codemode' AS codemode FROM team_agent_versions
           WHERE team_id = ${run.teamId} AND agent_id = ${row.agent_id}
             AND version = ${row.agent_version}`)
      : await tx.execute<VersionRow>(sql`
          SELECT tool_manifest, published_by, frontmatter->'codemode' AS codemode FROM site_agent_versions
           WHERE agent_id = ${row.agent_id} AND version = ${row.agent_version}`);
  const found = version.rows[0];
  const parsed = toolManifestSchema.safeParse(withCurrentNames(found?.tool_manifest));
  if (!found || !parsed.success) throw new Error("the run's agent version can't be read");
  const manifest = parsed.data;
  const dangerous =
    manifest.approval_mode.dangerous === true &&
    row.trigger === "user" &&
    !row.skill_eval &&
    found.published_by !== null &&
    (await stillAdmin(tx, run.teamId, found.published_by));
  return {
    toolsAllow: manifest.tools_allow,
    toolsDeny: withCodemode(manifest.tools_deny, found.codemode),
    dangerousTools: dangerous ? explicitToolNames(manifest.tools_allow) : [],
  };
}

interface DraftRow extends Record<string, unknown> {
  readonly allow: unknown;
  readonly deny: unknown;
  readonly codemode: unknown;
}

/**
 * A draft's `tools.allow` and `tools.deny` (a test chat runs the draft; its frontmatter was
 * validated on save). A missing draft or a malformed allow list throws (every call is denied);
 * deny entries that aren't strings are dropped.
 */
async function draftTools(
  tx: KaijuTx,
  teamId: string,
  scope: "team" | "personal" | "gallery",
  agentId: string,
): Promise<Pick<RunAgentTools, "toolsAllow" | "toolsDeny">> {
  const res =
    scope === "team"
      ? await tx.execute<DraftRow>(sql`
          SELECT frontmatter->'tools'->'allow' AS allow, frontmatter->'tools'->'deny' AS deny,
                 frontmatter->'codemode' AS codemode
            FROM team_agents WHERE team_id = ${teamId} AND id = ${agentId}`)
      : await tx.execute<DraftRow>(sql`
          SELECT frontmatter->'tools'->'allow' AS allow, frontmatter->'tools'->'deny' AS deny,
                 frontmatter->'codemode' AS codemode
            FROM site_agents WHERE id = ${agentId}`);
  const row = res.rows[0];
  // As the published path: an unreadable agent throws, and the call is denied.
  if (!row) throw new Error("the run's agent draft can't be read");
  const allow = row.allow;
  // A malformed allow list never means "no limit": it refuses every call (fail closed).
  if (
    allow !== null &&
    allow !== undefined &&
    (!Array.isArray(allow) || !allow.every((d) => typeof d === "string"))
  ) {
    throw new Error("the run's agent draft has an unreadable tools.allow");
  }
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((d): d is string => typeof d === "string") : [];
  return { toolsAllow: strings(allow), toolsDeny: withCodemode(strings(row.deny), row.codemode) };
}

/** The publisher is active and a site admin or an admin of this team, now (AC1). */
async function stillAdmin(tx: KaijuTx, teamId: string, userId: string): Promise<boolean> {
  const res = await tx.execute<{
    active: boolean;
    team_role: TeamRole | null;
    site_role: SiteRole;
  }>(sql`
    SELECT u.deactivated_at IS NULL AS active,
           (SELECT role FROM team_members WHERE team_id = ${teamId} AND user_id = u.id) AS team_role,
           (SELECT role FROM site_roles WHERE user_id = u.id) AS site_role
      FROM users u WHERE u.id = ${userId}`);
  const row = res.rows[0];
  return row !== undefined && row.active && mayUseDangerousMode(row.team_role, row.site_role);
}
