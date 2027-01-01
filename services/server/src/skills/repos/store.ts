import { createHash } from "node:crypto";
import type { Envelope } from "@kaiju/db";
import {
  asc,
  decideEgress,
  eq,
  loadEgressCeiling,
  registryTags,
  skillRepoEntries,
  skillRepoPushes,
  skillRepoRejections,
  skillRepos,
  sql,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type {
  SkillRepoEntryView,
  SkillRepoList,
  SkillRepoUpdate,
  SkillRepoView,
  TopicBackupView,
} from "@kaiju/protocol";
import { SKILL_REPO_FOLDER } from "@kaiju/protocol";
import { recordAudit } from "../../audit/record.js";
import { maskHint } from "../../connectors/mask.js";
import { lockDefaultSet } from "../default-target.js";
import { compareSemver } from "../semver.js";
import { addressTaken, lockRepoRoles } from "./same-repo.js";
import { topicBackupView } from "./push-store.js";
import { decidesTag } from "./topic.js";

/**
 * The Skills Repos' records (KOBE-1188): the addresses, their sealed tokens and what the last check
 * found. A token is sealed with the site envelope bound to the row and its exact address, like a
 * connector's site key: it opens only for that address, no function returns it but
 * {@link revealRepoToken}, and a new address drops it.
 */
export type SkillRepoRow = typeof skillRepos.$inferSelect;

/** A site-wide record has no team: the envelope binds to the nil team id. */
const SITE_TEAM = "00000000-0000-0000-0000-000000000000";
const DEFAULT_USERNAME = "x-access-token";

const tokenContext = (repoId: string, url: string) =>
  ({
    teamId: SITE_TEAM,
    kind: "skill_repo_token",
    recordId: `${repoId}:${createHash("sha256").update(url).digest("hex")}`,
  }) as const;

export interface RepoCredentials {
  readonly username: string;
  readonly token: string;
}

/** The row's credentials; null without a token, "unreadable" when this server can't open it. */
export function revealRepoToken(
  row: SkillRepoRow,
  envelope: Envelope | undefined,
): RepoCredentials | null | "unreadable" {
  if (row.tokenSealed === null) return null;
  if (!envelope) return "unreadable";
  try {
    return {
      username: row.tokenUsername ?? DEFAULT_USERNAME,
      token: envelope.openString(row.tokenSealed, tokenContext(row.id, row.url)),
    };
  } catch {
    return "unreadable";
  }
}

/** Whether the address's host is in the Site's egress ceiling (the proxy enforces it too). */
export async function hostInCeiling(db: KaijuDb | KaijuTx, url: string): Promise<boolean> {
  const ceiling = new Set(await loadEgressCeiling(db));
  return decideEgress(ceiling, ceiling, new URL(url).hostname).allowed;
}

export type UpdateRepoResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "not_found" | "no_envelope" | "is_backup" | "not_topic" };

type TokenChange = "none" | "kept" | "set" | "removed" | "dropped";

/** A token's columns, sealed for the row and its exact address. */
export function sealedRepoToken(
  envelope: Envelope,
  repoId: string,
  url: string,
  token: string,
  username: string | undefined,
) {
  return {
    tokenSealed: envelope.seal(token, tokenContext(repoId, url)),
    tokenUsername: username ?? DEFAULT_USERNAME,
    tokenHint: maskHint(token),
  };
}

/**
 * Changes a repository's address, token or switch, and makes its next check due now. A topic tag is
 * set by hand again after its address changed, until a Site admin confirmed the new one (KOBE-1191).
 */
