import { withTeam, type GitConnectionRecord } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import type { GitHostError } from "../../git-hosts/adapter.js";
import type { CommitRefusal } from "../../projects/commits.js";
import { saveBranch, type BranchRow, type RepoCommitFacts } from "./store.js";
import {
  stop,
  type Committed,
  type Context,
  type FailureContext,
  type RepoCommitDeps,
  type RepoCommitRequest,
  type Stop,
} from "./types.js";

/** `git.repo.commit_attempted`, written before the push (review M3: the intent is on record). */
export async function attempted(
  ctx: Context,
  mode: "pull_request" | "direct",
  commitSha: string,
): Promise<void> {
  const { teamId, userId } = ctx.req.owner;
  await withTeam(ctx.deps.commit.db, teamId, (tx) =>
    recordAudit(tx, {
      action: "git.repo.commit_attempted",
      actor: { kind: "user", id: userId },
      teamId,
      target: {
        projectId: ctx.req.projectId,
        repositoryId: ctx.facts.repo.id,
        connectionId: ctx.connection.id,
        mode,
        commitSha,
      },
      ...(ctx.req.via ? { via: ctx.req.via } : {}),
    }),
  );
}

export const rejected = (reason: string | null): Stop =>
  stop(
    "repo_push_rejected",
    reason === null ? "The git host refused the push." : `The git host refused the push: ${reason}`,
  );

export async function record(ctx: Context, row: BranchRow): Promise<void> {
  const { teamId, userId } = ctx.req.owner;
  await withTeam(ctx.deps.commit.db, teamId, (tx) =>
    saveBranch(tx, { teamId, projectId: ctx.req.projectId, userId }, row),
  );
  // A pull request push leaves the default branch alone; the mirror's next pass is enough.
  await ctx.deps
    .requestMirror?.(teamId, ctx.facts.repo.id)
    ?.catch((err: unknown) =>
      ctx.deps.commit.log.warn({ err }, "git mirror refresh not requested"),
    );
}

export async function audited(ctx: Context, what: Committed): Promise<void> {
  const { teamId, userId } = ctx.req.owner;
  const { url, ...rest } = what;
  await withTeam(ctx.deps.commit.db, teamId, (tx) =>
    recordAudit(tx, {
      action: "git.repo.committed",
      actor: { kind: "user", id: userId },
      teamId,
      target: {
        projectId: ctx.req.projectId,
        repositoryId: ctx.facts.repo.id,
        connectionId: ctx.connection.id,
        hostRepoId: ctx.facts.repo.hostRepoId,
        ...rest,
        ...(url !== undefined && url.startsWith("https://") ? { url } : {}),
      },
      ...(ctx.req.via ? { via: ctx.req.via } : {}),
    }),
  );
}

export const ctx0 = (
  deps: RepoCommitDeps,
  req: RepoCommitRequest,
  facts: RepoCommitFacts,
  connection: GitConnectionRecord,
): FailureContext => ({ deps, req, facts, connection });

/** `git.repo.commit_failed` for a refusal that reached the host; a failed audit is only logged. */
export async function failed(f: FailureContext, failure: CommitRefusal): Promise<void> {
  const { teamId, userId } = f.req.owner;
  try {
    await withTeam(f.deps.commit.db, teamId, (tx) =>
      recordAudit(tx, {
        action: "git.repo.commit_failed",
        actor: { kind: "user", id: userId },
        teamId,
        target: {
          projectId: f.req.projectId,
          repositoryId: f.facts.repo.id,
          connectionId: f.connection.id,
          mode: f.connection.directCommits ? "direct" : "pull_request",
          failure,
        },
        ...(f.req.via ? { via: f.req.via } : {}),
      }),
    );
  } catch (err) {
    f.deps.commit.log.warn(
      { err, project_id: f.req.projectId },
      "git.repo.commit_failed not recorded",
    );
  }
}

/** A host failure as the member's refusal (fixed words; never the host's body). */
export function hostStop(err: GitHostError): Stop {
  switch (err.code) {
    case "auth_failed":
      return stop("repo_unavailable", "The git host refused the Workspace's credential.");
    case "forbidden":
      return stop(
        "repo_unavailable",
        "The Workspace's credential may not write to this repository.",
      );
    case "rate_limited":
      return stop("repo_unavailable", "The git host is rate limiting Kaiju. Try again later.");
    case "not_found":
      return stop("repo_unavailable", "The repository is gone from the git host.");
    case "host_refused":
      return stop("repo_unavailable", "The Site does not allow this git host now.");
    case "invalid_request":
      return stop("repo_push_rejected", err.message);
    default:
      return stop("repo_unavailable", "The git host could not be reached. Try again.");
  }
}
