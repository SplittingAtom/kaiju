import {
  BLANK_AGENT_POWERS,
  classifyAgentChange,
  type AgentChangeClassification,
  type AgentChangeUniverse,
  type AgentDefinition,
} from "@kaiju/agent-file";
import {
  and,
  eq,
  scanTeams,
  schedules,
  siteAgentRoster,
  teamAgentRoster,
  teamMembers,
  withTeam,
  WORKING_TEAM_STATES,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { AgentMemorySetting } from "@kaiju/protocol";
import { readApprovalFloor, strictestApprovalMode } from "../../policy/approval-floor.js";
import { AGENT_DEFAULT_APPROVAL_MODE, loadUniverse } from "../drafts/universe.js";
import type { AgentLocation, AgentRecord } from "../store.js";

/**
 * Where a published version goes and what it changes (KOBE-1033, Agent builder 5.9 items 1-3,
 * AB-7, AB-18, choices 6 and 13). One answer for the Publish… dialog and the gate, so the dialog
 * shows exactly what the server decides.
 */

export interface PublishReach {
  /** A personal agent that no team or the site runs on a roster following the latest version. */
  readonly ownerOnly: boolean;
  /** The team a team-owned agent belongs to. */
  readonly team: { readonly id: string; readonly name: string } | null;
  /** The gallery: every Workspace of the site. */
  readonly gallery: boolean;
  /** Team rosters whose active entry follows the latest version (by name: the owner put it there). */
  readonly rosterTeams: readonly { readonly id: string; readonly name: string }[];
  /** The site roster's active entry follows the latest version. */
  readonly siteRoster: boolean;
  /** Entries pinned to a version: not changed by this publish. */
  readonly pinned: readonly {
    readonly roster: "team" | "site";
    readonly teamName: string | null;
    readonly version: number;
  }[];
  /** Active schedules that run the agent: named per Workspace the member belongs to, else counted. */
  readonly schedules: {
    readonly total: number;
    readonly named: readonly { readonly teamName: string; readonly count: number }[];
    readonly elsewhere: number;
  };
}

/** Whether the version reaches a team or the site (choice 6), apart from widening. */
export const reachesTeamOrSite = (r: PublishReach): boolean =>
  r.team !== null || r.gallery || r.rosterTeams.length > 0 || r.siteRoster;

export interface PublishChanges {
  readonly classification: AgentChangeClassification;
  /** Text and identity fields that differ from the replaced version (names only). */
  readonly fields: readonly string[];
  readonly model: { readonly before: string | null; readonly after: string | null } | null;
}

/** The settings the classifier compares. */
interface PowerSide {
  readonly definition: AgentDefinition | null;
  readonly memory: AgentMemorySetting;
}

const TEXT_FIELDS = ["name", "role", "description", "icon", "starters", "skills"] as const;

/** The universe the classifier judges allowed tools over: the team's connectors, or none. */
export async function universeFor(
  db: KaijuDb,
  teamId: string | null,
): Promise<AgentChangeUniverse> {
  if (teamId !== null) return withTeam(db, teamId, (tx) => loadUniverse(tx, teamId));
  const floor = await db.transaction((tx) => readApprovalFloor(tx));
  return {
    connectorTools: [],
    defaultApprovalMode: strictestApprovalMode(AGENT_DEFAULT_APPROVAL_MODE, floor),
  };
}

/** What the new version changes against the one it replaces (5.9 item 2; 5.5 for powers). */
export function changesOf(
  before: PowerSide,
  after: PowerSide & { readonly definition: AgentDefinition },
  universe: AgentChangeUniverse,
): PublishChanges {
  const powersBefore = before.definition
    ? { frontmatter: before.definition.frontmatter, memory: before.memory }
    : BLANK_AGENT_POWERS(universe.defaultApprovalMode);
  const classification = classifyAgentChange(
    powersBefore,
    { frontmatter: after.definition.frontmatter, memory: after.memory },
    universe,
  );
  const b = (before.definition?.frontmatter ?? {}) as Record<string, unknown>;
  const a = after.definition.frontmatter as Record<string, unknown>;
  const same = (x: unknown, y: unknown) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
  const fields = [
    ...TEXT_FIELDS.filter((f) => !same(b[f], a[f])),
    ...((before.definition?.prompt ?? "") !== after.definition.prompt ? ["prompt"] : []),
  ];
  const model = same(b.model, a.model)
    ? null
    : {
        before: typeof b.model === "string" ? b.model : null,
        after: typeof a.model === "string" ? a.model : null,
      };
  return { classification, fields, model };
}

/** Active schedules of `agentId` in the visited team. */
async function schedulesIn(tx: KaijuTx, teamId: string, agentId: string): Promise<number> {
  const rows = await tx
    .select({ id: schedules.id })
    .from(schedules)
    .where(
      and(eq(schedules.teamId, teamId), eq(schedules.agentId, agentId), eq(schedules.active, true)),
    );
  return rows.length;
}

async function isMember(tx: KaijuTx, teamId: string, userId: string): Promise<boolean> {
  const rows = await tx
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
  return rows.length > 0;
}

/**
 * Where a new version of `agent` goes (5.9 item 1). Team-owned: its team and that team's
 * schedules. Personal and gallery: every working Workspace is visited (scanTeams) for roster
 * entries and schedules; schedules in Workspaces the member is not in are counted, not named
 * (choice 13). Must not run inside a team transaction.
 */
export async function reachOf(
  db: KaijuDb,
  location: AgentLocation,
  agent: Pick<AgentRecord, "id">,
  userId: string,
  teamName: (teamId: string) => Promise<string>,
): Promise<PublishReach> {
  if (location.scope === "team") {
    const count = await withTeam(db, location.teamId, (tx) =>
      schedulesIn(tx, location.teamId, agent.id),
    );
    const name = await teamName(location.teamId);
    return {
      ownerOnly: false,
      team: { id: location.teamId, name },
      gallery: false,
      rosterTeams: [],
      siteRoster: false,
      pinned: [],
      schedules: {
        total: count,
        named: count > 0 ? [{ teamName: name, count }] : [],
        elsewhere: 0,
      },
    };
  }
  const visited = await scanTeams(db, "publishReach", WORKING_TEAM_STATES, async (tx, team) => {
    const [entry] =
      location.scope === "personal"
        ? await tx
            .select({
              state: teamAgentRoster.state,
              versionRule: teamAgentRoster.versionRule,
              pinnedVersion: teamAgentRoster.pinnedVersion,
            })
            .from(teamAgentRoster)
            .where(
              and(eq(teamAgentRoster.teamId, team.id), eq(teamAgentRoster.siteAgentId, agent.id)),
            )
        : [];
    const count = await schedulesIn(tx, team.id, agent.id);
    if (!entry && count === 0) return undefined;
    return {
      team,
      entry: entry?.state === "active" ? entry : undefined,
      count,
      member: count > 0 ? await isMember(tx, team.id, userId) : false,
    };
  });
  const [site] =
    location.scope === "personal"
      ? await db
          .select({
            state: siteAgentRoster.state,
            versionRule: siteAgentRoster.versionRule,
            pinnedVersion: siteAgentRoster.pinnedVersion,
          })
          .from(siteAgentRoster)
          .where(eq(siteAgentRoster.siteAgentId, agent.id))
      : [];
  const activeSite = site?.state === "active" ? site : undefined;
  const rosterTeams = visited.flatMap((v) =>
    v.entry?.versionRule === "latest" ? [{ id: v.team.id, name: v.team.name }] : [],
  );
  const pinned = [
    ...visited.flatMap((v) =>
      v.entry?.versionRule === "pinned" && v.entry.pinnedVersion !== null
        ? [{ roster: "team" as const, teamName: v.team.name, version: v.entry.pinnedVersion }]
        : [],
    ),
    ...(activeSite?.versionRule === "pinned" && activeSite.pinnedVersion !== null
      ? [{ roster: "site" as const, teamName: null, version: activeSite.pinnedVersion }]
      : []),
  ];
  const siteRoster = activeSite?.versionRule === "latest";
  const named = visited.flatMap((v) =>
    v.count > 0 && v.member ? [{ teamName: v.team.name, count: v.count }] : [],
  );
  const total = visited.reduce((n, v) => n + v.count, 0);
  const gallery = location.scope === "gallery";
  return {
    ownerOnly: !gallery && rosterTeams.length === 0 && !siteRoster,
    team: null,
    gallery,
    rosterTeams,
    siteRoster,
    pinned,
    schedules: { total, named, elsewhere: total - named.reduce((n, s) => n + s.count, 0) },
  };
}
