import { openGitCredential, readGitSiteSettings, type GitConnectionRecord } from "@kaiju/db";
import {
  assertBranch,
  GitHostError,
  type GitHostAdapter,
  type GitRepository,
} from "../../git-hosts/adapter.js";
import { gitHostAdapter } from "../../git-hosts/factory.js";
import { gitHostTarget, type GitHostTarget } from "../../git-hosts/target.js";
import type { RepoCommitFacts } from "./store.js";
import { stop, type RepoCommitDeps, type RepoCommitRequest } from "./types.js";

/** Review L1: the host's default branch only when it is a name Kaiju sends; else the recorded one. */
export function branchOf(repo: GitRepository, facts: RepoCommitFacts): string {
  const host = repo.defaultBranch;
  if (host !== null) {
    try {
      return assertBranch(host);
    } catch {
      // fall through to the recorded name
    }
  }
  return assertBranch(facts.repo.defaultBranch);
}

/** G12 and the connection's state, from the facts; the connection when the commit may go on. */
export function rightsOf(facts: RepoCommitFacts, req: RepoCommitRequest): GitConnectionRecord {
  if (facts.role === null) throw stop("not_found");
  if (facts.role === "member") {
    throw stop(
      "forbidden",
      "Committing to a Repo needs the Contributor role in this Workspace; readers can read it.",
    );
  }
  if (facts.repo.hostState !== "active") {
    throw stop(
      "repo_unavailable",
      "The repository on the git host is gone or archived, so this Repo is read-only.",
    );
  }
  const c = facts.connection;
  if (c === undefined || facts.sealed === undefined) {
    throw stop("repo_unavailable", "The Repo's git connection was removed.");
  }
  if (c.accessLevel !== "read_write") {
    throw stop(
      "repo_unavailable",
      `The git connection "${c.displayName}" is not at Read and write, so commits can't reach the host.`,
    );
  }
  // Review M1 (GQ8): an agent's commit honours the connection's chosen agents, as the git host
  // tools do. The Commit dialog has no agent, so the list does not apply to it.
  if (req.via !== undefined && c.agentIds !== null) {
    const agent = facts.runAgentId ?? null;
    if (agent === null || !c.agentIds.includes(agent)) {
      throw stop(
        "repo_unavailable",
        `The git connection "${c.displayName}" is limited to chosen agents, and this conversation's agent is not one of them.`,
      );
    }
  }
  return c;
}

export async function adapterOf(
  deps: RepoCommitDeps,
  teamId: string,
  facts: RepoCommitFacts,
  connection: GitConnectionRecord,
): Promise<GitHostAdapter> {
  if (!deps.envelope || facts.sealed === undefined) {
    throw stop("repo_unavailable", "Git connections are not available on this server.");
  }
  let target: GitHostTarget;
  try {
    target = await siteTarget(deps, connection);
  } catch {
    throw stop("repo_unavailable", "The Site does not allow this git host now.");
  }
  let secret;
  try {
    secret = openGitCredential(
      deps.envelope,
      { teamId, connectionId: connection.id },
      facts.sealed.credentialSealed,
      facts.sealed.credentialKind,
    );
  } catch {
    throw stop("repo_unavailable", "The git connection's credential could not be opened.");
  }
  return (deps.adapterFor ?? gitHostAdapter)({ connection, secret, target, net: deps.net });
}

export async function siteTarget(
  deps: RepoCommitDeps,
  connection: GitConnectionRecord,
): Promise<GitHostTarget> {
  return gitHostTarget(await readGitSiteSettings(deps.commit.db), connection.baseUrl, {
    allowHttp: deps.net.policy.allowHttp,
  });
}

/** The recorded repository by the host's id: still private (or internal where allowed), active. */
export async function recorded(
  adapter: GitHostAdapter,
  facts: RepoCommitFacts,
  connection: GitConnectionRecord,
): Promise<GitRepository> {
  let repo: GitRepository;
  try {
    repo = await adapter.getRepository({ id: facts.repo.hostRepoId });
  } catch (err) {
    if (err instanceof GitHostError && err.code === "not_found") {
      throw stop("repo_unavailable", "The repository is gone from the git host.");
    }
    throw err;
  }
  const allowed =
    repo.visibility === "private" ||
    (repo.visibility === "internal" && connection.repoVisibility === "internal");
  if (!allowed) {
    throw stop(
      "repo_unavailable",
      "The repository on the git host is no longer private, so Kaiju sends nothing to it.",
    );
  }
  if (repo.archived) throw stop("repo_unavailable", "The repository is archived on the git host.");
  return repo;
}
