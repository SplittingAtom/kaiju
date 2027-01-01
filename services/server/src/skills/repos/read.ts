import { mkdtemp, rm } from "node:fs/promises";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import git, { Errors, type HttpClient } from "isomorphic-git";
import { PROVENANCE_PATH, type SkillRepoError } from "@kaiju/protocol";
import {
  fetchCommit,
  ImportError,
  readTreeFiles,
  subtree,
  tookTooLong,
  type FetchedCommit,
} from "../import/fetch.js";
import { SKILL_LIMITS } from "../limits.js";

/**
 * Reading a Skills Repo (KOBE-1188): the branch's commit now, that exact commit (as a governed
 * import fetches one), and one package per directory of its folder. Files beside those
 * directories, such as the Catalog mirror's `catalog.json` and a README, are not looked at, and the
 * `provenance.json` the mirror writes into each package is left out, so one install's backup can be
 * another's Skills Repo. The requests carry git's own fields, the address and its token: nothing
 * about the Site, its members or what it uses.
 */
export interface RepoAddress {
  readonly url: string;
  readonly branch: string;
  readonly folder: string;
}

/** Skills one repository may hold: each is scanned in the server. */
export const SKILL_REPO_MAX_SKILLS = 200;

/** A check that could not read the repository; `message` is safe to show and holds no token. */
export class SkillRepoReadError extends Error {
  constructor(
    readonly code: Exclude<SkillRepoError, "push_failed">,
    message: string,
  ) {
    super(message);
    this.name = "SkillRepoReadError";
  }
}

export interface OpenSkillsRepo {
  readonly commit: string;
  /** The directories of the folder, sorted: one skill each. */
  readonly names: readonly string[];
  /** A skill's files as its author wrote them; throws {@link ImportError} on a refused tree. */
  files(name: string): Promise<Map<string, Uint8Array>>;
  /** A file at the repository's top, beside the folder; null when it isn't there. */
  rootFile(name: string): Promise<Uint8Array | null>;
}

const PACKAGE_CAPS = {
  maxFiles: SKILL_LIMITS.maxFiles + 1,
  maxBytes: SKILL_LIMITS.maxUncompressedBytes,
};

/** Opens the repository for `use`; its files are gone when `use` ends. */
export async function withSkillsRepo<T>(
  http: HttpClient,
  at: RepoAddress,
  use: (repo: OpenSkillsRepo) => Promise<T>,
  maxSkills = SKILL_REPO_MAX_SKILLS,
): Promise<T> {
  const commit = await branchCommit(http, at);
  const dir = await mkdtemp(path.join(tmpdir(), "kaiju-skill-repo-"));
  try {
    const { fetched, trees } = await openFolder(http, at, commit, dir, maxSkills);
    return await use({
      commit,
      names: [...trees.keys()],
      async files(name) {
        const files = await readTreeFiles(fetched.repo, trees.get(name) as string, PACKAGE_CAPS);
        files.delete(PROVENANCE_PATH);
        return files;
      },
      async rootFile(name) {
        const { tree } = await git.readTree({ fs, dir: fetched.repo, oid: fetched.tree });
        const entry = tree.find((e) => e.path === name && e.type === "blob");
        if (!entry) return null;
        return (await git.readBlob({ fs, dir: fetched.repo, oid: entry.oid })).blob;
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function branchCommit(http: HttpClient, at: RepoAddress): Promise<string> {
  const ref = `refs/heads/${at.branch}`;
  let refs: readonly { ref: string; oid: string }[];
  try {
    refs = await git.listServerRefs({ http, url: at.url, prefix: ref, protocolVersion: 2 });
  } catch (err) {
    throw readError(err);
  }
  const oid = refs.find((r) => r.ref === ref)?.oid;
  if (oid === undefined)
    throw new SkillRepoReadError(
      "branch_not_found",
      `The repository has no branch ${at.branch}. Change the branch.`,
    );
  return oid;
}

async function openFolder(
  http: HttpClient,
  at: RepoAddress,
  commit: string,
  dir: string,
  maxSkills: number,
): Promise<{ fetched: FetchedCommit; trees: Map<string, string> }> {
  const noSkills = () =>
    new SkillRepoReadError(
      "no_skills",
      `The repository has no skills in ${at.folder === "" ? "its root" : `${at.folder}/`}: each skill is a directory there.`,
    );
  try {
    const fetched = await fetchCommit(http, at.url, commit, dir);
    const tree = await subtree(fetched, at.folder === "" ? undefined : at.folder);
    const entries = (await git.readTree({ fs, dir: fetched.repo, oid: tree })).tree;
    const trees = new Map(
      entries
        .filter((e) => e.type === "tree" && !e.path.startsWith("."))
        .map((e) => [e.path, e.oid] as const)
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
    if (trees.size === 0) throw noSkills();
    if (trees.size > maxSkills)
      throw new SkillRepoReadError(
        "too_large",
        `The repository has ${trees.size} skills; Kaiju reads at most ${maxSkills}.`,
      );
    return { fetched, trees };
  } catch (err) {
    throw readError(err, at.folder);
  }
}

const IMPORT_CODES: Partial<Record<ImportError["code"], SkillRepoReadError["code"]>> = {
  path_not_found: "folder_not_found",
  too_large: "too_large",
  timed_out: "timed_out",
};

/** What went wrong, in words an admin can act on. */
function readError(err: unknown, folder?: string): SkillRepoReadError {
  if (err instanceof SkillRepoReadError) return err;
  const status = httpStatus(err);
  if (status === 401 || status === 403 || status === 404)
    return new SkillRepoReadError(
      "sign_in_refused",
      `The host did not let Kaiju read the repository (HTTP ${status}). Check the address; a private repository needs a token that may read it.`,
    );
  if (status !== undefined && status >= 300 && status < 400)
    return new SkillRepoReadError(
      "fetch_failed",
      "The address redirects, and Kaiju does not follow. Enter the repository's current address.",
    );
  if (tookTooLong(err))
    return new SkillRepoReadError("timed_out", "Reading the repository took too long.");
  if (err instanceof ImportError) {
    const code = IMPORT_CODES[err.code] ?? "fetch_failed";
    if (code === "folder_not_found")
      return new SkillRepoReadError(code, `The repository has no folder ${folder ?? ""}.`);
    if (code === "timed_out")
      return new SkillRepoReadError(code, "Reading the repository took too long.");
    return new SkillRepoReadError(code, err.message);
  }
  const why = err instanceof Error ? err.message : String(err);
  return new SkillRepoReadError("fetch_failed", `The repository could not be read (${why}).`);
}

function httpStatus(err: unknown): number | undefined {
  return err instanceof Errors.HttpError ? err.data.statusCode : undefined;
}
