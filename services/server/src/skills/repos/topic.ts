import {
  SYSTEM_ACTOR,
  and,
  eq,
  registryTags,
  skillRepos,
  sql,
  type Envelope,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { AddTopicRepo, TopicRepoChanges } from "@kaiju/protocol";
import { recordAudit } from "../../audit/record.js";
import { lockDefaultSet } from "../default-target.js";
import { addressTaken, lockRepoRoles } from "./same-repo.js";
import { sealedRepoToken, type SkillRepoRow } from "./store.js";

/**
 * A topic tag's repository, in the direction "Get skills from the repo" (KOBE-1191): the repository
 * alone decides which Catalog skills have the tag. An address is first read while the tag still
 * works by hand; a Site admin then sees which skills lose the tag and confirms, and only from then
 * on (`active_at`) is the tag the repository's. Tagged skills the repository has under their name
 * keep the tag and follow it; nothing else of a Catalog skill is changed here.
 *
 * Lock order everywhere: the Default-set lock, then the repository's row, then tags.
 */

/** A topic repository that decides its tag now. */
export const decidesTag = (row: Pick<SkillRepoRow, "kind" | "direction" | "activeAt">): boolean =>
  row.kind === "topic" && row.direction === "get" && row.activeAt !== null;

export type AddRepoResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly code: "no_tag" | "has_repo" | "no_envelope" | "is_backup" };

export async function addTopicRepo(
  db: KaijuDb,
  envelope: Envelope | undefined,
  input: AddTopicRepo,
  userId: string,
): Promise<AddRepoResult> {
  if (input.token !== undefined && !envelope) return { ok: false, code: "no_envelope" };
  return db.transaction(async (tx): Promise<AddRepoResult> => {
    const [tag] = await tx
      .select({ id: registryTags.id, name: registryTags.name })
      .from(registryTags)
      .where(
        and(
          eq(registryTags.id, input.tagId),
          eq(registryTags.kind, "topic"),
          eq(registryTags.status, "active"),
        ),
      )
      .for("update");
    if (!tag) return { ok: false, code: "no_tag" };
    const url = new URL(input.url).href;
    await lockRepoRoles(tx);
    if (await addressTaken(tx, url, input.direction)) return { ok: false, code: "is_backup" };
    const { direction, branch, folder } = input;
    const [row] = await tx
      .insert(skillRepos)
      .values({
        kind: "topic",
        tagId: tag.id,
        direction,
        url,
        branch,
        folder,
        checkRequestedAt: new Date(),
        updatedBy: userId,
      })
      .onConflictDoNothing({ target: skillRepos.tagId })
      .returning({ id: skillRepos.id });
    if (!row) return { ok: false, code: "has_repo" };
    if (input.token !== undefined && envelope)
      await tx
        .update(skillRepos)
        .set(sealedRepoToken(envelope, row.id, url, input.token, input.tokenUsername))
        .where(eq(skillRepos.id, row.id));
    await recordAudit(tx, {
      action: "skill.repo.added",
      target: {
        repoId: row.id,
        tagId: tag.id,
        tag: tag.name,
        direction,
        url,
        branch,
        folder,
        signIn: input.token === undefined ? "none" : "set",
      },
    });
    return { ok: true, id: row.id };
  });
}

/** Takes the address off the tag: its skills keep the tag, and it is set by hand again. */
export async function removeTopicRepo(
  db: KaijuDb,
  id: string,
): Promise<"removed" | "not_found" | "not_topic"> {
  return db.transaction(async (tx) => {
    await lockDefaultSet(tx, "exclusive");
    const repo = await topicRepo(tx, id);
    if (typeof repo === "string") return repo;
    await tx.delete(skillRepos).where(eq(skillRepos.id, id));
    await recordAudit(tx, {
      action: "skill.repo.removed",
      target: { repoId: id, tagId: repo.tagId, tag: repo.tag, url: repo.row.url },
    });
    return "removed";
  });
}

