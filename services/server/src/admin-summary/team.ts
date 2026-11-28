import { withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { TeamPermission } from "../authz/permissions.js";
import {
  approvalFigures,
  providerErrors,
  runFigures,
  teamBudgetFigures,
  toolCallFigures,
  topSkills,
  usageFigures,
  windowsAt,
  type SummaryWindows,
} from "./queries.js";
import { settleTile, type Tile, type TileData, type TeamTileKind } from "./tiles.js";

interface TeamTileDef<K extends TeamTileKind> {
  readonly kind: K;
  /** The permission the tile's detail page checks. */
  readonly permission: TeamPermission;
  readonly href: string;
  readonly load: (tx: KaijuTx, teamId: string, w: SummaryWindows) => Promise<TileData[K]>;
}

const def = <K extends TeamTileKind>(d: TeamTileDef<K>): TeamTileDef<K> => d;

/**
 * The Workspace console home's tiles (KOBE-852), in display order. Each reads only this team's
 * rows: inside `withTeam()` (RLS) and with `team_id` named in every query.
 */
export const TEAM_TILES = [
  def({
    kind: "runs",
    permission: "team.members.manage",
    href: "/admin/team/usage",
    load: (tx, teamId, w) => runFigures(tx, teamId, w),
  }),
  def({
    kind: "failures",
    permission: "team.audit.read",
    // Interrupted, cancelled and budget-stopped runs are audited (category run).
    href: "/admin/team/audit?category=run",
    load: async (tx, teamId, w) => {
      const runs = await runFigures(tx, teamId, w);
      const calls = await toolCallFigures(tx, teamId, w);
      return {
        day: { ...runs.day, ...calls.day },
        week: { ...runs.week, ...calls.week },
      };
    },
  }),
  def({
    kind: "usage",
    permission: "team.budgets.manage",
    href: "/admin/team/usage",
    load: async (tx, teamId, w) => {
      const u = await usageFigures(tx, teamId, w);
      const strip = ({ calls, tokens, costUsd }: typeof u.day) => ({ calls, tokens, costUsd });
      return {
        day: strip(u.day),
        week: strip(u.week),
        budget: await teamBudgetFigures(tx, teamId, w.now),
      };
    },
  }),
  def({
    kind: "approvals",
    permission: "team.audit.read",
    href: "/admin/team/audit?category=approval",
    load: (tx, teamId, w) => approvalFigures(tx, teamId, w),
  }),
  def({
    kind: "provider_errors",
    permission: "team.budgets.manage",
    href: "/admin/team/usage",
    load: async (tx, teamId, w) => {
      const u = await usageFigures(tx, teamId, w);
      return {
        day: { calls: u.day.calls, errors: u.day.providerErrors },
        week: { calls: u.week.calls, errors: u.week.providerErrors },
        providers: await providerErrors(tx, teamId, w),
      };
    },
  }),
  def({
    kind: "top_skills",
    permission: "team.skills.installs.manage",
    href: "/admin/team/skills",
    load: async (tx, teamId, w) => ({ skills: await topSkills(tx, teamId, w) }),
  }),
] as const;

/** Whether the caller may see any tile (else the endpoint is a 403). */
export function anyTeamTile(permissions: ReadonlySet<TeamPermission>): boolean {
  return TEAM_TILES.some((t) => permissions.has(t.permission));
}

/**
 * The tiles `permissions` allow, in one team transaction with a savepoint per tile: a tile whose
 * query fails comes back as an error and the others still load.
 */
export async function teamSummary(
  db: KaijuDb,
  teamId: string,
  permissions: ReadonlySet<TeamPermission>,
  onError: (kind: string, err: unknown) => void,
  now: Date = new Date(),
): Promise<Tile[]> {
  const w = windowsAt(now);
  const allowed = TEAM_TILES.filter((t) => permissions.has(t.permission));
  return withTeam(db, teamId, async (tx) => {
    const out: Tile[] = [];
    for (const t of allowed) {
      const load = t.load as (tx: KaijuTx, teamId: string, w: SummaryWindows) => Promise<never>;
      out.push(
        await settleTile(
          t.kind,
          t.href,
          () => tx.transaction((sp) => load(sp, teamId, w)),
          onError,
        ),
      );
    }
    return out;
  });
}
