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

type Role = "source" | "backup";

/** Every Skills Repo with this address but `except`, as what Kaiju does with it. */
async function rolesOf(tx: KaijuTx, address: string, except?: string): Promise<Set<Role>> {
  const rows = await tx
    .select({ id: skillRepos.id, url: skillRepos.url, direction: skillRepos.direction })
    .from(skillRepos);
  const same = repoIdentity(address);
  return new Set(
    rows
      .filter((r) => r.id !== except && repoIdentity(r.url) === same)
      .map((r) => (r.direction === "back_up" ? "backup" : "source")),
  );
}

/** Whether a Skills Repo, in either direction, has this address: no other backup may. */
export async function isSkillRepo(tx: KaijuTx, address: string, except?: string): Promise<boolean> {
  return (await rolesOf(tx, address, except)).size > 0;
}

/** Whether the Catalog, or a topic tag (KOBE-1197), is backed up to this address. */
export async function isSkillBackup(
  tx: KaijuTx,
  address: string,
  except?: string,
): Promise<boolean> {
  const { mirror } = await readRegistrySettings(tx);
  return (
    (mirror.enabled &&
      mirror.url !== undefined &&
      repoIdentity(mirror.url) === repoIdentity(address)) ||
    (await rolesOf(tx, address, except)).has("backup")
  );
}

/**
 * Whether a Skills Repo may not have this address in this direction. Two tags may get skills from one
 * repository; one that Kaiju pushes to has one use only.
 */
export async function addressTaken(
  tx: KaijuTx,
  address: string,
  direction: "get" | "back_up" | null,
  except?: string,
): Promise<boolean> {
  return (
    (await isSkillBackup(tx, address, except)) ||
    (direction === "back_up" && (await isSkillRepo(tx, address, except)))
  );
}
