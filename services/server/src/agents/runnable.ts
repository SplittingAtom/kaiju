import { AGENT_SLUG_MAX } from "@kaiju/agent-file";
import {
  and,
  eq,
  inArray,
  siteAgents,
  siteAgentVersions,
  or,
  teamAgents,
  teamAgentSuspensions,
  teamAgentVersions,
  withTeam,
  type AgentScope,
  type KaijuDb,
} from "@kaiju/db";
import { z } from "zod";
import { canPinAgent } from "./versions.js";
import { isDefaultNewThreadAgent, teamDefaultAgentId } from "./default-agent.js";
import { lentAgents, siteVisibleIn } from "./roster-resolution.js";
import { SITE, TEAM, toRecord, type AgentRecord } from "./store.js";
import { manifestIsDangerous } from "./manifest.js";
import { versionIcon } from "./version-icon.js";

/**
 * Agents the caller can start a chat with from the active team (KOBE-122): the same set a new
 * thread can pin (`findPinnableAgent` + `unavailable` in `versions.ts`): the team's agents, the
 * caller's own personal agents (bound ones only in their team) and the gallery, plus other
 * members' agents on the team or site roster at the entry's version (KOBE-567, AR9), that are
 * active (not suspended, site-wide or for this team), not archived, published and available. Read-only, paginated by (slug, id), `team_id`
 * explicit on top of `withTeam()`. Every member-visible field (name, description, icon, model,
 * starters) is the *current version's*, since that is what a new thread gets: never the agent's
 * unpublished draft (KOBE-901, KOBE-905). An agent whose version can't be read is left out.
 */

export const RUNNABLE_PAGE_DEFAULT = 50;
export const RUNNABLE_PAGE_MAX = 200;

const CURSOR = new RegExp(
  `^([a-z0-9-]{1,${AGENT_SLUG_MAX}}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`,
);

export const runnableQuerySchema = z
  .object({
    cursor: z.string().regex(CURSOR).optional(),
    limit: z
      .string()
      .regex(/^[1-9][0-9]{0,2}$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(RUNNABLE_PAGE_MAX))
      .optional(),
  })
  .strict();

export interface RunnableAgent {
  readonly id: string;
  readonly scope: AgentScope;
  readonly slug: string;
  /** Stable gallery key (gallery agents only): clients identify built-ins by it, not by name. */
  readonly galleryKey?: string;
  /** The agent a new conversation starts with (`isDefaultNewThreadAgent`, KOBE-458); one at most. */
  readonly default?: true;
  readonly name: string;
  readonly description?: string;
  readonly icon?: string;
  /** Model the current version pins (alias or id); null → the user's model choice applies. */
  readonly model: string | null;
  /** The current version's conversation starters (D19; KOBE-222: the welcome screen's chips). */
  readonly starters: readonly string[];
  readonly currentVersion: number;
  /**
   * The current version is an admin's Dangerous agent (AC1): its allowed tools run without asking.
   * Shown as a badge in the picker and composer; whether it applies is decided per call.
   */
  readonly dangerous?: true;
  /**
   * The roster the picker groups it under (AR15, KOBE-571): the caller's own agents `personal`,
   * team-owned agents and team roster entries `team`, gallery agents and site roster entries
   * `site`.
   */
  readonly group: RunnableGroup;
}

export type RunnableGroup = "personal" | "team" | "site";

export interface RunnablePage {
  readonly agents: readonly RunnableAgent[];
  readonly nextCursor: string | null;
}

/** A published agent: `version` is its current version. */
interface Published {
  readonly agent: AgentRecord;
  readonly version: number;
}

const afterCursor = ({ agent }: Published, cursor: string | undefined): boolean => {
  const m = cursor ? CURSOR.exec(cursor) : null;
  const [, slug = "", id = ""] = m ?? [];
  if (!m) return true;
  return agent.slug > slug || (agent.slug === slug && agent.id > id);
};

/** Agents a new thread may pin (the shared rule in `versions.ts`), with their version. */
const published = (agent: AgentRecord): Published[] =>
  canPinAgent(agent) && agent.currentVersion !== null
    ? [{ agent, version: agent.currentVersion }]
    : [];

