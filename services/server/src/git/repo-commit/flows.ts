import { commitWorkingCopy, type CommitResult } from "../../projects/commits.js";
import { GitHostError } from "../../git-hosts/adapter.js";
import { checkRateLimit } from "../../rate-limit.js";
import { attempted, audited, record, rejected } from "./audit.js";
import { blobs, buildTree, writeCommitObject } from "./changes.js";
import { rateLimited } from "./limits.js";
import { pullRequestBody, pullRequestBranch, pullRequestTitle } from "./naming.js";
import { push, remoteHead } from "./push.js";
import type { BranchRow } from "./store.js";
import { GIT_REPO_COMMIT_RATE, stop, type Changes, type Committed, type Context } from "./types.js";

export async function commitAndPush(ctx: Context): Promise<CommitResult> {
  const checkoutBase = ctx.plan.checkout.baseCommitId;
  if (checkoutBase === null) throw stop("repo_unavailable", "Kaiju has no copy of the Repo yet.");
  const changes = await blobs(ctx);
  const head = await remoteHead(ctx, ctx.defaultBranch);
  if (head === null || !/^[0-9a-f]{40}$/.test(head)) {
    throw stop(
      "repo_unavailable",
      `The repository has no ${ctx.defaultBranch} branch on the host.`,
    );
  }
  // Review L2: counted only for a commit that is going to the host.
  const verdict = await checkRateLimit(
    ctx.deps.commit.db,
    `git-repo-commits:${ctx.req.owner.userId}`,
    GIT_REPO_COMMIT_RATE,
  );
  if (!verdict.allowed) return rateLimited(verdict.retryAfterSeconds);
  if (ctx.connection.directCommits) {
    const direct = await directCommit(ctx, changes, head);
    if (direct !== "fallback") return direct;
    return pullRequestCommit(ctx, changes, head, checkoutBase, true);
  }
  return pullRequestCommit(ctx, changes, head, checkoutBase, false);
}

/**
 * After a push the host took: `git.repo.committed` first (retried), then Kaiju's own records, each
 * failure logged and never turned into an error answer (review M3).
 */
async function settle(ctx: Context, what: Committed, then: () => Promise<void>): Promise<void> {
  let recorded = false;
  for (let attempt = 0; attempt < 3 && !recorded; attempt += 1) {
    try {
      await audited(ctx, what);
      recorded = true;
    } catch (err) {
      if (attempt === 2) {
        ctx.deps.commit.log.error(
          { err, project_id: ctx.req.projectId, commit_sha: what.commitSha },
          "git.repo.committed could not be recorded for a push the host took",
        );
      }
    }
  }
  try {
    await ctx.deps.afterPush?.();
    await then();
  } catch (err) {
    ctx.deps.commit.log.error(
      { err, project_id: ctx.req.projectId, commit_sha: what.commitSha },
      "a commit to a Repo landed on the host but Kaiju's records were not all written",
    );
  }
}

/** Straight to the default branch from its head; `fallback` when the host refuses it so. */
async function directCommit(
  ctx: Context,
  changes: Changes,
  head: string,
): Promise<CommitResult | "fallback"> {
  const branch = ctx.defaultBranch;
  const built = await buildTree(ctx, changes, head);
  const commit = await writeCommitObject(ctx, built.tree, head);
  await attempted(ctx, "direct", commit);
  const outcome = await push(ctx, branch, head, commit, built.objects);
  if (!outcome.ok) {
    if (outcome.stale || (await remoteHead(ctx, branch)) !== head) {
      ctx.deps.refreshMirror?.(ctx.req.owner.teamId, ctx.facts.repo.id);
      throw stop(
        "repo_moved",
        `${branch} moved on the git host while committing. Kaiju refreshes its copy; Update, then commit again.`,
      );
    }
    return "fallback";
  }
  let kaiju: { readonly seq: number; readonly commitId: string } | undefined;
  // Kaiju's copy takes the same commit only when it stood exactly on the head pushed onto: the
  // checkout's base is the copy of `mirror_head_sha` and that is the host's head (review H1).
  const inSync =
    ctx.facts.repo.mirrorHeadSha === head &&
    ctx.facts.repo.mirrorCommitId !== null &&
    ctx.facts.repo.mirrorCommitId === ctx.plan.checkout.baseCommitId;
  await settle(ctx, { mode: "direct", commitSha: commit, fallback: false }, async () => {
    if (!inSync) return;
    const mirrored = await commitWorkingCopy(ctx.deps.commit, {
      owner: ctx.req.owner,
      projectId: ctx.req.projectId,
      message: ctx.req.message,
      author: ctx.req.author,
      expect: { baseSeq: ctx.plan.checkout.baseSeq, diffHash: ctx.plan.hash },
      repoMirror: { repositoryId: ctx.facts.repo.id, baseSha: head, headSha: commit },
    });
    if (mirrored.status === "committed") kaiju = mirrored;
  });
  // The mirror catches up either way: its commit list, or Kaiju's copy when it was not written.
  ctx.deps.refreshMirror?.(ctx.req.owner.teamId, ctx.facts.repo.id);
  return {
    status: "pushed",
    branch,
    commitSha: commit,
    seq: kaiju?.seq ?? null,
    commitId: kaiju?.commitId ?? null,
  };
}