export async function updateSkillRepo(
  db: KaijuDb,
  envelope: Envelope | undefined,
  id: string,
  change: SkillRepoUpdate,
  userId: string,
): Promise<UpdateRepoResult> {
  return db.transaction(async (tx): Promise<UpdateRepoResult> => {
    await lockDefaultSet(tx, "exclusive");
    const [row] = await tx.select().from(skillRepos).where(eq(skillRepos.id, id)).for("update");
    if (!row) return { ok: false, code: "not_found" };
    if (typeof change.token === "string" && !envelope) return { ok: false, code: "no_envelope" };
    const { tagId } = row;
    if (change.direction !== undefined && tagId === null) return { ok: false, code: "not_topic" };
    const direction = change.direction ?? row.direction;
    const turned = direction !== row.direction;
    const next = {
      url: change.url === undefined ? row.url : new URL(change.url).href,
      branch: change.branch ?? row.branch,
      folder: direction === "back_up" ? SKILL_REPO_FOLDER : (change.folder ?? row.folder),
      enabled: change.enabled ?? row.enabled,
    };
    const moved = next.url !== row.url;
    if (moved || turned) {
      await lockRepoRoles(tx);
      if (await addressTaken(tx, next.url, direction, id)) return { ok: false, code: "is_backup" };
    }
    const { columns, token } = tokenColumns(row, next.url, change, envelope);
    const elsewhere = turned || moved || next.branch !== row.branch || next.folder !== row.folder;
    await tx
      .update(skillRepos)
      .set({
        ...next,
        direction,
        ...columns,
        // What the old address said is not this one's.
        ...(elsewhere ? { commit: null, lastCheckedAt: null, activeAt: null, public: null } : {}),
        ...(moved ? { publicOkAt: null } : {}),
        errorCode: null,
        errorMessage: null,
        failures: 0,
        nextCheckAt: null,
        checkRequestedAt: next.enabled ? new Date() : null,
        revision: row.revision + 1,
        updatedBy: userId,
        updatedAt: new Date(),
      })
      .where(eq(skillRepos.id, id));
    // A rejection is about the old repository's skill of that name.
    if (moved || turned)
      await tx.delete(skillRepoRejections).where(eq(skillRepoRejections.repoId, id));
    // What was pushed is a record of the old place.
    if (elsewhere) await tx.delete(skillRepoPushes).where(eq(skillRepoPushes.repoId, id));
    // A skill that came from here stays bound to this repository, unless it is now backed up to it;
    // what was only offered goes.
    if (elsewhere)
      await tx.execute(
        sql`DELETE FROM skill_repo_entries
             WHERE repo_id = ${id} AND (skill_id IS NULL OR ${direction === "back_up"})`,
      );
    if (turned && tagId !== null && direction !== null)
      await recordAudit(tx, {
        action: "skill.repo.direction_changed",
        target: { repoId: id, tagId, direction },
      });
    await recordAudit(tx, {
      action: "skill.repo.updated",
      target: { repoId: id, kind: row.kind, ...next, signIn: token },
    });
    return { ok: true };
  });
}

function tokenColumns(
  row: SkillRepoRow,
  url: string,
  change: SkillRepoUpdate,
  envelope: Envelope | undefined,
): { columns: Partial<typeof skillRepos.$inferInsert>; token: TokenChange } {
  const none = { tokenSealed: null, tokenUsername: null, tokenHint: null };
  if (typeof change.token === "string" && envelope)
    return {
      columns: sealedRepoToken(envelope, row.id, url, change.token, change.tokenUsername),
      token: "set",
    };
  if (row.tokenSealed === null) return { columns: {}, token: "none" };
  if (change.token === null) return { columns: none, token: "removed" };
  if (url !== row.url) return { columns: none, token: "dropped" };
  return { columns: {}, token: "kept" };
}

export type RequestCheckResult = "requested" | "not_found" | "off";

/** Check now: due at once, also while a failed check backs off. */
export async function requestRepoCheck(db: KaijuDb, id: string): Promise<RequestCheckResult> {
  await db.execute(sql`
    UPDATE skill_repo_pushes SET next_attempt_at = NULL WHERE repo_id = ${id} AND status = 'failed'`);
  const res = await db.execute<{ enabled: boolean }>(sql`
    UPDATE skill_repos SET
           check_requested_at = CASE WHEN enabled THEN now() ELSE check_requested_at END,
           next_check_at = CASE WHEN enabled THEN NULL ELSE next_check_at END
     WHERE id = ${id} RETURNING enabled`);
  const row = res.rows[0];
  if (!row) return "not_found";
  return row.enabled ? "requested" : "off";
}

