import { scanTeams, VISIBLE_TEAM_STATES, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { siteRoleAllows, type SiteRole } from "../authz/permissions.js";
import { worstStatus } from "../system-health/checks.js";
import { readLatestHealth } from "../system-health/latest.js";
import {
  approvalFigures,
  runFigures,
  siteBudgetFigures,
  usageFigures,
  windowsAt,
  type ApprovalFigures,
  type RunFigures,
  type SummaryWindows,
  type UsageWithHour,
  type Windowed,
} from "./queries.js";
import { roundUsd } from "@kaiju/protocol";
import {
  approvalTrend,
  runTrends,
  sumTrends,
  usageTrends,
  type RunTrends,
  type Trend,
  type TrendWindow,
  type UsageTrends,
} from "./trends.js";
import { settleTile, type SiteTileKind, type Tile, type WorkspaceRow } from "./tiles.js";

/** Workspaces with fewer runs in 7 days are left out of the failure-rate ranking (noise). */
export const MIN_RUNS_FOR_RATE = 5;
export const TOP_WORKSPACES = 5;
/** The System health page (KOBE-931, SH-4) the tile links to. */
export const SYSTEM_HEALTH_HREF: string | null = "/admin/site/health";

const SITE_TILE_ACCESS: Readonly<Record<SiteTileKind, Parameters<typeof siteRoleAllows>[1]>> = {
  runs: "site.usage.read",
  failures: "site.usage.read",
  usage: "site.usage.read",
  approvals: "site.usage.read",
  provider_errors: "site.usage.read",
  workspaces: "site.usage.read",
  // KOBE-928: the System health permission (Owner and Admins).
  system_health: "site.health.view",
};

const HREFS: Readonly<Record<SiteTileKind, string | null>> = {
  runs: "/admin/site/usage",
  failures: "/admin/site/teams",
  usage: "/admin/site/usage",
  approvals: "/admin/site/audit",
  provider_errors: "/admin/site/usage",
  workspaces: "/admin/site/usage",
  system_health: SYSTEM_HEALTH_HREF,
};

export function siteTilesFor(siteRole: SiteRole): SiteTileKind[] {
  return (Object.keys(SITE_TILE_ACCESS) as SiteTileKind[]).filter((k) =>
    siteRoleAllows(siteRole, SITE_TILE_ACCESS[k]),
  );
}

/** One team's figures; a part that failed is undefined (its tiles then show "couldn't load"). */
interface TeamFigures {
  readonly teamId: string;
  readonly name: string;
  readonly runs?: Windowed<RunFigures>;
  readonly usage?: UsageWithHour;
  readonly approvals?: Windowed<ApprovalFigures>;
  readonly runTrends?: RunTrends;
  readonly usageTrends?: UsageTrends;
  readonly approvalTrend?: Trend;
}

/** Visits every team (`scanTeams()`, RLS per team), each part in its own savepoint. */
async function scanFigures(
  db: KaijuDb,
  w: SummaryWindows,
  trend: TrendWindow,
  onError: (kind: string, err: unknown) => void,
): Promise<TeamFigures[]> {
  const part = async <T>(kind: string, tx: KaijuTx, load: (sp: KaijuTx) => Promise<T>) => {
    try {
      return await tx.transaction(load);
    } catch (err) {
      onError(kind, err);
      return undefined;
    }
  };
  return scanTeams(db, "siteSummary", VISIBLE_TEAM_STATES, async (tx, team) => {
    const runs = await part("runs", tx, (sp) => runFigures(sp, team.id, w));
    const usage = await part("usage", tx, (sp) => usageFigures(sp, team.id, w));
    const approvals = await part("approvals", tx, (sp) => approvalFigures(sp, team.id, w));
    const rt = await part("runs_trend", tx, (sp) => runTrends(sp, team.id, trend));
    const ut = await part("usage_trend", tx, (sp) => usageTrends(sp, team.id, trend));
    const at = await part("approvals_trend", tx, (sp) => approvalTrend(sp, team.id, trend));
    return {
      teamId: team.id,
      name: team.name,
      ...(runs ? { runs } : {}),
      ...(usage ? { usage } : {}),
      ...(approvals ? { approvals } : {}),
      ...(rt ? { runTrends: rt } : {}),
      ...(ut ? { usageTrends: ut } : {}),
      ...(at ? { approvalTrend: at } : {}),
    };
  });
}

/** Throws when any team's part failed, so the tile shows "couldn't load" rather than a short sum. */
function all<T>(
  teams: readonly TeamFigures[] | null,
  pick: (t: TeamFigures) => T | undefined,
): T[] {
  if (teams === null) throw new Error("the Workspace scan failed");
  return teams.map((t) => {
    const v = pick(t);
    if (v === undefined) throw new Error("a team's figures failed to load");
    return v;
  });
}

const sumRuns = (xs: readonly RunFigures[]): RunFigures => ({
  runs: xs.reduce((a, x) => a + x.runs, 0),
  conversations: xs.reduce((a, x) => a + x.conversations, 0),
  failedRuns: xs.reduce((a, x) => a + x.failedRuns, 0),
});

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

export function topWorkspaces(teams: readonly TeamFigures[]): {
  bySpend: WorkspaceRow[];
  byFailureRate: WorkspaceRow[];
} {
  const rows = teams.map((t): WorkspaceRow => {
    const runs = t.runs?.week.runs ?? 0;
    const failedRuns = t.runs?.week.failedRuns ?? 0;
    return {
      teamId: t.teamId,
      name: t.name,
      runs,
      failedRuns,
      failureRate: runs === 0 ? null : Math.round((failedRuns / runs) * 1000) / 1000,
      costUsd: t.usage?.week.costUsd ?? 0,
    };
  });
  const bySpend = rows
    .filter((r) => r.costUsd > 0)
    .sort((a, b) => b.costUsd - a.costUsd || a.name.localeCompare(b.name))
    .slice(0, TOP_WORKSPACES);
  const byFailureRate = rows
    .filter((r) => r.runs >= MIN_RUNS_FOR_RATE && r.failedRuns > 0)
    .sort((a, b) => (b.failureRate ?? 0) - (a.failureRate ?? 0) || a.name.localeCompare(b.name))
    .slice(0, TOP_WORKSPACES);
  return { bySpend, byFailureRate };
}

export interface SiteSummaryOptions {
  readonly onError: (kind: string, err: unknown) => void;
  /** The sparklines' range and time zone (KOBE-978). */
  readonly trend: TrendWindow;
  readonly now?: Date;
}

/**
 * The Site console home's tiles (KOBE-852): the Workspaces' figures summed and ranked, and the
 * system health summary. Team rows are read through `scanTeams()` only; budgets and health from
 * site tables (health: the runner's `system_health_latest`, KOBE-928; no checks run here).
 */
export async function siteSummary(
  db: KaijuDb,
  kinds: readonly SiteTileKind[],
  options: SiteSummaryOptions,
): Promise<Tile[]> {
  const now = options.now ?? new Date();
  const w = windowsAt(now);
  const { onError, trend } = options;
  // Review L4: a failed scan fails the Workspace tiles only; the system health tile still runs.
  let teams: TeamFigures[] | null = null;
  try {
    teams = await scanFigures(db, w, trend, onError);
  } catch (err) {
    onError("scan", err);
  }
  const runsAll = () => all(teams, (t) => t.runs);
  const usageAll = () => all(teams, (t) => t.usage);
  const runTrend = (pick: (r: RunTrends) => Trend) =>
    sumTrends(trend, all(teams, (t) => t.runTrends).map(pick));
  const usageTrend = (pick: (u: UsageTrends) => Trend, round?: (v: number) => number) =>
    sumTrends(trend, all(teams, (t) => t.usageTrends).map(pick), round);

  const loads: { readonly [K in SiteTileKind]: () => Promise<Tile<K>> } = {
    runs: () =>
      settleTile(
        "runs",
        HREFS.runs,
        async () => {
          const r = runsAll();
          return {
            day: sumRuns(r.map((x) => x.day)),
            week: sumRuns(r.map((x) => x.week)),
            trend: runTrend((x) => x.runs),
          };
        },
        onError,
      ),
    failures: () =>
      settleTile(
        "failures",
        HREFS.failures,
        async () => {
          const r = runsAll();
          const nul = { toolCalls: null, failedToolCalls: null };
          return {
            day: { ...sumRuns(r.map((x) => x.day)), ...nul },
            week: { ...sumRuns(r.map((x) => x.week)), ...nul },
            trend: runTrend((x) => x.failedRuns),
          };
        },
        onError,
      ),
    usage: () =>
      settleTile(
        "usage",
        HREFS.usage,
        async () => {
          const u = usageAll();
          const sum = (p: "day" | "week") => ({
            calls: u.reduce((a, x) => a + x[p].calls, 0),
            tokens: u.reduce((a, x) => a + x[p].tokens, 0),
            costUsd: round6(u.reduce((a, x) => a + x[p].costUsd, 0)),
          });
          const budget = await db.transaction((tx) => siteBudgetFigures(tx, now));
          return {
            day: sum("day"),
            week: sum("week"),
            budget,
            trend: usageTrend((x) => x.costUsd, roundUsd),
          };
        },
        onError,
      ),
    approvals: () =>
      settleTile(
        "approvals",
        HREFS.approvals,
        async () => {
          const a = all(teams, (t) => t.approvals);
          // A median does not add up across Workspaces; the Site shows counts only.
          const sum = (p: "day" | "week") => ({
            asked: a.reduce((s, x) => s + x[p].asked, 0),
            answered: a.reduce((s, x) => s + x[p].answered, 0),
            medianAnswerSeconds: null,
          });
          return {
            day: sum("day"),
            week: sum("week"),
            trend: sumTrends(
              trend,
              all(teams, (t) => t.approvalTrend),
            ),
          };
        },
        onError,
      ),
    provider_errors: () =>
      settleTile(
        "provider_errors",
        HREFS.provider_errors,
        async () => {
          const u = usageAll();
          const sum = (p: "day" | "week") => ({
            calls: u.reduce((a, x) => a + x[p].calls, 0),
            errors: u.reduce((a, x) => a + x[p].providerErrors, 0),
          });
          return {
            day: sum("day"),
            week: sum("week"),
            providers: [],
            trend: usageTrend((x) => x.providerErrors),
          };
        },
        onError,
      ),
    workspaces: () =>
      settleTile(
        "workspaces",
        HREFS.workspaces,
        async () => {
          runsAll();
          usageAll();
          return topWorkspaces(teams ?? []);
        },
        onError,
      ),
    system_health: () =>
      settleTile(
        "system_health",
        HREFS.system_health,
        async () => {
          const latest = await readLatestHealth(db, now);
          const checks = latest.map(({ checkedAt: _at, changedAt: _ch, ...check }) => check);
          return { status: worstStatus(checks), checks };
        },
        onError,
      ),
  };
  return Promise.all(kinds.map((k) => loads[k]() as Promise<Tile>));
}
