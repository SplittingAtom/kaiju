import {
  confirmPublicBackupSchema,
  skillBackupUpdateSchema,
  skillRestoreSchema,
  type SkillMirrorStatus,
} from "@kaiju/protocol";
import { decideEgress, loadEgressCeiling, withTeam } from "@kaiju/db";
import { Hono } from "hono";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission, requireTeam, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { readRegistrySettings } from "../skills/registry/settings.js";
import { invalidRequest, parseBody } from "../http/request.js";
import {
  confirmPublicBackup,
  pushedBefore,
  readBackup,
  setCatalogBackup,
} from "../skills/mirror/backup.js";
import { recordAudit } from "../audit/record.js";
import { teamRoleAllows } from "../authz/permissions.js";
import { hitRateLimit } from "../rate-limit.js";
import { IMPORT_DEADLINE_MS } from "../skills/import/service.js";
import { SKILL_UPLOAD_RATE } from "../skills/limits.js";
import {
  catalogSkillNames,
  listBackup,
  restoreFromBackup,
  workspaceSkillNames,
  type BackupAt,
} from "../skills/restore/from-backup.js";
import { answerRead, tooMany } from "./skill-restore-answers.js";
import { mirrorCounts, retryMirrorNow } from "../skills/mirror/mirror-store.js";
import type { MirrorAccess, MirrorReader } from "../skills/mirror/runner.js";

/** What the routes need of the mirror job: a kick, and what this server lacks to push. */
export interface MirrorKick {
  kick(): void;
}
export interface SkillMirrorHandle extends MirrorKick {
  access(url: string | null): Promise<MirrorAccess>;
  reader(url: string, deadlineAt: number): Promise<MirrorReader | null>;
}

/**
 * The git mirror's status and Retry (`/v1/site/skills/registry/mirror`, KOBE-343, SK29): Site
 * admins see whether it can push (token Secret, egress proxy, the host in the ceiling), how many
 * catalog versions are pushed, pending and failing, and each failure's last error. The
 * configuration itself is a Registry setting (`mirror`) and the backup's own row (`backup.ts`).
 */