interface InstalledRow extends Record<string, unknown> {
  entry_id: string;
  semver: string | null;
  edited: boolean;
  skill_id: string;
}

interface Installed {
  readonly semver: string | null;
  readonly edited: boolean;
  readonly skillId: string;
}

/** The newest approved Catalog version of each entry's skill, when it came from the repository. */
async function installedVersions(db: KaijuDb): Promise<Map<string, Installed>> {
  const { rows } = await db.execute<InstalledRow>(sql`
    SELECT e.id AS entry_id, s.id AS skill_id, v.semver, s.detached_at IS NOT NULL AS edited
      FROM skill_repo_entries e
      JOIN skill_repos r ON r.id = e.repo_id
      JOIN registry_skills s ON (r.kind = 'site' AND s.publisher = 'kaiju' AND s.name = e.name)
                             OR s.id = e.skill_id
      LEFT JOIN registry_versions v ON v.skill_id = s.id AND v.state = 'approved'`);
  const out = new Map<string, Installed>();
  for (const r of rows) {
    const best = out.get(r.entry_id)?.semver ?? null;
    const newer = r.semver !== null && (best === null || compareSemver(r.semver, best) > 0);
    out.set(r.entry_id, {
      semver: newer ? r.semver : best,
      edited: r.edited,
      skillId: r.skill_id,
    });
  }
  return out;
}

const textOf = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Every Skills Repo and its skills, the Site's own first. Tokens as masked hints only. */
export async function listSkillRepos(db: KaijuDb, available: boolean): Promise<SkillRepoList> {
  const rows = await db
    .select({ repo: skillRepos, tag: registryTags.name })
    .from(skillRepos)
    .leftJoin(registryTags, eq(registryTags.id, skillRepos.tagId))
    .orderBy(asc(skillRepos.kind), asc(registryTags.name));
  const entries = await db.select().from(skillRepoEntries).orderBy(asc(skillRepoEntries.name));
  const installed = await installedVersions(db);
  const backups = new Map<string, TopicBackupView>();
  for (const { repo } of rows)
    if (repo.direction === "back_up") backups.set(repo.id, await topicBackupView(db, repo));
  const ceiling = new Set(await loadEgressCeiling(db));
  const entryView = (e: (typeof entries)[number]): SkillRepoEntryView => ({
    id: e.id,
    name: e.name,
    state: e.state,
    problem:
      e.problem !== null && e.problemMessage !== null
        ? { code: e.problem, message: e.problemMessage }
        : null,
    semver: e.semver,
    installedSemver: installed.get(e.id)?.semver ?? null,
    editedHere: installed.get(e.id)?.edited ?? false,
    catalogSkillId: installed.get(e.id)?.skillId ?? null,
    summary: textOf(e.manifest?.summary),
    changelog: textOf(e.manifest?.changelog),
    verdict: e.verdict,
    packageHash: e.packageHash,
  });
  const repos = rows.map(({ repo: r, tag }): SkillRepoView => {
    const host = new URL(r.url).hostname;
    return {
      id: r.id,
      kind: r.kind,
      tag: r.tagId !== null && tag !== null ? { id: r.tagId, name: tag } : null,
      direction: r.direction,
      active: decidesTag(r),
      url: r.url,
      branch: r.branch,
      folder: r.folder,
      enabled: r.enabled,
      token:
        r.tokenHint !== null && r.tokenUsername !== null
          ? { username: r.tokenUsername, hint: r.tokenHint }
          : null,
      host: { name: host, inCeiling: decideEgress(ceiling, ceiling, host).allowed },
      checking: r.checkRequestedAt !== null,
      lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
      commit: r.commit,
      error:
        r.errorCode !== null && r.errorMessage !== null
          ? { code: r.errorCode, message: r.errorMessage }
          : null,
      skills: entries.filter((e) => e.repoId === r.id).map(entryView),
      backup: backups.get(r.id) ?? null,
    };
  });
  return { available, repos };
}
