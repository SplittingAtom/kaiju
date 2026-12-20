import type { AgentDefinition, AgentFrontmatter, AgentScenarioInput } from "@kaiju/agent-file";
import { AGENT_SLUG_MAX, isDangerousMode } from "@kaiju/agent-file";
import {
  and,
  eq,
  siteAgents,
  isNull,
  sql,
  teamAgents,
  withTeam,
  type AgentStatus,
  type AuditActor,
  type AgentVersionMemorySetting,
  type KaijuDb,
  type KaijuTx,
  pgCodeOf,
} from "@kaiju/db";
import { z } from "zod";
import { recordAudit } from "../audit/record.js";
import type { AgentScope } from "./access.js";
import { addScenarios } from "./scenarios/copy.js";

/**
 * Agent definitions in Postgres (spec D19). Team agents live in the team table `team_agents` and
 * are always read and written inside `withTeam`; personal and gallery agents live in the
 * site-wide `site_agents`, where every query is pinned to its scope (and, for personal
 * agents, to the owner). A row is the agent's editable draft; published versions, archive and
 * thread pins are `versions.ts` (KOBE-46).
 */

export interface AgentRecord {
  readonly id: string;
  readonly scope: AgentScope;
  readonly ownerUserId: string | null;
  readonly slug: string;
  readonly status: AgentStatus;
  readonly frontmatter: AgentFrontmatter;
  readonly prompt: string;
  readonly revision: number;
  readonly currentVersion: number | null;
  /** Set once an agent with versions is retired (KOBE-46): read-only, no new threads. */
  readonly archivedAt: Date | null;
  /** Provenance of a fork (KOBE-87): the source agent and the published version copied. */
  readonly forkedFromAgentId: string | null;
  readonly forkedFromVersion: number | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** The draft's memory setting (KOBE-1030); null: the current version's. */
  readonly draftMemory: AgentVersionMemorySetting | null;
  /** The agent turn holding the draft (KOBE-1030, Agent builder 5.2) and the team of its run. */
  readonly builderRunId: string | null;
  readonly builderTeamId: string | null;
}

/** Where an agent lives; every store call is confined to one location. */
export type AgentLocation =
  | { readonly scope: "team"; readonly teamId: string }
  | { readonly scope: "personal"; readonly ownerUserId: string }
  | { readonly scope: "gallery" };

/** Per-location caps on live (not archived) agents: keeps lists bounded without pagination. */
export const AGENT_CAPS: Readonly<Record<AgentScope, number>> = {
  team: 500,
  personal: 100,
  gallery: 100,
};

export type CreateError = "slug_taken" | "limit_reached";
export type UpdateError = "not_found" | "revision_mismatch" | "archived";
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

const columnsOf = (t: typeof teamAgents | typeof siteAgents) => ({
  draftMemory: t.draftMemory,
  builderRunId: t.builderRunId,
  id: t.id,
  ownerUserId: t.ownerUserId,
  slug: t.slug,
  status: t.status,
  frontmatter: t.frontmatter,
  prompt: t.prompt,
  revision: t.revision,
  currentVersion: t.currentVersion,
  archivedAt: t.archivedAt,
  forkedFromAgentId: t.forkedFromAgentId,
  forkedFromVersion: t.forkedFromVersion,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
});
export const TEAM = {
  ...columnsOf(teamAgents),
  // A team agent's turn runs in its own team.
  builderTeamId: sql<
    string | null
  >`CASE WHEN ${teamAgents.builderRunId} IS NULL THEN NULL ELSE ${teamAgents.teamId} END`,
};
export const SITE = { ...columnsOf(siteAgents), builderTeamId: siteAgents.builderTeamId };

export type Row = Omit<AgentRecord, "scope" | "frontmatter"> & {
  frontmatter: Record<string, unknown>;
};

export const toRecord = (scope: AgentScope, row: Row): AgentRecord => ({
  ...row,
  scope,
  // Written only after validation by @kaiju/agent-file.
  frontmatter: row.frontmatter as AgentFrontmatter,
});

const OWNER_ID = z.uuid();

/**
 * The only wall between users' personal agents: site_agents has no RLS (site-wide, D6), so
 * every site_agents query goes through here and a personal location must name a valid owner.
 */
export function siteWhere(location: Exclude<AgentLocation, { scope: "team" }>) {
  if (location.scope === "gallery") return eq(siteAgents.scope, "gallery");
  if (!OWNER_ID.safeParse(location.ownerUserId).success) {
    throw new Error("store: personal agents need an owner (a user id)");
  }
  return and(eq(siteAgents.scope, "personal"), eq(siteAgents.ownerUserId, location.ownerUserId));
}