export function siteSkillMirrorRoutes(
  deps: ServerDeps,
  mirror: SkillMirrorHandle | undefined,
): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  app.use("*", requireSitePermission("site.skills.catalog.manage"));

  app.get("/", async (c) => {
    const settings = (await readRegistrySettings(db)).mirror;
    const url = settings.url ?? null;
    const { missing, from } = mirror
      ? await mirror.access(url)
      : { missing: ["token", "egress_proxy"] as const, from: null };
    const row = url ? await readBackup(db, url) : null;
    let hostInCeiling: boolean | null = null;
    if (url) {
      const ceiling = new Set(await loadEgressCeiling(db));
      hostInCeiling = decideEgress(ceiling, ceiling, new URL(url).hostname).allowed;
    }
    const counts = await mirrorCounts(db, settings.enabled ? url : null);
    const status: SkillMirrorStatus = {
      enabled: settings.enabled,
      url,
      branch: settings.branch ?? "main",
      ready: missing.length === 0,
      missing: [...missing],
      token:
        from === "console" && row?.tokenHint
          ? { from, username: row.tokenUsername ?? "", hint: row.tokenHint }
          : from === "helm"
            ? { from }
            : null,
      public: row?.public ?? null,
      confirmPublic:
        settings.enabled &&
        row?.public === true &&
        row.publicOkAt === null &&
        !(await pushedBefore(db, row.url)),
      hostInCeiling,
      ...counts,
    };
    return c.json(status);
  });

  // The whole setup, with its token, in one save (KOBE-1193).
  app.put("/", async (c) => {
    const body = await parseBody(c, skillBackupUpdateSchema);
    if (!body)
      return invalidRequest(c, "Send an https address without credentials, and a valid branch.");
    const r = await setCatalogBackup(db, deps.envelope, body, c.get("user").id);
    if (!r.ok)
      return c.json(
        r.code === "is_source"
          ? {
              code: r.code,
              message:
                "Kaiju already uses this repository for skills (see Skills Repos), so it can't be the backup. Use another one.",
            }
          : {
              code: "no_envelope_key",
              message: "This Site has no envelope key, so it can't store a token.",
            },
        409,
      );
    mirror?.kick();
    return c.json({ saved: true });
  });

  // Anyone can read the repository, and the Site admin wants the backup there.
  app.post("/confirm-public", async (c) => {
    const body = await parseBody(c, confirmPublicBackupSchema);
    if (!body) return invalidRequest(c, "Send the repository's address.");
    if (!(await confirmPublicBackup(db, body.url, c.get("user").id)))
      return c.json(
        { code: "changed", message: "The backup changed since you looked. Look again." },
        409,
      );
    mirror?.kick();
    return c.json({ confirmed: true });
  });

  // Retry now: every failed version is due at once (otherwise each backs off on its own).
  app.post("/retry", async (c) => {
    const settings = (await readRegistrySettings(db)).mirror;
    if (!settings.enabled || !settings.url)
      return c.json({ code: "mirror_off", message: "The backup to git is off." }, 409);
    const versions = await retryMirrorNow(db, settings.url);
    mirror?.kick();
    return c.json({ versions });
  });

  /** The configured backup, whether or not it is on now: a new Site restores before it pushes. */
  const source = async (): Promise<BackupAt | null> => {
    const { url, branch } = (await readRegistrySettings(db)).mirror;
    const reader = url ? await mirror?.reader(url, Date.now() + IMPORT_DEADLINE_MS) : null;
    if (!url || !reader) return null;
    return {
      url,
      branch: branch ?? "main",
      http: reader.http,
      secret: reader.credentials?.token,
      username: reader.credentials?.username,
    };
  };
  const NO_BACKUP = {
    code: "no_backup",
    message: "Set up the backup's address and token first. It doesn't have to be on.",
  };
  const mayRead = (userId: string) => hitRateLimit(db, `skill-upload:${userId}`, SKILL_UPLOAD_RATE);

  // The skills in the backup (KOBE-1195).
  app.get("/skills", async (c) => {
    if (!(await mayRead(c.get("user").id))) return tooMany(c);
    const at = await source();
    if (!at) return c.json(NO_BACKUP, 409);
    return answerRead(c, async () => c.json(await listBackup(at, () => catalogSkillNames(db))));
  });

  // The chosen ones, as the Site admin's own drafts in the Workspace they are in.
  const restore = new Hono<{ Variables: TeamVariables }>();
  restore.use(requireTeam(deps));
  restore.post("/", async (c) => {
    if (!teamRoleAllows(c.get("team").role, "team.personal.create"))
      return c.json({ code: "forbidden", message: "Your team role doesn't allow drafts." }, 403);
    const body = await parseBody(c, skillRestoreSchema);
    if (!body) return invalidRequest(c, "Choose the skills to bring back.");
    if (!(await mayRead(c.get("user").id))) return tooMany(c);
    const at = await source();
    if (!at) return c.json(NO_BACKUP, 409);
    const teamId = c.get("team").id;
    const ctx = { db, teamId, viewer: { userId: c.get("user").id, role: c.get("team").role } };
    return answerRead(c, async () =>
      c.json({
        skills: await restoreFromBackup(ctx, at, {
          names: body.names,
          taken: async () =>
            new Set([
              ...(await catalogSkillNames(db)),
              ...(await withTeam(db, teamId, (tx) => workspaceSkillNames(tx, teamId))),
            ]),
          takenMessage: "The Catalog or your Workspace has a skill with that name.",
          record: async (tx, draft, commit) => {
            await recordAudit(tx, {
              action: "registry.mirror.restored",
              target: { draftId: draft.id, teamId, name: draft.name, commit },
            });
          },
        }),
      }),
    );
  });
  app.route("/restore", restore);

  return app;
}
