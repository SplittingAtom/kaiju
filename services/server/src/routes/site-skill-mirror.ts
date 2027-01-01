import {
  confirmPublicBackupSchema,
  skillBackupUpdateSchema,
  type SkillMirrorStatus,
} from "@kaiju/protocol";
import { decideEgress, loadEgressCeiling } from "@kaiju/db";
import { Hono } from "hono";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { readRegistrySettings } from "../skills/registry/settings.js";
import { invalidRequest, parseBody } from "../http/request.js";
import {
  confirmPublicBackup,
  pushedBefore,
  readBackup,
  setCatalogBackup,
} from "../skills/mirror/backup.js";
import { mirrorCounts, retryMirrorNow } from "../skills/mirror/mirror-store.js";
import type { MirrorAccess } from "../skills/mirror/runner.js";

/** What the routes need of the mirror job: a kick, and what this server lacks to push. */
export interface MirrorKick {
  kick(): void;
}
export interface SkillMirrorHandle extends MirrorKick {
  access(url: string | null): Promise<MirrorAccess>;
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
                "Kaiju gets skills from this repository (see Skills Repos), so it can't be the backup. Use another one.",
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

  return app;
}
