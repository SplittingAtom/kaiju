import { sql } from "@kaiju/db";
import type { AgentLocation } from "../store.js";

type SQL = ReturnType<typeof sql>;

/**
 * Where an agent draft's builder state lives (KOBE-1030, Agent builder 6.1, choice 1): a team
 * agent's in the team tables (`team_agent_draft_*`, always named with `team_id` and read inside the
 * caller's `withTeam`), a personal or gallery agent's in the site-wide twins (`site_agent_draft_*`)
 * beside `site_agents`, whose rows the server confines exactly as it confines `site_agents` (every
 * caller resolved the agent through its location first). The table names are fixed here, never
 * taken from input.
 */
export type DraftKey =
  | { readonly scope: "team"; readonly teamId: string; readonly agentId: string }
  | { readonly scope: "site"; readonly agentId: string };

export function draftKeyOf(location: AgentLocation, agentId: string): DraftKey {
  return location.scope === "team"
    ? { scope: "team", teamId: location.teamId, agentId }
    : { scope: "site", agentId };
}

const TABLES = {
  team: {
    revisions: sql.raw(`"team_agent_draft_revisions"`),
    blobs: sql.raw(`"team_agent_draft_blobs"`),
    held: sql.raw(`"team_agent_draft_held_changes"`),
  },
  site: {
    revisions: sql.raw(`"site_agent_draft_revisions"`),
    blobs: sql.raw(`"site_agent_draft_blobs"`),
    held: sql.raw(`"site_agent_draft_held_changes"`),
  },
} as const;

export const tablesOf = (key: DraftKey) => TABLES[key.scope];

/** The key columns of a row, for an INSERT's column list. */
export const keyColumns = (key: DraftKey): SQL =>
  key.scope === "team" ? sql.raw(`team_id, agent_id`) : sql.raw(`agent_id`);

/** The key values, matching {@link keyColumns}. */
export const keyValues = (key: DraftKey): SQL =>
  key.scope === "team" ? sql`${key.teamId}, ${key.agentId}` : sql`${key.agentId}`;

/** The draft's rows (`alias.` prefixed when given). */
export function ofDraft(key: DraftKey, alias?: string): SQL {
  const p = alias ? sql.raw(`${alias}.`) : sql.raw("");
  return key.scope === "team"
    ? sql`${p}team_id = ${key.teamId} AND ${p}agent_id = ${key.agentId}`
    : sql`${p}agent_id = ${key.agentId}`;
}

/** Two rows of the same draft (correlated subqueries). */
export function sameDraft(key: DraftKey, a: string, b: string): SQL {
  const cols = key.scope === "team" ? ["team_id", "agent_id"] : ["agent_id"];
  return sql.raw(cols.map((c) => `${a}.${c} = ${b}.${c}`).join(" AND "));
}
