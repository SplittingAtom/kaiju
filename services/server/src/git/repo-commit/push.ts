import { rm } from "node:fs/promises";
import path from "node:path";
import { GitHostError } from "../../git-hosts/adapter.js";
import { gitWireSession } from "../../git-hosts/git-wire.js";
import type { GitHostTarget } from "../../git-hosts/target.js";
import { parseReportStatus, writeReceivePack } from "../conversion/pack.js";
import { hostReason, readRemote } from "../conversion/push.js";
import { siteTarget } from "./rights.js";
import {
  GIT_REPO_COMMIT_DEADLINE_MS,
  GIT_REPO_COMMIT_MAX_REQUEST_BYTES,
  Stop,
  stop,
  type Context,
} from "./types.js";

export type PushOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly stale: boolean; readonly reason: string | null };

export async function push(
  ctx: Context,
  ref: string,
  oldOid: string | null,
  newOid: string,
  objects: readonly string[],
): Promise<PushOutcome> {
  let target: GitHostTarget;
  try {
    target = await siteTarget(ctx.deps, ctx.connection);
  } catch {
    throw stop("repo_unavailable", "The Site does not allow this git host now.");
  }
  const credential = await ctx.adapter.repositoryCredential(ctx.repo.name, "write");
  const session = gitWireSession({
    net: ctx.deps.net,
    target,
    repositoryUrl: ctx.repo.cloneUrl,
    credential: { username: credential.username, password: credential.password },
    maxRequestBytes: Math.min(GIT_REPO_COMMIT_MAX_REQUEST_BYTES, ctx.connection.pushLimitBytes),
    deadlineAt: Date.now() + GIT_REPO_COMMIT_DEADLINE_MS,
  });
  const file = path.join(ctx.gitdir, `push-${newOid.slice(0, 12)}.req`);
  const size = await writeReceivePack({
    gitdir: ctx.gitdir,
    ref: `refs/heads/${ref}`,
    oldOid,
    newOid,
    objects: [...objects, newOid],
    file,
  });
  if (size > ctx.connection.pushLimitBytes) {
    throw stop("repo_push_rejected", "The commit is larger than the git connection's push limit.");
  }
  const answer = await session.postFile(
    `${ctx.repo.cloneUrl}/git-receive-pack`,
    file,
    size,
    "application/x-git-receive-pack-request",
  );
  await rm(file, { force: true });
  if (answer.status === 401 || answer.status === 403) {
    throw stop(
      "repo_unavailable",
      "The git host refused the Workspace's credential for this push.",
    );
  }
  if (answer.status === 404)
    throw stop("repo_unavailable", "The repository is gone from the git host.");
  if (answer.status === 413) {
    throw stop("repo_push_rejected", "The git host refused the size of the push.");
  }
  if (answer.status !== 200)
    throw stop("repo_unavailable", "The git host could not take the push now.");
  const report = parseReportStatus(answer.body, `refs/heads/${ref}`);
  if (report.ok) return { ok: true };
  return { ok: false, stale: report.stale, reason: hostReason(report.reason) };
}

/**
 * The branch's head on the host now (null: no such branch). A refused push is told apart by it:
 * the branch moved (someone else pushed) or the host refused this push itself (hosts word the
 * first differently, so the head is read rather than the reason parsed).
 */
export async function remoteHead(ctx: Context, branch: string): Promise<string | null> {
  let target: GitHostTarget;
  try {
    target = await siteTarget(ctx.deps, ctx.connection);
  } catch {
    throw stop("repo_unavailable", "The Site does not allow this git host now.");
  }
  const credential = await ctx.adapter.repositoryCredential(ctx.repo.name, "read");
  const session = gitWireSession({
    net: ctx.deps.net,
    target,
    repositoryUrl: ctx.repo.cloneUrl,
    credential: { username: credential.username, password: credential.password },
    maxRequestBytes: 0,
    deadlineAt: Date.now() + GIT_REPO_COMMIT_DEADLINE_MS,
  });
  try {
    return (await readRemote(session.http, ctx.repo.cloneUrl, branch)).head;
  } catch (err) {
    if (err instanceof GitHostError || err instanceof Stop) throw err;
    throw stop("repo_unavailable", "The git host could not be reached. Try again.");
  }
}