/** How a definition arrived (audit): a JSON body, an imported agent file, a fork, or an adopt. */
export type AgentSource = "json" | "import" | "fork" | "adopt";

/** The team an agent's audit events belong to: team agents only (D6); others are site-level. */
export const auditTeam = (location: AgentLocation) =>
  location.scope === "team" ? location.teamId : null;

/** Runs `fn` in the right transaction: team-scoped (RLS) for team agents, plain otherwise. */
export function inLocation<T>(
  db: KaijuDb,
  location: AgentLocation,
  fn: (tx: KaijuTx) => Promise<T>,
) {
  return location.scope === "team"
    ? withTeam(db, location.teamId, fn)
    : db.transaction((tx) => fn(tx));
}

export async function listAgents(db: KaijuDb, location: AgentLocation): Promise<AgentRecord[]> {
  const rows: Row[] =
    location.scope === "team"
      ? await withTeam(db, location.teamId, (tx) => tx.select(TEAM).from(teamAgents))
      : await db.select(SITE).from(siteAgents).where(siteWhere(location));
  return rows
    .map((r) => toRecord(location.scope, r))
    .sort(
      (a, b) =>
        a.frontmatter.name.localeCompare(b.frontmatter.name) || a.slug.localeCompare(b.slug),
    );
}

/**
 * Finds an agent visible from the caller's active team: a team agent of that team, one of the
 * caller's own personal agents, or a gallery agent. Anything else is "not found" (no oracle).
 */
export async function findVisibleAgent(
  db: KaijuDb,
  caller: { teamId: string; userId: string },
  id: string,
): Promise<AgentRecord | null> {
  const team = await findAgent(db, { scope: "team", teamId: caller.teamId }, id);
  if (team) return team;
  return (
    (await findAgent(db, { scope: "personal", ownerUserId: caller.userId }, id)) ??
    (await findAgent(db, { scope: "gallery" }, id))
  );
}

export async function findAgent(
  db: KaijuDb,
  location: AgentLocation,
  id: string,
): Promise<AgentRecord | null> {
  const [row]: Row[] =
    location.scope === "team"
      ? await withTeam(db, location.teamId, (tx) =>
          tx.select(TEAM).from(teamAgents).where(eq(teamAgents.id, id)),
        )
      : await db
          .select(SITE)
          .from(siteAgents)
          .where(and(siteWhere(location), eq(siteAgents.id, id)));
  return row ? toRecord(location.scope, row) : null;
}

/** Picks `base`, or `base-2`, `base-3`, … when taken; null when nothing fits. */
export function pickSlug(taken: ReadonlySet<string>, base: string): string | null {
  if (!taken.has(base)) return base;
  for (let n = 2; n <= 999; n++) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, AGENT_SLUG_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return null;
}

export interface NewAgent {
  readonly definition: AgentDefinition;
  /** Explicit slug: taken → `slug_taken`. Otherwise `baseSlug` gets a numeric suffix if taken. */
  readonly slug?: string | undefined;
  readonly baseSlug: string;
  /** Creator (team agents) or owner (personal); ignored for gallery agents. */
  readonly ownerUserId: string | null;
  /** Audit: how the definition arrived, and the agent it was forked from. */
  readonly source?: AgentSource;
  readonly forkedFrom?: string;
  /** The published version of `forkedFrom` that was copied (null: it had none). */
  readonly forkedFromVersion?: number | null;
  /** A personal fork of team content stays in that team (KOBE-568, agents-roster AR8). */
  readonly boundTeamId?: string | null;
  /** Agent builder (KOBE-1034, spec §8): how a chat started it, and the run that did. */
  readonly via?: "interview" | "conversation";
  readonly runId?: string;
  /**
   * Test scenarios to give the new agent in the same transaction (KOBE-1032): an imported file's,
   * or a fork's or adopt's copy of the source's. `by` is who adds them.
   */
  readonly scenarios?: {
    readonly items: readonly AgentScenarioInput[];
    readonly by: string;
    readonly change: "imported" | "copied";
  };
}

export async function createAgent(
  db: KaijuDb,
  location: AgentLocation,
  input: NewAgent,
): Promise<Result<AgentRecord, CreateError>> {
  try {
    return await inLocation(db, location, (tx) => insertAgent(tx, location, input));
  } catch (err) {
    // Defensive: creates are serialized per location, so this needs a racing non-create write.
    if (pgCodeOf(err) === "23505") return { ok: false, error: "slug_taken" };
    throw err;
  }
}

