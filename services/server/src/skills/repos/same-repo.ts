import { skillRepos, sql, type KaijuTx } from "@kaiju/db";
import { readRegistrySettings } from "../registry/settings.js";

/**
 * Kaiju never backs skills up to a repository it also gets skills from (KOBE-1193): the backup would
 * come back as an update of itself. Both sides ask, under one lock.
 */

/** One repository under its usual spellings: `.git`, a trailing slash and letter case don't count. */
export function repoIdentity(address: string): string {
  const url = new URL(address);
  const path = url.pathname
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  return `${url.host.toLowerCase()}${path}`;
}

/** Serializes registering a source with turning a backup on. */
export async function lockRepoRoles(tx: KaijuTx): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('kaiju.skills.repo-roles', 0))`,
  );
}

/** Whether a Skills Repo that Kaiju gets skills from has this address. */
export async function isSkillSource(tx: KaijuTx, address: string): Promise<boolean> {
  const rows = await tx
    .select({ url: skillRepos.url })
    .from(skillRepos)
    .where(sql`${skillRepos.direction} IS DISTINCT FROM 'back_up'`);
  const id = repoIdentity(address);
  return rows.some((r) => repoIdentity(r.url) === id);
}

/** Whether skills are backed up to this address. */
export async function isSkillBackup(tx: KaijuTx, address: string): Promise<boolean> {
  const { mirror } = await readRegistrySettings(tx);
  return (
    mirror.enabled && mirror.url !== undefined && repoIdentity(mirror.url) === repoIdentity(address)
  );
}
