import {
  AGENT_SCENARIOS_MAX,
  and,
  asc,
  eq,
  inArray,
  siteAgentScenarios,
  sql,
  teamAgentScenarios,
  type KaijuTx,
} from "@kaiju/db";
import type { AgentScenarioInput } from "@kaiju/agent-file";
import { pgCodeOf } from "@kaiju/db";
import type { AgentLocation } from "../store.js";

// An agent's test scenarios (KOBE-1032, spec agent-builder 5.7, AB-21): stored with the agent's
// tenancy, a team agent's in `team_agent_scenarios` (inside the team's `withTeam`), a personal or
// gallery agent's in `site_agent_scenarios`. Every function runs in the caller's transaction for
// the agent's location (`inLocation`), after the caller checked that the member may edit the agent.
// The 25-per-agent cap is a trigger; it is checked here first for a clear refusal.

export interface AgentScenario {
  readonly id: string;
  readonly agentId: string;
  readonly title: string;
  readonly prompt: string;
  readonly expected: string | null;
  readonly position: number;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedBy: string;
  readonly updatedAt: Date;
}

export type ScenarioWriteError = "scenario_limit" | "scenario_not_found";
export type ScenarioResult<T> = { ok: true; value: T } | { ok: false; error: ScenarioWriteError };

/** A scenario change from the API: `expected: null` clears it. */
export interface ScenarioPatch {
  readonly title?: string | undefined;
  readonly prompt?: string | undefined;
  readonly expected?: string | null | undefined;
  readonly position?: number | undefined;
}

const tableOf = (location: AgentLocation) =>
  location.scope === "team" ? teamAgentScenarios : siteAgentScenarios;

const COLUMNS = (t: typeof teamAgentScenarios | typeof siteAgentScenarios) => ({
  id: t.id,
  agentId: t.agentId,
  title: t.title,
  prompt: t.prompt,
  expected: t.expected,
  position: t.position,
  createdBy: t.createdBy,
  createdAt: t.createdAt,
  updatedBy: t.updatedBy,
  updatedAt: t.updatedAt,
});

function whereAgent(location: AgentLocation, agentId: string) {
  return location.scope === "team"
    ? and(eq(teamAgentScenarios.teamId, location.teamId), eq(teamAgentScenarios.agentId, agentId))
    : eq(siteAgentScenarios.agentId, agentId);
}

function whereOne(location: AgentLocation, agentId: string, id: string) {
  return location.scope === "team"
    ? and(whereAgent(location, agentId), eq(teamAgentScenarios.id, id))
    : and(whereAgent(location, agentId), eq(siteAgentScenarios.id, id));
}

/** The agent's scenarios in list order. */
export async function listScenarios(
  tx: KaijuTx,
  location: AgentLocation,
  agentId: string,
): Promise<AgentScenario[]> {
  const t = tableOf(location);
  return tx
    .select(COLUMNS(t))
    .from(t)
    .where(whereAgent(location, agentId))
    .orderBy(asc(t.position), asc(t.createdAt), asc(t.id));
}

/** Serializes scenario writes per agent (the trigger's own lock, taken first). */
async function lockAgentScenarios(tx: KaijuTx, agentId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kaiju.agent-scenarios:${agentId}`}, 0))`,
  );
}

const isCapViolation = (err: unknown) =>
  pgCodeOf(err) === "23514" &&
  /at most 25 scenarios/.test(err instanceof Error ? err.message : String(err));

export async function createScenario(
  tx: KaijuTx,
  location: AgentLocation,
  agentId: string,
  input: AgentScenarioInput & { readonly position?: number | undefined },
  userId: string,
): Promise<ScenarioResult<AgentScenario>> {
  await lockAgentScenarios(tx, agentId);
  const existing = await listScenarios(tx, location, agentId);
  if (existing.length >= AGENT_SCENARIOS_MAX) return { ok: false, error: "scenario_limit" };
  const position = Math.min(input.position ?? existing.length, AGENT_SCENARIOS_MAX - 1);
  const values = {
    agentId,
    title: input.title,
    prompt: input.prompt,
    expected: input.expected ?? null,
    position,
    createdBy: userId,
    updatedBy: userId,
  };
  try {
    const [row] =
      location.scope === "team"
        ? await tx
            .insert(teamAgentScenarios)
            .values({ ...values, teamId: location.teamId })
            .returning(COLUMNS(teamAgentScenarios))
        : await tx.insert(siteAgentScenarios).values(values).returning(COLUMNS(siteAgentScenarios));
    if (!row) throw new Error("scenario insert returned no row");
    return { ok: true, value: row };
  } catch (err) {
    if (isCapViolation(err)) return { ok: false, error: "scenario_limit" };
    throw err;
  }
}