/**
 * {@link createAgent} inside the caller's transaction (KOBE-568: adopt creates the agent and removes
 * the roster entry atomically). `tx` must be the location's transaction (`withTeam` for team agents).
 */
export async function insertAgent(
  tx: KaijuTx,
  location: AgentLocation,
  input: NewAgent,
): Promise<Result<AgentRecord, CreateError>> {
  // Serializes creates per location, so the cap and the picked slug can't race.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey(location)}, 0))`);
  const existing = await takenSlugs(tx, location);
  const taken = new Set(existing.map((r) => r.slug));
  // Archived agents keep their slug (exports and history name it) but not a slot (KOBE-46).
  const live = existing.filter((r) => r.archivedAt === null).length;
  if (live >= AGENT_CAPS[location.scope]) return { ok: false, error: "limit_reached" };
  const slug = input.slug ?? pickSlug(taken, input.baseSlug);
  if (slug === null || taken.has(slug)) return { ok: false, error: "slug_taken" };
  const values = {
    slug,
    frontmatter: input.definition.frontmatter,
    prompt: input.definition.prompt,
    forkedFromAgentId: input.forkedFrom ?? null,
    forkedFromVersion: input.forkedFromVersion ?? null,
  };
  const boundTeamId = location.scope === "personal" ? (input.boundTeamId ?? null) : null;
  const [row] =
    location.scope === "team"
      ? await tx
          .insert(teamAgents)
          .values({ ...values, teamId: location.teamId, ownerUserId: requireOwner(input) })
          .returning(TEAM)
      : await tx
          .insert(siteAgents)
          .values({
            ...values,
            scope: location.scope,
            ownerUserId: location.scope === "personal" ? location.ownerUserId : null,
            boundTeamId,
          })
          .returning(SITE);
  if (!row) throw new Error("agent insert returned no row");
  await auditDangerousChange(tx, location, row, false, input.definition);
  await recordAudit(tx, {
    action: "agent.created",
    teamId: auditTeam(location),
    target: {
      agentId: row.id,
      scope: location.scope,
      slug: row.slug,
      source: input.source ?? "json",
      ...(input.forkedFrom ? { forkedFrom: input.forkedFrom } : {}),
      ...(input.forkedFromVersion ? { forkedFromVersion: input.forkedFromVersion } : {}),
      ...(input.source === "fork" ? { boundTeamId } : {}),
      ...(input.via ? { via: input.via } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
    },
  });
  const record = toRecord(location.scope, row);
  if (input.scenarios && input.scenarios.items.length > 0) {
    await addScenarios(tx, location, record, input.scenarios.items, input.scenarios.by, {
      change: input.scenarios.change,
      teamId: auditTeam(location),
    });
  }
  return { ok: true, value: record };
}

/** `agent.dangerous_mode.changed` (AC1) when a write turns Dangerous mode on or off. */
export async function auditDangerousChange(
  tx: KaijuTx,
  location: AgentLocation,
  row: { readonly id: string; readonly slug: string },
  wasDangerous: boolean,
  definition: Pick<AgentDefinition, "frontmatter">,
  /** The actor outside a signed-in request (held edits applied at a run's end, KOBE-1030). */
  actor?: AuditActor,
): Promise<void> {
  const enabled = isDangerousMode(definition.frontmatter);
  if (enabled === wasDangerous) return;
  await recordAudit(tx, {
    ...(actor ? { actor } : {}),
    action: "agent.dangerous_mode.changed",
    teamId: auditTeam(location),
    target: { agentId: row.id, scope: location.scope, slug: row.slug, enabled },
  });
}

export function lockKey(location: AgentLocation): string {
  if (location.scope === "team") return `kobe.agents.team:${location.teamId}`;
  if (location.scope === "personal") return `kobe.agents.personal:${location.ownerUserId}`;
  return "kobe.agents.gallery";
}

function requireOwner(input: NewAgent): string {
  if (!input.ownerUserId) throw new Error("team agents need a creator");
  return input.ownerUserId;
}

async function takenSlugs(
  tx: KaijuTx,
  location: AgentLocation,
): Promise<{ slug: string; archivedAt: Date | null }[]> {
  return location.scope === "team"
    ? tx.select({ slug: teamAgents.slug, archivedAt: teamAgents.archivedAt }).from(teamAgents)
    : tx
        .select({ slug: siteAgents.slug, archivedAt: siteAgents.archivedAt })
        .from(siteAgents)
        .where(siteWhere(location));
}

/**
 * Replaces an agent's draft. With `expectedRevision`, only if nobody changed it since (the
 * client's If-Match); the revision then moves on by one.
 */
export async function updateAgent(
  db: KaijuDb,
  location: AgentLocation,
  id: string,
  definition: AgentDefinition,
  expectedRevision?: number,
  source: Exclude<AgentSource, "fork" | "adopt"> = "json",
  /** Runs in the same transaction after a successful update (KOBE-494: the Customized mark). */
  afterWrite?: (tx: KaijuTx) => Promise<void>,
): Promise<Result<AgentRecord, UpdateError>> {
  const set = {
    frontmatter: definition.frontmatter,
    prompt: definition.prompt,
    updatedAt: new Date(),
  };
  return inLocation(db, location, async (tx) => {
    // Dangerous mode (AC1) is audited when it turns on or off: read the draft it replaces.
    const before = await lockAgent(tx, location, id);
    const [row] =
      location.scope === "team"
        ? await tx
            .update(teamAgents)
            .set({ ...set, revision: sql`${teamAgents.revision} + 1` })
            .where(
              and(
                eq(teamAgents.id, id),
                isNull(teamAgents.archivedAt),
                expectedRevision === undefined
                  ? undefined
                  : eq(teamAgents.revision, expectedRevision),
              ),
            )
            .returning(TEAM)
        : await tx
            .update(siteAgents)
            .set({ ...set, revision: sql`${siteAgents.revision} + 1` })
            .where(
              and(
                siteWhere(location),
                eq(siteAgents.id, id),
                isNull(siteAgents.archivedAt),
                expectedRevision === undefined
                  ? undefined
                  : eq(siteAgents.revision, expectedRevision),
              ),
            )
            .returning(SITE);
    if (row) {
      await auditDangerousChange(
        tx,
        location,
        row,
        before !== null && isDangerousMode(before.frontmatter),
        definition,
      );
      await recordAudit(tx, {
        action: "agent.updated",
        teamId: auditTeam(location),
        target: {
          agentId: id,
          scope: location.scope,
          slug: row.slug,
          revision: row.revision,
          source,
        },
      });
      await afterWrite?.(tx);
      return { ok: true, value: toRecord(location.scope, row) };
    }
    const current = await lockAgent(tx, location, id);
    if (!current) return { ok: false, error: "not_found" };
    return { ok: false, error: current.archivedAt ? "archived" : "revision_mismatch" };
  });
}

/**
 * The agent row, locked (`FOR UPDATE`) for the rest of `tx`: publishes, rollbacks, archive and
 * delete of one agent serialize on it. Null when it doesn't exist in `location`.
 */
export async function lockAgent(
  tx: KaijuTx,
  location: AgentLocation,
  id: string,
): Promise<AgentRecord | null> {
  const [row]: Row[] =
    location.scope === "team"
      ? await tx.select(TEAM).from(teamAgents).where(eq(teamAgents.id, id)).for("update")
      : await tx
          .select(SITE)
          .from(siteAgents)
          .where(and(siteWhere(location), eq(siteAgents.id, id)))
          .for("update");
  return row ? toRecord(location.scope, row) : null;
}

/** Suspends or reactivates an agent (inventory, D19); null when it doesn't exist. */
export async function setAgentStatus(
  db: KaijuDb,
  location: AgentLocation,
  id: string,
  status: AgentStatus,
  /** KOBE-621: change only while the status is still this one (else null, nothing changes). */
  expected?: AgentStatus,
): Promise<AgentRecord | null> {
  return inLocation(db, location, async (tx) => {
    const [row] =
      location.scope === "team"
        ? await tx
            .update(teamAgents)
            .set({ status, updatedAt: new Date() })
            .where(
              and(
                eq(teamAgents.id, id),
                expected === undefined ? undefined : eq(teamAgents.status, expected),
              ),
            )
            .returning(TEAM)
        : await tx
            .update(siteAgents)
            .set({ status, updatedAt: new Date() })
            .where(
              and(
                siteWhere(location),
                eq(siteAgents.id, id),
                expected === undefined ? undefined : eq(siteAgents.status, expected),
              ),
            )
            .returning(SITE);
    if (!row) return null;
    await recordAudit(tx, {
      action: "agent.status_changed",
      teamId: auditTeam(location),
      target: { agentId: id, scope: location.scope, slug: row.slug, status },
    });
    return toRecord(location.scope, row);
  });
}
