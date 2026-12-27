/**
 * Committing to a Repo from Kaiju's commit flow (KOBE-767, spec workspace-git G18, GQ11, G12, G13).
 * The Commit dialog and the agent's `commit_project` call this for a project of kind `repo`. The
 * member's working copy is planned as for any project (edit rights, checkout, base = Kaiju's head,
 * the diff, limits); then, with no transaction open:
 *
 *  1. the rights of G12: the connection at Read and write, the Contributor role or above, edit
 *     rights on the project (planned), the Site's decision for the host, the repository private
 *     (or internal where the connection allows it), not archived, still the recorded one (by id);
 *  2. a git commit: the changed files' blobs (read from Kaiju's storage, checked against their
 *     SHA-256), the folders on their paths read from the host's tree of the default branch's head
 *     now (or of the open pull request's base) and written again, each changed path checked
 *     three-way against Kaiju's base (review H1: the host's version must still be the base's, so
 *     another person's change to the same file is refused as `repo_moved`, never overwritten), and
 *     a commit authored as the member (their Kaiju email or the Workspace's no-reply form, GQ10)
 *     with "<name> via Kaiju" as committer;
 *  3. a push, always a compare-and-swap, never forced, over the guarded smart-HTTP client with a
 *     credential minted for this repository (G8: it never leaves the server):
 *     - by default (GQ11) to a branch of its own, and a pull request into the default branch is
 *       opened; while that pull request is open and the working copy has the same base, the next
 *       commit is added to the same branch (`git_commit_branches`);
 *     - when the connection allows direct commits, to the default branch from its head. If the
 *       branch moved between the read and the push, the push is refused and the member is told
 *       to Update (`repo_moved`; Kaiju's copy is refreshed, KOBE-766); if the host refuses it
 *       otherwise (a protected branch), a pull request is opened instead (`fallback`). When Kaiju's
 *       copy stood exactly on that head, it takes the same commit (`repoMirror`), so the member's
 *       checkout moves on as with any commit; otherwise the mirror refresh brings it in.
 *
 * `git.repo.commit_attempted` is written before the push and `git.repo.committed` right after it,
 * before anything else (review M3): a push that landed is answered as a success even when a later
 * Kaiju write fails. Refusals are `git.repo.commit_failed`. Nothing here logs or returns the
 * credential; host text reaches the member only as receive-pack's short reason (`hostReason`).
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withTeam } from "@kaiju/db";
import { GitHostError } from "../../git-hosts/adapter.js";
import { planCommit, type CommitResult } from "../../projects/commits.js";
import { loadTree } from "../../projects/tree.js";
import { failed, ctx0, hostStop } from "./audit.js";
import { commitAndPush } from "./flows.js";
import { limitsBeforeHost } from "./limits.js";
import { adapterOf, branchOf, recorded, rightsOf } from "./rights.js";
import { loadRepoCommitFacts } from "./store.js";
import {
  GIT_REPO_COMMIT_DIR_NAME,
  refused,
  Stop,
  type Context,
  type RepoCommitDeps,
  type RepoCommitRequest,
} from "./types.js";

export {
  GIT_REPO_COMMIT_ATTEMPT_RATE,
  GIT_REPO_COMMIT_DEADLINE_MS,
  GIT_REPO_COMMIT_DIR_NAME,
  GIT_REPO_COMMIT_MAX_REQUEST_BYTES,
  GIT_REPO_COMMIT_RATE,
  type RepoCommitDeps,
  type RepoCommitRequest,
} from "./types.js";

/** Member, project: one commit to a Repo at a time on this replica (a double click). */
const inFlight = new Set<string>();

export async function commitToRepo(
  deps: RepoCommitDeps,
  req: RepoCommitRequest,
): Promise<CommitResult> {
  const key = `${req.owner.teamId}:${req.projectId}:${req.owner.userId}`;
  if (inFlight.has(key)) return refused("changed");
  inFlight.add(key);
  try {
    return await run(deps, req);
  } catch (err) {
    if (err instanceof Stop) return err.result;
    throw err;
  } finally {
    inFlight.delete(key);
  }
}

async function run(deps: RepoCommitDeps, req: RepoCommitRequest): Promise<CommitResult> {
  const { db } = deps.commit;
  const { teamId, userId } = req.owner;
  // Review H1: the plan, the repository row (locked FOR SHARE) and Kaiju's base tree in one
  // transaction, so they describe one state.
  const prepared = await withTeam(db, teamId, async (tx) => {
    const plan = await planCommit(tx, deps.commit, req, { repo: true });
    if (!("files" in plan)) return { result: plan };
    const facts = await loadRepoCommitFacts(tx, teamId, userId, req.projectId, req.via?.runId);
    const base = await loadTree(tx, teamId, plan.checkout.baseCommitId);
    return { plan, facts, base };
  });
  if ("result" in prepared) return prepared.result;
  const { plan, facts, base } = prepared;
  if (!facts) return refused("repo_unavailable", "This Repo has no repository record.");
  if (req.via !== undefined && req.approvedAs !== "commit_repo") {
    return refused(
      "repo_unavailable",
      "This commit was approved for Kaiju's own copy, and the project is a Repo now: commit again so the push to the git host can be approved.",
    );
  }
  const connection = rightsOf(facts, req);
  // Review N1: the limits before any host call or credential mint.
  const limited = await limitsBeforeHost(db, userId);
  if (limited) return limited;
  await deps.afterPlan?.();
  const adapter = await adapterOf(deps, teamId, facts, connection);
  const repo = await recorded(adapter, facts, connection);
  const root = path.join(os.tmpdir(), GIT_REPO_COMMIT_DIR_NAME);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const gitdir = await mkdtemp(path.join(root, "run-"));
  try {
    const ctx: Context = {
      deps,
      req,
      plan,
      facts,
      base,
      connection,
      adapter,
      repo,
      defaultBranch: branchOf(repo, facts),
      gitdir,
    };
    return await commitAndPush(ctx);
  } catch (err) {
    if (err instanceof Stop) {
      await failed(ctx0(deps, req, facts, connection), err.result.error);
      throw err;
    }
    if (err instanceof GitHostError) {
      const stopped = hostStop(err);
      await failed(ctx0(deps, req, facts, connection), stopped.result.error);
      throw stopped;
    }
    throw err;
  } finally {
    await rm(gitdir, { recursive: true, force: true }).catch(() => undefined);
  }
}