interface TopicRepo {
  readonly row: SkillRepoRow;
  readonly tagId: string;
  readonly tag: string;
}

/** The repository's row, locked, with its tag. */
async function topicRepo(tx: KaijuTx, id: string): Promise<TopicRepo | "not_found" | "not_topic"> {
  const [row] = await tx.select().from(skillRepos).where(eq(skillRepos.id, id)).for("update");
  if (!row) return "not_found";
  if (row.tagId === null) return "not_topic";
  const [tag] = await tx
    .select({ name: registryTags.name })
    .from(registryTags)
    .where(eq(registryTags.id, row.tagId));
  return { row, tagId: row.tagId, tag: tag?.name ?? "" };
}

interface SkillRow extends Record<string, unknown> {
  id: string;
  name: string;
  tagged: boolean;
  /** The repository's entry it is, or would become: null when it is not in there. */
  entry_id: string | null;
}

/**
 * The skills the repository's tag touches: those that have it, and those that came from the
 * repository. A tagged skill is in the repository when that has one of its name, and the skill is a
 * Catalog maintainer's: Kaiju's own, a connector's and another repository's are never taken over.
 */
async function touchedSkills(db: KaijuDb | KaijuTx, repo: TopicRepo): Promise<SkillRow[]> {
  const { rows } = await db.execute<SkillRow>(sql`
    SELECT s.id, s.name, t.tag_id IS NOT NULL AS tagged,
           (SELECT e.id FROM skill_repo_entries e
             WHERE e.repo_id = ${repo.row.id} AND e.state <> 'gone'
               AND (e.skill_id = s.id
                 OR (e.skill_id IS NULL AND e.name = s.name AND s.publisher = 'maintainer'
                   AND NOT EXISTS (SELECT 1 FROM skill_repo_entries o WHERE o.skill_id = s.id)))
           ) AS entry_id
      FROM registry_skills s
      LEFT JOIN registry_skill_tags t ON t.skill_id = s.id AND t.tag_id = ${repo.tagId}
     WHERE t.tag_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM skill_repo_entries b
                    WHERE b.repo_id = ${repo.row.id} AND b.skill_id = s.id)
     ORDER BY s.name`);
  return rows;
}

const named = (rows: readonly SkillRow[]) => rows.map(({ id, name }) => ({ id, name }));

const split = (rows: readonly SkillRow[]) => ({
  keep: rows.filter((r) => r.tagged && r.entry_id !== null),
  gain: rows.filter((r) => !r.tagged && r.entry_id !== null),
  lose: rows.filter((r) => r.tagged && r.entry_id === null),
});

/** Ready to decide: read at a commit, by a check that had no error. */
const readCommit = (row: SkillRepoRow): string | null =>
  row.errorCode === null && row.lastCheckedAt !== null ? row.commit : null;

/** What the tag's skills become once the repository decides them. */
export async function topicRepoChanges(
  db: KaijuDb,
  id: string,
): Promise<TopicRepoChanges | "not_found" | "not_topic"> {
  return db.transaction(async (tx) => {
    const repo = await topicRepo(tx, id);
    if (typeof repo === "string") return repo;
    const { keep, gain, lose } = split(await touchedSkills(tx, repo));
    return {
      commit: readCommit(repo.row),
      keep: named(keep),
      gain: named(gain),
      lose: named(lose),
    };
  });
}

export type ActivateResult = "active" | "not_found" | "not_topic" | "not_read" | "changed";

/**
 * The Site admin confirmed: from now on the repository decides the tag. Refused when what they saw
 * (the commit, and the skills that lose the tag) is no longer what would happen.
 */
