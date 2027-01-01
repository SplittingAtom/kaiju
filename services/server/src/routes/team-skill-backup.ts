import { eq, sql, teamSkillBackups, withTeam } from "@kaiju/db";
import { skillRestoreSchema, teamSkillBackupSetSchema } from "@kaiju/protocol";
import { Hono, type Context } from "hono";
import { recordAudit } from "../audit/record.js";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { GitHostError } from "../git-hosts/adapter.js";
import { GIT_HOST_CALL_RATE } from "../git/connections.js";
import { invalidRequest, parseBody } from "../http/request.js";
import { logger } from "../logger.js";
import { hitRateLimit } from "../rate-limit.js";
import { isSkillSource } from "../skills/repos/same-repo.js";
import {
  listBackup,
  restoreFromBackup,
  workspaceSkillNames,
  type BackupAt,
} from "../skills/restore/from-backup.js";
import { answerRead, tooMany } from "./skill-restore-answers.js";
import { BackupRefusal, backupHost, type BackupHost } from "../skills/team-backup/host.js";
import {
  kickTeamBackup,
  SOURCE_MESSAGE,
  type TeamBackupDeps,
} from "../skills/team-backup/runner.js";
import { readTeamBackup, retryTeamBackup, teamBackupView } from "../skills/team-backup/store.js";

type Ctx = Context<{ Variables: TeamVariables }>;

export function teamBackupDeps(deps: ServerDeps): TeamBackupDeps {
  return {
    db: deps.database.db,
    pool: deps.database.pool,
    envelope: deps.envelope,
    net: deps.gitHostNet,
    blobs: deps.blobs,
    log: logger,
  };
}

/**
 * `/v1/team/skill-backup` (KOBE-1194): a Workspace backs its own published skills up to a repository
 * of one of its git connections. Workspace admins only, like the connections themselves; nothing of
 * it is answered to the Site.
 */
export function teamSkillBackupRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  // Per call: mounting the routes reads no more than the database.
  const backup = () => teamBackupDeps(deps);
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.git.manage"));

  const answer = async (c: Ctx) => {
    const teamId = c.get("team").id;
    return c.json({ backup: await withTeam(db, teamId, (tx) => teamBackupView(tx, teamId)) });
  };

  app.get("/", answer);

  app.put("/", async (c) => {
    const body = await parseBody(c, teamSkillBackupSetSchema);
    if (!body) return invalidRequest(c, "Choose a git connection, a repository and a branch.");
    const teamId = c.get("team").id;
    const userId = c.get("user").id;
    if (!(await hitRateLimit(db, `git-host:${userId}`, GIT_HOST_CALL_RATE))) return tooMany(c);
    let host: BackupHost;
    try {
      host = await backupHost(backup(), teamId, body.connectionId, { name: body.repository });
    } catch (err) {
      if (err instanceof BackupRefusal)
        return c.json({ code: err.code, message: err.message }, 409);
      if (err instanceof GitHostError)
        return c.json({ code: "host_error", message: err.message }, 502);
      throw err;
    }
    const { repo, connection } = host;
    const refused = await withTeam(db, teamId, async (tx) => {
      if (await isSkillSource(tx, repo.cloneUrl))
        return { code: "is_source", message: SOURCE_MESSAGE };
      const project = await tx.execute(sql`
        SELECT 1 FROM git_repositories
         WHERE team_id = ${teamId} AND base_url = ${connection.baseUrl}
           AND host_repo_id = ${repo.id} AND project_id IS NOT NULL`);
      if (project.rows.length > 0)
        return {
          code: "is_project",
          message:
            "That repository belongs to a project in this Workspace. Use one for the backup only.",
        };
      const before = await readTeamBackup(tx, teamId);
      if (
        before?.connectionId === connection.id &&
        before.hostRepoId === repo.id &&
        before.branch === body.branch
      )
        return null;
      // Another place gets everything from the start: the old one's record goes with its row.
      await tx.delete(teamSkillBackups).where(eq(teamSkillBackups.teamId, teamId));
      await tx.insert(teamSkillBackups).values({
        teamId,
        connectionId: connection.id,
        hostRepoId: repo.id,
        repository: repo.fullName,
        branch: body.branch,
        createdBy: userId,
      });
      await recordAudit(tx, {
        teamId,
        action: "skill.backup.set",
        target: { connectionId: connection.id, hostRepoId: repo.id },
      });
      return null;
    });
    if (refused) return c.json(refused, 409);
    kickTeamBackup(backup(), teamId);
    return answer(c);
  });

  app.delete("/", async (c) => {
    const teamId = c.get("team").id;
    await withTeam(db, teamId, async (tx) => {
      const [row] = await tx
        .delete(teamSkillBackups)
        .where(eq(teamSkillBackups.teamId, teamId))
        .returning();
      if (!row) return;
      await recordAudit(tx, {
        teamId,
        action: "skill.backup.removed",
        target: { connectionId: row.connectionId, hostRepoId: row.hostRepoId },
      });
    });
    return c.body(null, 204);
  });

  app.post("/retry", async (c) => {
    const teamId = c.get("team").id;
    if (!(await withTeam(db, teamId, (tx) => retryTeamBackup(tx, teamId))))
      return c.json({ code: "off", message: "This Workspace has no skill backup." }, 409);
    kickTeamBackup(backup(), teamId);
    return answer(c);
  });

  /** The Workspace's backup, opened now. */
  const source = async (teamId: string) => {
    const row = await withTeam(db, teamId, (tx) => readTeamBackup(tx, teamId));
    if (!row) return null;
    const host = await backupHost(backup(), teamId, row.connectionId, { id: row.hostRepoId });
    const wire = await host.open();
    const at: BackupAt = {
      url: host.repo.cloneUrl,
      branch: row.branch,
      http: wire.http,
      secret: wire.secret,
    };
    return { row, at };
  };
  const OFF = { code: "off", message: "This Workspace has no skill backup." };
  const mayRead = (userId: string) => hitRateLimit(db, `git-host:${userId}`, GIT_HOST_CALL_RATE);
  const taken = (teamId: string) => () =>
    withTeam(db, teamId, (tx) => workspaceSkillNames(tx, teamId));

  // The skills in the backup, and the chosen ones as the admin's own drafts (KOBE-1195).
  app.get("/skills", async (c) => {
    if (!(await mayRead(c.get("user").id))) return tooMany(c);
    const teamId = c.get("team").id;
    return answerRead(c, async () => {
      const from = await source(teamId);
      return from ? c.json(await listBackup(from.at, taken(teamId))) : c.json(OFF, 409);
    });
  });

  app.post("/restore", async (c) => {
    const body = await parseBody(c, skillRestoreSchema);
    if (!body) return invalidRequest(c, "Choose the skills to bring back.");
    if (!(await mayRead(c.get("user").id))) return tooMany(c);
    const teamId = c.get("team").id;
    const ctx = { db, teamId, viewer: { userId: c.get("user").id, role: c.get("team").role } };
    return answerRead(c, async () => {
      const from = await source(teamId);
      if (!from) return c.json(OFF, 409);
      const { connectionId, hostRepoId } = from.row;
      const skills = await restoreFromBackup(ctx, from.at, {
        names: body.names,
        taken: taken(teamId),
        takenMessage: "The Workspace has a skill with that name.",
        record: async (tx, draft, commitSha) => {
          await recordAudit(tx, {
            teamId,
            action: "skill.backup.restored",
            target: { draftId: draft.id, connectionId, hostRepoId, commitSha },
          });
        },
      });
      return c.json({ skills });
    });
  });

  return app;
}