/** The member's open pull request from this working copy, when the next commit can join it. */
async function openBranch(ctx: Context, checkoutBase: string): Promise<BranchRow | undefined> {
  const row = ctx.facts.branch;
  if (!row || row.repositoryId !== ctx.facts.repo.id || row.baseCommitId !== checkoutBase) {
    return undefined;
  }
  try {
    const pr = await ctx.adapter.getPullRequest(ctx.repo.name, row.pullNumber);
    return pr.state === "open" ? row : undefined;
  } catch (err) {
    if (err instanceof GitHostError && err.code === "not_found") return undefined;
    throw err;
  }
}

async function pullRequestCommit(
  ctx: Context,
  changes: Changes,
  head: string,
  checkoutBase: string,
  fallback: boolean,
): Promise<CommitResult> {
  const open = await openBranch(ctx, checkoutBase);
  if (open) {
    // The open pull request's commits build on its own base, checked against Kaiju's base.
    const built = await buildTree(ctx, changes, open.baseSha);
    if (open.treeSha === built.tree) return { status: "nothing_to_commit" };
    const commit = await writeCommitObject(ctx, built.tree, open.headSha);
    await attempted(ctx, "pull_request", commit);
    const outcome = await push(ctx, open.branch, open.headSha, commit, built.objects);
    if (outcome.ok) {
      const what: Committed = {
        mode: "pull_request",
        commitSha: commit,
        number: open.pullNumber,
        url: open.pullUrl,
        opened: false,
        fallback,
      };
      await settle(ctx, what, () => record(ctx, { ...open, headSha: commit, treeSha: built.tree }));
      return {
        status: "pull_request",
        branch: open.branch,
        commitSha: commit,
        number: open.pullNumber,
        url: open.pullUrl,
        opened: false,
        fallback,
      };
    }
    const moved = outcome.stale || (await remoteHead(ctx, open.branch)) !== open.headSha;
    if (!moved) throw rejected(outcome.reason);
    // Someone moved the pull request's branch on the host: a new branch, never an overwrite.
  }
  const built = await buildTree(ctx, changes, head);
  const commit = await writeCommitObject(ctx, built.tree, head);
  const branch = pullRequestBranch(ctx.facts.user.name, ctx.req.message, commit);
  await attempted(ctx, "pull_request", commit);
  const outcome = await push(ctx, branch, null, commit, built.objects);
  if (!outcome.ok) throw rejected(outcome.reason);
  let created;
  try {
    created = await ctx.adapter.openPullRequest({
      repository: ctx.repo.name,
      title: pullRequestTitle(ctx.req.message),
      body: pullRequestBody({
        message: ctx.req.message,
        memberName: ctx.facts.user.name,
        publicUrl: ctx.deps.publicUrl,
        threadId: ctx.req.via?.threadId,
      }),
      head: branch,
      base: ctx.defaultBranch,
    });
  } catch (err) {
    if (err instanceof GitHostError) {
      throw stop(
        "repo_push_rejected",
        `The commit is on the branch ${branch}, but the git host did not open the pull request (${err.message}) Open it on the host.`,
      );
    }
    throw err;
  }
  const number = created.number ?? 0;
  if (number <= 0) {
    throw stop(
      "repo_push_rejected",
      `The commit is on the branch ${branch}, but the git host gave no pull request number. Open it on the host.`,
    );
  }
  const url = /^https?:\/\//.test(created.webUrl) ? created.webUrl : "";
  const what: Committed = {
    mode: "pull_request",
    commitSha: commit,
    number,
    url,
    opened: true,
    fallback,
  };
  await settle(ctx, what, () =>
    record(ctx, {
      repositoryId: ctx.facts.repo.id,
      baseCommitId: checkoutBase,
      baseSha: head,
      branch,
      headSha: commit,
      treeSha: built.tree,
      pullNumber: number,
      pullUrl: url,
    }),
  );
  return { status: "pull_request", branch, commitSha: commit, number, url, opened: true, fallback };
}