export async function updateScenario(
  tx: KaijuTx,
  location: AgentLocation,
  agentId: string,
  id: string,
  patch: ScenarioPatch,
  userId: string,
): Promise<ScenarioResult<AgentScenario>> {
  const set = {
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.prompt === undefined ? {} : { prompt: patch.prompt }),
    ...(patch.expected === undefined ? {} : { expected: patch.expected }),
    ...(patch.position === undefined ? {} : { position: patch.position }),
    updatedBy: userId,
    updatedAt: new Date(),
  };
  const [row] =
    location.scope === "team"
      ? await tx
          .update(teamAgentScenarios)
          .set(set)
          .where(whereOne(location, agentId, id))
          .returning(COLUMNS(teamAgentScenarios))
      : await tx
          .update(siteAgentScenarios)
          .set(set)
          .where(whereOne(location, agentId, id))
          .returning(COLUMNS(siteAgentScenarios));
  return row ? { ok: true, value: row } : { ok: false, error: "scenario_not_found" };
}

export async function deleteScenario(
  tx: KaijuTx,
  location: AgentLocation,
  agentId: string,
  id: string,
): Promise<boolean> {
  const t = tableOf(location);
  const res = await tx
    .delete(t)
    .where(whereOne(location, agentId, id))
    .returning({ id: t.id });
  return res.length > 0;
}

/**
 * Replaces the agent's scenarios with `inputs` in order (an import or a copy). At most 25: the
 * caller validated the list (the agent file's schema caps it too).
 */
export async function replaceScenarios(
  tx: KaijuTx,
  location: AgentLocation,
  agentId: string,
  inputs: readonly AgentScenarioInput[],
  userId: string,
): Promise<AgentScenario[]> {
  if (inputs.length > AGENT_SCENARIOS_MAX) throw new Error("too many scenarios");
  await lockAgentScenarios(tx, agentId);
  const t = tableOf(location);
  await tx.delete(t).where(whereAgent(location, agentId));
  if (inputs.length === 0) return [];
  const values = inputs.map((s, position) => ({
    agentId,
    title: s.title,
    prompt: s.prompt,
    expected: s.expected ?? null,
    position,
    createdBy: userId,
    updatedBy: userId,
  }));
  return location.scope === "team"
    ? tx
        .insert(teamAgentScenarios)
        .values(values.map((v) => ({ ...v, teamId: location.teamId })))
        .returning(COLUMNS(teamAgentScenarios))
    : tx.insert(siteAgentScenarios).values(values).returning(COLUMNS(siteAgentScenarios));
}

/** Some of the agent's scenarios by id (all of them when `ids` is undefined), in list order. */
export async function scenariosById(
  tx: KaijuTx,
  location: AgentLocation,
  agentId: string,
  ids: readonly string[] | undefined,
): Promise<AgentScenario[]> {
  if (ids === undefined) return listScenarios(tx, location, agentId);
  if (ids.length === 0) return [];
  const t = tableOf(location);
  return tx
    .select(COLUMNS(t))
    .from(t)
    .where(and(whereAgent(location, agentId), inArray(t.id, [...ids])))
    .orderBy(asc(t.position), asc(t.createdAt), asc(t.id));
}

/** A scenario as an agent file carries it (export, copy). */
export const scenarioInput = (s: AgentScenario): AgentScenarioInput => ({
  title: s.title,
  prompt: s.prompt,
  ...(s.expected === null ? {} : { expected: s.expected }),
});

/** The API view of a scenario. */
export const scenarioView = (s: AgentScenario) => ({
  id: s.id,
  title: s.title,
  prompt: s.prompt,
  expected: s.expected,
  position: s.position,
  createdBy: s.createdBy,
  createdAt: s.createdAt.toISOString(),
  updatedBy: s.updatedBy,
  updatedAt: s.updatedAt.toISOString(),
});
