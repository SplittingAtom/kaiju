import { eq, sql, teams, teamStateOf, withTeam, type KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import type { SandboxProvider } from "../sandbox/provider.js";
import type { SandboxLifecycle } from "../sandbox-lifecycle/index.js";

/**
 * Hibernating every sandbox of a Workspace whose deletion was approved (KOBE-790, spec
 * delete-workspace §5.4): pods stop, claims and volumes stay, so a cancel loses nothing and the
 * sandboxes wake on next use. The sandbox lifecycle is built after the dependencies (it needs the
 * provider, startup/server.ts), so it is set later, like offboarding's provider; without one
 * (no sandboxes configured) nothing is running and nothing is hibernated.
 */
export interface TeamHibernator {
  set(
    lifecycle: Pick<SandboxLifecycle, "hibernate">,
    provider?: Pick<SandboxProvider, "stopSpares">,
  ): void;
  /**
   * Stops the team's idle pre-started sandboxes (KOBE-1164): nothing can use them while the
   * Workspace is pending deletion, and their image is no longer kept current. Only while it is
   * still pending (its row share-locked, so a cancel waits); they come back on next use.
   */
  stopSpares(teamId: string): Promise<number>;
  /**
   * Hibernates the team's running sandboxes now (`force`: skips the idle wait, never the busy
   * checks). `left` counts the ones still running: busy (a cancelled run's abort in flight) or
   * failed; the deletion notices job tries them again, and the idle sweep reaches them too.
   */
  hibernateTeam(teamId: string): Promise<{ readonly hibernated: number; readonly left: number }>;
}

export function createTeamHibernator(db: KaijuDb, log: Pick<Logger, "warn">): TeamHibernator {
  let lifecycle: Pick<SandboxLifecycle, "hibernate"> | undefined;
  let provider: Pick<SandboxProvider, "stopSpares"> | undefined;
  return {
    set(next, nextProvider) {
      lifecycle = next;
      provider = nextProvider;
    },
    async stopSpares(teamId) {
      const spares = provider;
      if (!spares) return 0;
      return withTeam(db, teamId, async (tx) => {
        if ((await teamStateOf(tx, teamId, { lock: true })) !== "pending_deletion") return 0;
        const [team] = await tx
          .select({ id: teams.id, slug: teams.slug })
          .from(teams)
          .where(eq(teams.id, teamId));
        return team ? spares.stopSpares(team) : 0;
      });
    },
    async hibernateTeam(teamId) {
      const running = await withTeam(db, teamId, async (tx) => {
        const res = await tx.execute<{ user_id: string }>(sql`
          SELECT user_id FROM sandboxes WHERE team_id = ${teamId} AND state = 'running'
           ORDER BY user_id`);
        return res.rows.map((r) => r.user_id);
      });
      if (!lifecycle) return { hibernated: 0, left: running.length };
      let hibernated = 0;
      for (const userId of running) {
        try {
          if (await lifecycle.hibernate({ teamId, userId }, { force: true })) hibernated += 1;
        } catch (err) {
          log.warn({ err, team_id: teamId }, "workspace deletion: a sandbox was not hibernated");
        }
      }
      return { hibernated, left: running.length - hibernated };
    },
  };
}
