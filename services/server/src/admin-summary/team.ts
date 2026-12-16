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
import { approvalTrend, runTrends, usageTrends, type TrendWindow } from "./trends.js";
import { settleTile, type Tile, type TileData, type TeamTileKind } from "./tiles.js";

interface TeamTileDef<K extends TeamTileKind> {
  readonly kind: K;
  /** The permission the tile's detail page checks. */
  readonly permission: TeamPermission;
  readonly href: string;
  readonly load: (c: LoadContext) => Promise<TileData[K]>;
}

/**
 * What a tile's load reads: its savepoint, the team, the windows, and the figures two tiles share
 * (runs: Conversations and Failures; usage: Tokens and Provider errors), each queried at most once
 * per summary (review L5).
 */
interface LoadContext {
  readonly tx: KaijuTx;
  readonly teamId: string;
  readonly w: SummaryWindows;
  readonly trend: TrendWindow;
  readonly runs: () => ReturnType<typeof runFigures>;
  readonly usage: () => ReturnType<typeof usageFigures>;
  /** The daily series (KOBE-978), shared the same way. */
  readonly runTrends: () => ReturnType<typeof runTrends>;
  readonly usageTrends: () => ReturnType<typeof usageTrends>;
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
    load: async (c) => ({ ...(await c.runs()), trend: (await c.runTrends()).runs }),
  }),
  def({
    kind: "failures",
    permission: "team.audit.read",
    // Interrupted, cancelled and budget-stopped runs are audited (category run).
    href: "/admin/team/audit?category=run",
    load: async (c) => {
      const runs = await c.runs();
      const calls = await toolCallFigures(c.tx, c.teamId, c.w);
      return {
        day: { ...runs.day, ...calls.day },
        week: { ...runs.week, ...calls.week },
        trend: (await c.runTrends()).failedRuns,
      };
    },
  }),
  def({
    kind: "usage",
    permission: "team.budgets.manage",
    href: "/admin/team/usage",
    load: async (c) => {
      const u = await c.usage();
      const strip = ({ calls, tokens, costUsd }: typeof u.day) => ({ calls, tokens, costUsd });
      return {
        day: strip(u.day),
        week: strip(u.week),
        budget: await teamBudgetFigures(c.tx, c.teamId, c.w.now),
        trend: (await c.usageTrends()).costUsd,
      };
    },
  }),
  def({
    kind: "approvals",
    permission: "team.audit.read",
    href: "/admin/team/audit?category=approval",
    load: async (c) => ({
      ...(await approvalFigures(c.tx, c.teamId, c.w)),
      trend: await approvalTrend(c.tx, c.teamId, c.trend),
    }),
  }),
  def({
    kind: "provider_errors",
    permission: "team.budgets.manage",
    href: "/admin/team/usage",
    load: async (c) => {
      const u = await c.usage();
      return {
        day: { calls: u.day.calls, errors: u.day.providerErrors },
        week: { calls: u.week.calls, errors: u.week.providerErrors },
        providers: await providerErrors(c.tx, c.teamId, c.w),
        trend: (await c.usageTrends()).providerErrors,
      };
    },
  }),
  def({
    kind: "top_skills",
    permission: "team.skills.installs.manage",
    href: "/admin/team/skills",
    load: async (c) => ({ skills: await topSkills(c.tx, c.teamId, c.w) }),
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
  trend: TrendWindow,
  now: Date = new Date(),
): Promise<Tile[]> {
  const w = windowsAt(now);
  const allowed = TEAM_TILES.filter((t) => permissions.has(t.permission));
  return withTeam(db, teamId, async (tx) => {
    // The first tile to need a shared figure queries it in its own savepoint; later ones reuse it.
    let runs: ReturnType<typeof runFigures> | undefined;
    let usage: ReturnType<typeof usageFigures> | undefined;
    let rt: ReturnType<typeof runTrends> | undefined;
    let ut: ReturnType<typeof usageTrends> | undefined;
    const out: Tile[] = [];
    for (const t of allowed) {
      const load = t.load as (c: LoadContext) => Promise<never>;
      out.push(
        await settleTile(
          t.kind,
          t.href,
          () =>
            tx.transaction((sp) =>
              load({
                tx: sp,
                teamId,
                w,
                trend,
                runs: () => (runs ??= runFigures(sp, teamId, w)),
                usage: () => (usage ??= usageFigures(sp, teamId, w)),
                runTrends: () => (rt ??= runTrends(sp, teamId, trend)),
                usageTrends: () => (ut ??= usageTrends(sp, teamId, trend)),
              }),
            ),
          onError,
        ),
      );
    }
    return out;
  });
}
