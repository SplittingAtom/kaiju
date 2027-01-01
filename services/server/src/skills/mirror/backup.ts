import { createHash } from "node:crypto";
import git, { Errors, type HttpClient } from "isomorphic-git";
import type { SkillBackupUpdate } from "@kaiju/protocol";
import { eq, skillBackup, sql, type Envelope, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { maskHint } from "../../connectors/mask.js";
import { updateRegistrySettings } from "../registry/settings.js";

/**
 * The Catalog's backup as the console sets it up (KOBE-1193): the Registry setting turns it on and
 * names the repository; the one `skill_backup` row holds its token, sealed for that address, and
 * whether anyone can read the repository. A Site that set the token through Helm (KOBE-343) has no
 * row and keeps pushing with that token.
 */
export type SkillBackupRow = typeof skillBackup.$inferSelect;

export interface BackupCredentials {
  readonly username: string;
  readonly token: string;
}

/** A Site-wide record has no team: the envelope binds to the nil team id. */
const SITE_TEAM = "00000000-0000-0000-0000-000000000000";
const DEFAULT_USERNAME = "x-access-token";

const tokenContext = (url: string) =>
  ({
    teamId: SITE_TEAM,
    kind: "skill_backup_token",
    recordId: `catalog:${createHash("sha256").update(url).digest("hex")}`,
  }) as const;

/** What is stored about `url`; null when the row is about another address, or there is none. */
export async function readBackup(
  db: KaijuDb | KaijuTx,
  url: string,
): Promise<SkillBackupRow | null> {
  const [row] = await db.select().from(skillBackup).where(eq(skillBackup.id, 1));
  return row?.url === url ? row : null;
}

/** The console's token for `url`: null without one, "unreadable" when it can't be opened here. */
export function revealBackupToken(
  row: SkillBackupRow | null,
  envelope: Envelope | undefined,
): BackupCredentials | null | "unreadable" {
  if (!row?.tokenSealed) return null;
  if (!envelope) return "unreadable";
  try {
    return {
      username: row.tokenUsername ?? DEFAULT_USERNAME,
      token: envelope.openString(row.tokenSealed, tokenContext(row.url)),
    };
  } catch {
    return "unreadable";
  }
}

export type SetBackupResult =
  { readonly ok: true } | { readonly ok: false; readonly code: "no_envelope" | "is_source" };

/** Saves the setting and the token together. */
export async function setCatalogBackup(
  db: KaijuDb,
  envelope: Envelope | undefined,
  b: SkillBackupUpdate,
  userId: string,
): Promise<SetBackupResult> {
  if (typeof b.token === "string" && !envelope) return { ok: false, code: "no_envelope" };
  return db.transaction(async (tx): Promise<SetBackupResult> => {
    const { enabled, url, branch } = b;
    const r = await updateRegistrySettings(tx, { mirror: { enabled, url, branch } }, userId);
    if (!r.ok) return { ok: false, code: "is_source" };
    const row = await readBackup(tx, url);
    if (!row) await resetRow(tx, url);
    if (b.token === undefined || (b.token === null && !row?.tokenSealed)) return { ok: true };
    const token =
      b.token === null || !envelope
        ? { tokenSealed: null, tokenUsername: null, tokenHint: null }
        : {
            tokenSealed: envelope.seal(b.token, tokenContext(url)),
            tokenUsername: b.tokenUsername ?? DEFAULT_USERNAME,
            tokenHint: maskHint(b.token),
          };
    await tx
      .update(skillBackup)
      .set({ ...token, updatedAt: new Date() })
      .where(eq(skillBackup.id, 1));
    await recordAudit(tx, {
      action: "registry.mirror.token_changed",
      target: { host: new URL(url).hostname, signIn: b.token === null ? "removed" : "set" },
    });
    return { ok: true };
  });
}

/** An empty row about `url`: nothing of another address carries over. */
async function resetRow(tx: KaijuDb | KaijuTx, url: string): Promise<void> {
  const values = {
    url,
    tokenSealed: null,
    tokenUsername: null,
    tokenHint: null,
    public: null,
    publicCheckedAt: null,
    publicOkAt: null,
    publicOkBy: null,
    updatedAt: new Date(),
  };
  await tx
    .insert(skillBackup)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: skillBackup.id, set: values });
}

/** Whether anything was ever pushed to `url`. */
export async function pushedBefore(db: KaijuDb | KaijuTx, url: string): Promise<boolean> {
  const { rows } = await db.execute(sql`
    SELECT 1 FROM registry_versions WHERE mirror->>'url' = ${url} AND mirror->>'pushedAt' IS NOT NULL
     LIMIT 1`);
  return rows.length > 0;
}

export async function recordPublic(
  db: KaijuDb,
  url: string,
  isPublic: boolean,
  at: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    if (!(await readBackup(tx, url))) await resetRow(tx, url);
    await tx
      .update(skillBackup)
      .set({ public: isPublic, publicCheckedAt: at })
      .where(eq(skillBackup.id, 1));
  });
}

/** The Site admin saw that anyone can read the repository, and wants the backup there. */
export async function confirmPublicBackup(
  db: KaijuDb,
  url: string,
  userId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const row = await readBackup(tx, url);
    if (row?.public !== true) return false;
    if (row.publicOkAt !== null) return true;
    await tx
      .update(skillBackup)
      .set({ publicOkAt: new Date(), publicOkBy: userId })
      .where(eq(skillBackup.id, 1));
    await recordAudit(tx, { action: "registry.mirror.public_confirmed", target: { url } });
    return true;
  });
}

/**
 * Whether anyone can read the repository: it answers without credentials. Hosts answer a private or
 * missing one with 401, 403 or 404; anything else that goes wrong is thrown.
 */
export async function isPublicRepo(url: string, anonymous: HttpClient): Promise<boolean> {
  try {
    await git.getRemoteInfo2({ http: anonymous, url, protocolVersion: 1 });
    return true;
  } catch (err) {
    const status = err instanceof Errors.HttpError ? err.data.statusCode : undefined;
    if (status === 401 || status === 403 || status === 404) return false;
    throw err;
  }
}