export async function listRunnableAgents(
  db: KaijuDb,
  viewer: { teamId: string; userId: string },
  query: z.infer<typeof runnableQuerySchema>,
): Promise<RunnablePage> {
  const limit = query.limit ?? RUNNABLE_PAGE_DEFAULT;
  return withTeam(db, viewer.teamId, async (tx) => {
    const team = await tx.select(TEAM).from(teamAgents).where(eq(teamAgents.teamId, viewer.teamId));
    const site = await tx
      .select({ ...SITE, scope: siteAgents.scope, galleryKey: siteAgents.galleryKey })
      .from(siteAgents)
      .where(siteVisibleIn(viewer));
    const galleryKeys = new Map(
      site.flatMap((r) => (r.galleryKey === null ? [] : [[r.id, r.galleryKey] as const])),
    );
    const suspended = new Set(
      (
        await tx
          .select({ id: teamAgentSuspensions.agentId })
          .from(teamAgentSuspensions)
          .where(eq(teamAgentSuspensions.teamId, viewer.teamId))
      ).map((r) => r.id),
    );
    // The team's suspension is part of the effective status, as in `findPinnableAgent`.
    const effective = (a: AgentRecord): AgentRecord =>
      suspended.has(a.id) ? { ...a, status: "suspended" } : a;
    const lent = await lentAgents(tx, viewer);
    const lentGroup = new Map(lent.map((l) => [l.record.id, l.lending.entry.target]));
    const all = [
      ...team.flatMap((r) => published(effective(toRecord("team", r)))),
      ...site.flatMap(({ scope, galleryKey: _key, ...r }) =>
        published(effective(toRecord(scope, r))),
      ),
      // Other members' agents lent by the team or site roster, at the entry's version (AR9).
      ...lent.flatMap((l) => published(l.record)),
    ];
    const groupOf = (a: AgentRecord): RunnableGroup =>
      a.scope === "team"
        ? "team"
        : a.scope === "gallery"
          ? "site"
          : (lentGroup.get(a.id) ?? "personal");
    const records = all
      .filter((p) => afterCursor(p, query.cursor))
      .sort((a, b) =>
        a.agent.slug !== b.agent.slug
          ? a.agent.slug < b.agent.slug
            ? -1
            : 1
          : a.agent.id < b.agent.id
            ? -1
            : 1,
      );
    const page = records.slice(0, limit);
    const last = page.at(-1);
    const details = await versionDetails(tx, page);
    const teamDefault = await teamDefaultAgentId(tx, viewer.teamId);
    // Checked against every runnable agent, not this page: never a second default across pages.
    const defaultId =
      teamDefault !== null && all.some((p) => p.agent.id === teamDefault) ? teamDefault : null;
    const isDefault = (a: AgentRecord) =>
      defaultId !== null
        ? a.id === defaultId
        : isDefaultNewThreadAgent({ scope: a.scope, galleryKey: galleryKeys.get(a.id) });
    return {
      agents: page.flatMap((p) => {
        const d = details.get(p.agent.id);
        return d
          ? [toRunnable(p, d, galleryKeys.get(p.agent.id), isDefault(p.agent), groupOf(p.agent))]
          : [];
      }),
      nextCursor: records.length > limit && last ? `${last.agent.slug}:${last.agent.id}` : null,
    };
  });
}

type Tx = Parameters<Parameters<typeof withTeam>[2]>[0];

interface VersionDetails {
  /** The version's name and description (KOBE-905), not the unpublished draft's. */
  readonly name: string;
  readonly description?: string;
  readonly model: string | null;
  readonly starters: readonly string[];
  readonly dangerous: boolean;
  /** The version's icon (KOBE-901), not the unpublished draft's. */
  readonly icon: string | null;
}

/** The member-visible fields of each agent's current version (one query per table). */
async function versionDetails(
  tx: Tx,
  page: readonly Published[],
): Promise<Map<string, VersionDetails>> {
  const out = new Map<string, VersionDetails>();
  for (const [t, inTable] of [
    [teamAgentVersions, page.filter((p) => p.agent.scope === "team")],
    [siteAgentVersions, page.filter((p) => p.agent.scope !== "team")],
  ] as const) {
    if (inTable.length === 0) continue;
    const rows = await tx
      .select({ agentId: t.agentId, frontmatter: t.frontmatter, toolManifest: t.toolManifest })
      .from(t)
      .where(
        and(
          inArray(
            t.agentId,
            inTable.map((p) => p.agent.id),
          ),
          or(...inTable.map((p) => and(eq(t.agentId, p.agent.id), eq(t.version, p.version)))),
        ),
      );
    for (const r of rows) {
      const { name, description, model, starters, icon } = r.frontmatter as {
        name?: unknown;
        description?: unknown;
        model?: unknown;
        starters?: unknown;
        icon?: unknown;
      };
      if (typeof name !== "string") continue;
      out.set(r.agentId, {
        name,
        ...(typeof description === "string" ? { description } : {}),
        model: typeof model === "string" ? model : null,
        starters: Array.isArray(starters)
          ? starters.filter((s): s is string => typeof s === "string")
          : [],
        dangerous: manifestIsDangerous(r.toolManifest),
        icon: versionIcon(icon),
      });
    }
  }
  return out;
}

const toRunnable = (
  { agent: a, version }: Published,
  details: VersionDetails,
  galleryKey: string | undefined,
  isDefault: boolean,
  group: RunnableGroup,
): RunnableAgent => ({
  id: a.id,
  scope: a.scope,
  slug: a.slug,
  ...(a.scope === "gallery" && galleryKey !== undefined ? { galleryKey } : {}),
  ...(isDefault ? { default: true as const } : {}),
  name: details.name,
  ...(details.description !== undefined ? { description: details.description } : {}),
  ...(details.icon ? { icon: details.icon } : {}),
  model: details.model,
  starters: details.starters,
  currentVersion: version,
  ...(details.dangerous ? { dangerous: true as const } : {}),
  group,
});