export async function activateTopicRepo(
  db: KaijuDb,
  id: string,
  seen: { readonly commit: string; readonly lose: readonly string[] },
): Promise<ActivateResult> {
  return db.transaction(async (tx): Promise<ActivateResult> => {
    await lockDefaultSet(tx, "exclusive");
    const repo = await topicRepo(tx, id);
    if (typeof repo === "string") return repo;
    if (decidesTag(repo.row)) return "active";
    const commit = readCommit(repo.row);
    if (commit === null || repo.row.direction !== "get") return "not_read";
    const rows = await touchedSkills(tx, repo);
    const { keep, gain, lose } = split(rows);
    const expected = new Set(seen.lose);
    if (commit !== seen.commit || lose.length !== expected.size) return "changed";
    if (lose.some((s) => !expected.has(s.id))) return "changed";
    for (const s of keep)
      await tx.execute(
        sql`UPDATE skill_repo_entries SET skill_id = ${s.id} WHERE id = ${s.entry_id}`,
      );
    // Checked again at once: a skill that follows the repository now is compared as its own.
    await tx
      .update(skillRepos)
      .set({ activeAt: new Date(), nextCheckAt: null, revision: repo.row.revision + 1 })
      .where(eq(skillRepos.id, id));
    await recordAudit(tx, {
      action: "skill.repo.activated",
      target: {
        repoId: id,
        tagId: repo.tagId,
        tag: repo.tag,
        commit,
        kept: keep.length + gain.length,
        lost: lose.length,
      },
    });
    await applyTag(tx, repo, rows);
    return "active";
  });
}

/**
 * Makes the tag what the repository says, for skills that came from it: one it still has gets the
 * tag back, one it no longer has loses it and stays in the Catalog. In the caller's transaction,
 * which holds the Default-set lock and the repository's row. `by`: a check, or the person whose
 * request this is.
 */
export async function syncTopicTag(
  tx: KaijuTx,
  row: SkillRepoRow,
  by: "check" | "person",
): Promise<void> {
  if (!decidesTag(row)) return;
  const repo = await topicRepo(tx, row.id);
  if (typeof repo !== "string")
    await applyTag(
      tx,
      repo,
      await touchedSkills(tx, repo),
      by === "check" ? SYSTEM_ACTOR : undefined,
    );
}

/** `actor`: the system, when a check did it; absent: the person whose request this is. */
async function applyTag(
  tx: KaijuTx,
  repo: TopicRepo,
  rows: readonly SkillRow[],
  actor?: typeof SYSTEM_ACTOR,
): Promise<void> {
  const { gain, lose } = split(rows);
  for (const s of lose)
    await tx.execute(
      sql`DELETE FROM registry_skill_tags WHERE skill_id = ${s.id} AND tag_id = ${repo.tagId}`,
    );
  for (const s of gain)
    await tx.execute(sql`
      INSERT INTO registry_skill_tags (skill_id, tag_id, by_kobe)
      VALUES (${s.id}, ${repo.tagId}, true)`);
  for (const [skills, added] of [
    [gain, true],
    [lose, false],
  ] as const)
    for (const s of skills)
      await recordAudit(tx, {
        ...(actor ? { actor } : {}),
        action: "skill.catalog.tags_changed",
        target: {
          skillId: s.id,
          name: s.name,
          systemAdded: [],
          systemRemoved: [],
          topicAdded: added ? [repo.tag] : [],
          topicRemoved: added ? [] : [repo.tag],
          repoId: repo.row.id,
        },
      });
}

/** Of `tagIds`, the names a repository decides; their rows stay locked against a switch. */
export async function tagsDecidedByRepo(tx: KaijuTx, tagIds: readonly string[]): Promise<string[]> {
  if (tagIds.length === 0) return [];
  const { rows } = await tx.execute<{ name: string }>(sql`
    SELECT t.name FROM skill_repos r JOIN registry_tags t ON t.id = r.tag_id
     WHERE r.tag_id IN (${sql.join(
       tagIds.map((t) => sql`${t}::uuid`),
       sql`, `,
     )}) AND r.direction = 'get' AND r.active_at IS NOT NULL
     FOR SHARE OF r`);
  return rows.map((r) => r.name);
}
