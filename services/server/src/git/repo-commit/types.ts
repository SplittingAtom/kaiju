import type { AuditVia, Envelope, GitConnectionRecord } from "@kaiju/db";
import type { GitHostAdapter, GitRepository } from "../../git-hosts/adapter.js";
import type { GitAdapterInput } from "../../git-hosts/factory.js";
import type { GitHostNet } from "../../git-hosts/http.js";
import type {
  CommitDeps,
  CommitRefusal,
  CommitRequest,
  CommitResult,
  Plan,
} from "../../projects/commits.js";
import type { Tree } from "../../projects/tree.js";
import type { RateLimitRule } from "../../rate-limit.js";
import type { RepoCommitFacts } from "./store.js";
import type { FileEdit } from "./tree-edit.js";

// Shared types, limits and the refusal carrier of the commit flow (KOBE-1110: split from commit.ts).

export interface RepoCommitDeps {
  readonly commit: CommitDeps;
  readonly envelope: Envelope | undefined;
  readonly net: GitHostNet;
  readonly publicUrl: string;
  /** Tests: a fake adapter. */
  readonly adapterFor?: (input: GitAdapterInput) => GitHostAdapter;
  /**
   * Refreshes Kaiju's copy of the Repo from the host now (KOBE-766 `kickMirrorRefresh`; never
   * throws, runs in the background), so `repo_moved` and Update do not wait for the timer.
   */
  readonly refreshMirror?: (teamId: string, repositoryId: string) => void;
  /** Asks the mirror job for a refresh soon (after a pull request push: the commit list). */
  readonly requestMirror?: (teamId: string, repositoryId: string) => Promise<unknown>;
  readonly now?: () => Date;
  /** Tests: between the plan and the first read of the host (review H1's race). */
  readonly afterPlan?: () => Promise<void>;
  /** Tests: after a successful push, before Kaiju's records are written (review M3). */
  readonly afterPush?: () => Promise<void>;
}

export interface RepoCommitRequest extends Omit<CommitRequest, "repoMirror"> {
  /** An agent's commit: the conversation (named in the pull request) and the audit's `viaAgent`. */
  readonly via?: AuditVia;
  /**
   * An agent's commit: the subject its approval (or rule) was for. A push to a git host needs
   * `commit_repo` (review R2-L1: a project that became a Repo after the call was decided is
   * refused rather than pushed under a `commit_project` approval).
   */
  readonly approvedAs?: "commit_project" | "commit_repo";
}

/** Commits to Repos per member per hour (`git-repo-commits:<user>`; shared limiter). */
export const GIT_REPO_COMMIT_RATE: RateLimitRule = { windowMs: 60 * 60_000, max: 60 };
/**
 * Attempts that may reach the host per member per hour (`git-repo-commit-attempts:<user>`, review
 * N1): taken before the first host call, so no member can turn refused or repeated attempts into
 * unbounded traffic on the Workspace's shared credential. Larger than the commit limit, because
 * attempts that end without a push (nothing new, a conflict) count here only.
 */
export const GIT_REPO_COMMIT_ATTEMPT_RATE: RateLimitRule = { windowMs: 60 * 60_000, max: 300 };
/** One push's request cap: the changed files of one commit (Kaiju's file cap is 50 MiB each). */
export const GIT_REPO_COMMIT_MAX_REQUEST_BYTES = 2 * 1024 * 1024 * 1024;
/** One commit's deadline for all its exchanges with the host. */
export const GIT_REPO_COMMIT_DEADLINE_MS = 10 * 60_000;
export const GIT_REPO_COMMIT_DIR_NAME = "kaiju-git-repo-commits";

export type Refused = Extract<CommitResult, { status: "refused" }>;
export const refused = (
  error: CommitRefusal,
  detail?: string,
  extra: { path?: string } = {},
): Refused => ({
  status: "refused",
  error,
  ...(detail === undefined ? {} : { detail }),
  ...extra,
});

/** A refusal raised anywhere below and answered as is. */
export class Stop extends Error {
  constructor(readonly result: Refused) {
    super(result.error);
    this.name = "Stop";
  }
}
export const stop = (error: CommitRefusal, detail?: string, extra?: { path?: string }): Stop =>
  new Stop(refused(error, detail, extra));

export interface Context {
  readonly deps: RepoCommitDeps;
  readonly req: RepoCommitRequest;
  readonly plan: Plan;
  readonly facts: RepoCommitFacts;
  /** Kaiju's base tree of the checkout (the three-way check's base). */
  readonly base: Tree;
  readonly connection: GitConnectionRecord;
  readonly adapter: GitHostAdapter;
  readonly repo: GitRepository;
  readonly defaultBranch: string;
  readonly gitdir: string;
}

export interface Changes {
  readonly edits: ReadonlyMap<string, FileEdit>;
  readonly expected: ReadonlyMap<string, string | null>;
}

export interface Built {
  readonly tree: string;
  /** Every object this commit introduces (blobs, trees, the commit), for the pack. */
  readonly objects: readonly string[];
}

export interface Committed {
  readonly mode: "pull_request" | "direct";
  readonly commitSha: string;
  readonly number?: number;
  readonly url?: string;
  readonly opened?: boolean;
  readonly fallback: boolean;
}

export interface FailureContext {
  readonly deps: RepoCommitDeps;
  readonly req: RepoCommitRequest;
  readonly facts: RepoCommitFacts;
  readonly connection: GitConnectionRecord;
}
