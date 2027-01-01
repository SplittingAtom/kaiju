import type { HttpClient } from "isomorphic-git";
import type { BackedUpSkill, BackedUpSkills, RestoredSkill } from "@kaiju/protocol";
import { sql, type KaijuTx } from "@kaiju/db";
import { DRAFT_LIMITS } from "../drafts/files.js";
import type { DraftRecord } from "../drafts/records.js";
import { createDraft, type DraftContext } from "../drafts/service.js";
import { ImportError } from "../import/fetch.js";
import { guardPacks } from "../import/pack-guard.js";
import { checkFetchedFiles, IMPORT_PACK_CAPS } from "../import/service.js";
import { CATALOG_JSON_PATH, readCatalogJson } from "../mirror/catalog-json.js";
import { redact } from "../mirror/runner.js";
import { plain } from "../repos/inspect.js";
import { SkillRepoReadError, withSkillsRepo } from "../repos/read.js";
import { compareSemver } from "../semver.js";

/**
 * Skills back from a backup in git (KOBE-1195): what the branch holds now, and a private Workbench
 * draft from each chosen one. A restored skill is held to an upload's rules and goes on as any
 * draft does (Save version with its scan, review, promotion): nothing is published or installed
 * here, and a name that is in use is refused.
 */
export interface BackupAt {
  readonly url: string;
  readonly branch: string;
  readonly http: HttpClient;
  /** Kept out of every message. */
  readonly secret: string | undefined;
  readonly username?: string | undefined;
}

/** A backup may hold more skills than a Skills Repo: only the chosen ones are scanned. */
export const BACKUP_MAX_SKILLS = 1000;
/** Where a backup keeps its skills (`git-mirror.ts`). */
const FOLDER = "skills";
const TEXT_MAX = 300;

/** The backup could not be read; `message` is safe to show. */
export class BackupReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupReadError";
  }
}

type Names = ReadonlySet<string>;

async function reading<T>(at: BackupAt, use: Parameters<typeof withSkillsRepo<T>>[2]): Promise<T> {
  const http = guardPacks(at.http, IMPORT_PACK_CAPS);
  try {
    return await withSkillsRepo(
      http,
      { url: at.url, branch: at.branch, folder: FOLDER },
      use,
      BACKUP_MAX_SKILLS,
    );
  } catch (err) {
    if (!(err instanceof SkillRepoReadError)) throw err;
    throw new BackupReadError(redact(err.message, at.secret, at.username));
  }
}

/** One skill's files, checked as an upload is; a string says why it can't be used. */
async function checked(read: () => Promise<Map<string, Uint8Array>>) {
  try {
    const r = checkFetchedFiles(await read());
    return r.ok ? r : r.error.message;
  } catch (err) {
    if (err instanceof ImportError) return err.message;
    throw err;
  }
}

/** The skills on the backup's branch, by name; `taken`: the names in use here. */
export async function listBackup(
  at: BackupAt,
  taken: () => Promise<Names>,
): Promise<BackedUpSkills> {
  const inUse = await taken();
  return reading(at, async (repo) => {
    const index = readCatalogJson(await repo.rootFile(CATALOG_JSON_PATH));
    const skills: BackedUpSkill[] = [];
    for (const folder of repo.names) {
      const r = await checked(() => repo.files(folder));
      const problem =
        typeof r === "string" ? r : r.bundle.name === folder ? null : WRONG_FOLDER(r.bundle.name);
      skills.push({
        name: plain(folder, 64),
        description: typeof r === "string" ? null : plain(r.bundle.description, TEXT_MAX),
        semver:
          typeof r === "string"
            ? null
            : (r.bundle.manifest?.version ?? indexed(index[folder], r.bundle.packageHash)),
        exists: inUse.has(folder),
        problem: problem === null ? null : plain(problem, TEXT_MAX),
      });
    }
    return { commit: repo.commit, skills };
  });
}

/**
 * The version the backup's index gives these exact files, for a skill without a manifest; null when
 * someone changed them on the host. The highest, when two versions have the same files.
 */
function indexed(
  versions: ReturnType<typeof readCatalogJson>[string] | undefined,
  packageHash: string,
): string | null {
  return (
    Object.entries(versions ?? {})
      .filter(([, v]) => v.packageHash === packageHash)
      .map(([semver]) => semver)
      .sort(compareSemver)
      .at(-1) ?? null
  );
}

const WRONG_FOLDER = (name: string) => `Its SKILL.md names another skill (${name}).`;

export interface RestoreInput {
  readonly names: readonly string[];
  /** The names in use, read again per skill. */
  readonly taken: () => Promise<Names>;
  /** Why a name in use is refused. */
  readonly takenMessage: string;
  /** The audit event, in the draft's own transaction. */
  readonly record: (tx: KaijuTx, draft: DraftRecord, commit: string) => Promise<void>;
}

/** A draft per chosen skill, each on its own: one that is refused stops no other. */
export async function restoreFromBackup(
  ctx: DraftContext,
  at: BackupAt,
  input: RestoreInput,
): Promise<readonly RestoredSkill[]> {
  return reading(at, async (repo) => {
    const out: RestoredSkill[] = [];
    for (const name of input.names) {
      const refuse = (message: string) =>
        out.push({ name, draftId: null, message: plain(message, TEXT_MAX) });
      if (!repo.names.includes(name)) {
        refuse("The backup has no skill with that name now.");
        continue;
      }
      if ((await input.taken()).has(name)) {
        refuse(input.takenMessage);
        continue;
      }
      const r = await checked(() => repo.files(name));
      if (typeof r === "string") {
        refuse(r);
        continue;
      }
      if (r.bundle.name !== name) {
        refuse(WRONG_FOLDER(r.bundle.name));
        continue;
      }
      const made = await createDraft(ctx, {
        name,
        startedFrom: "backup",
        files: r.files,
        alsoRecord: (tx, draft) => input.record(tx, draft, repo.commit),
      });
      if (made.ok) out.push({ name, draftId: made.draft.id });
      else
        refuse(
          made.error === "draft_limit"
            ? `You have ${DRAFT_LIMITS.maxDraftsPerAuthor} drafts already. Delete some first.`
            : "message" in made
              ? made.message
              : "It does not fit in a draft.",
        );
    }
    return out;
  });
}

/** The names a Workspace's own skills (archived ones too) and its Catalog installs use. */
export async function workspaceSkillNames(tx: KaijuTx, teamId: string): Promise<Names> {
  const { rows } = await tx.execute<{ name: string }>(sql`
    SELECT slug AS name FROM team_skills WHERE team_id = ${teamId} AND deleted_at IS NULL
    UNION
    SELECT s.name FROM team_skill_installs i JOIN registry_skills s ON s.id = i.skill_id
     WHERE i.team_id = ${teamId}`);
  return new Set(rows.map((r) => r.name));
}

/** Every name the Catalog holds, archived skills too. */
export async function catalogSkillNames(tx: Pick<KaijuTx, "execute">): Promise<Names> {
  const { rows } = await tx.execute<{ name: string }>(sql`SELECT name FROM registry_skills`);
  return new Set(rows.map((r) => r.name));
}
