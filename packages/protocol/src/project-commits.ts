import { z } from "zod";
import { idSchema, uuidSchema, timestampSchema } from "./common.js";
import { PLAIN_TEXT_MESSAGE, isPlainText } from "./plain-text.js";
import { sha256HexSchema, workspacePathSchema } from "./workspace-paths.js";

/**
 * Project commits contract (KOBE-576, Workspaces WS-1; docs/specs/workspaces.md CM1-CM7, GV2-GV4).
 * Additive and strict. A project's files are a tree with a history of commits: the tree of each
 * (stored as changes, `project_tree_entries`), a per-member checkout that records the commit it started from,
 * and server-side commit, update, discard and revert. The routes live in WS-4 (KOBE-579); this
 * file only fixes the shapes.
 */

/** Longest commit message (CM1), in characters. */
export const PROJECT_COMMIT_MESSAGE_MAX = 500;
/** Default hard cap of commits kept per project (GV3); older ones are pruned. */
export const PROJECT_HISTORY_MAX_COMMITS = 1000;
/** Default most projects mounted in one member's scratchspace (MT3); a workspace setting may change it. */
export const PROJECT_MOUNTS_MAX_PER_MEMBER = 20;
/** Page size bounds of the history list. */
export const PROJECT_HISTORY_PAGE_DEFAULT = 50;
export const PROJECT_HISTORY_PAGE_MAX = 200;

/**
 * Team audit events of the workspaces lane (GV4); packages/db defines them in KOBE-577.
 * `project.visibility_changed` is retired (KOBE-587): no longer written, old rows stay.
 */
export const PROJECT_AUDIT_EVENTS = [
  "project.owner_transferred",
  "project.checked_out",
  "project.checkout_discarded",
  "project.committed",
  "project.commit_reverted",
  "project.history_pruned",
] as const;
export type ProjectAuditEvent = (typeof PROJECT_AUDIT_EVENTS)[number];

/**
 * Error codes this file adds to the project API (`quota_exceeded` and `read_only` already exist in
 * `PROJECT_ERROR_CODES`). HTTP status in brackets, informative.
 */
export const PROJECT_COMMIT_ERROR_CODES = [
  "commit_conflict", // 409 the head moved since the checkout's base: run Update first
  "nothing_to_commit", // 200 as a status, never an error on the REST route; kept for the wire
  "too_many_mounts", // 409 the member's mounted-project cap (MT3)
  "checkout_required", // 409 a write inside a project folder without a checkout
  "saves_directly", // 409 the project or folder saves directly: no checkout or commit (KOBE-1201)
  "commit_not_found", // 404 no such seq in this project (also once pruned)
  "proposal_not_found", // 404 no such proposal in that thread (or its run was compacted)
  "proposal_stale", // 409 the file changed in the project after the agent proposed the edit
  "proposal_not_allowed", // 409 the proposal can no longer be accepted (see its reason)
  "project_is_repo", // 409 a Repo takes no Kaiju commits or file changes (KOBE-765, G17)
  "conversion_in_progress", // 409 the project is being converted to a Repo (KOBE-765)
  "repo_moved", // 409 a Repo's default branch moved on the host since Kaiju's copy: Update, then commit (KOBE-767)
  "repo_unavailable", // 409 a Repo's connection, host or repository cannot take the commit now (KOBE-767)
  "repo_push_rejected", // 409 the git host refused the push (hook, size, protection) (KOBE-767)
  "rate_limited", // 429 too many commits to Repos; `retry_after_seconds` (KOBE-767)
] as const;
export const projectCommitErrorCodeSchema = z.enum(PROJECT_COMMIT_ERROR_CODES);
export type ProjectCommitErrorCode = z.infer<typeof projectCommitErrorCodeSchema>;

const messageSchema = z.string().trim().min(1).max(PROJECT_COMMIT_MESSAGE_MAX);
/** In a request (KOBE-1214); may have line breaks. */
const newMessageSchema = messageSchema.refine(isPlainText, { message: PLAIN_TEXT_MESSAGE });
const seqSchema = z.number().int().positive();
const countSchema = z.number().int().nonnegative();

/** `quota_exceeded` says which limit was hit (GV2). */
export const PROJECT_QUOTA_LIMITS = ["bytes", "objects"] as const;
export const projectQuotaLimitSchema = z.enum(PROJECT_QUOTA_LIMITS);
export const projectQuotaErrorSchema = z.strictObject({
  code: z.literal("quota_exceeded"),
  message: z.string().max(2000),
  limit: projectQuotaLimitSchema,
});
export type ProjectQuotaError = z.infer<typeof projectQuotaErrorSchema>;

/** 409 body of a commit whose base is behind the head. */
export const commitConflictErrorSchema = z.strictObject({
  code: z.literal("commit_conflict"),
  message: z.string().max(2000),
  head_seq: seqSchema,
});
export type CommitConflictError = z.infer<typeof commitConflictErrorSchema>;

/** 409 body of a project conversation refused by the mount cap. */
export const tooManyMountsErrorSchema = z.strictObject({
  code: z.literal("too_many_mounts"),
  message: z.string().max(2000),
  limit: z.number().int().positive(),
});
export type TooManyMountsError = z.infer<typeof tooManyMountsErrorSchema>;

// ----------------------------------------------------------------------------- records

export const PROJECT_COMMIT_AUTHOR_KINDS = ["user", "agent"] as const;

/** One commit (CM1). `seq` is 1, 2, 3... per project; `parent_id` null for the first. */
export const projectCommitSchema = z.strictObject({
  id: uuidSchema,
  project_id: uuidSchema,
  seq: seqSchema,
  parent_id: uuidSchema.nullable(),
  author_user_id: uuidSchema,
  author_kind: z.enum(PROJECT_COMMIT_AUTHOR_KINDS),
  thread_id: uuidSchema.nullable(),
  run_id: uuidSchema.nullable(),
  /**
   * KOBE-1207 (UI8): the agent that saved it, as it was called then. Null for a member's own version,
   * a personal agent and versions from before; absent on older answers. Written by members: data.
   */
  agent_name: z.string().max(200).nullable().optional(),
  /** Saved by an agent in a scheduled run. Absent on older answers. */
  by_schedule: z.boolean().optional(),
  message: messageSchema,
  file_count: countSchema,
  bytes: countSchema,
  created_at: timestampSchema,
});
export type ProjectCommit = z.infer<typeof projectCommitSchema>;

/** One file of a commit's snapshot tree (CM1). */
export const projectTreeEntrySchema = z.strictObject({
  path: workspacePathSchema,
  sha256: sha256HexSchema,
  /** Opaque storage reference, never a URL or a credential. */
  blob_ref: z.string().min(1).max(512),
  size_bytes: countSchema,
  mime_type: z.string().min(1).max(255),
  executable: z.boolean(),
});
export type ProjectTreeEntry = z.infer<typeof projectTreeEntrySchema>;

/** A member's checkout of a project (CM2): the commit the working copy started from. */
export const projectCheckoutSchema = z.strictObject({
  project_id: uuidSchema,
  slug: z
    .string()
    .max(40)
    .regex(/^[a-z0-9][a-z0-9-]*$/, "invalid project slug"),
  /** Null when the project had no commit when it was checked out. */
  base_commit_id: uuidSchema.nullable(),
  base_commit_seq: seqSchema.nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
export type ProjectCheckout = z.infer<typeof projectCheckoutSchema>;

// ----------------------------------------------------------------------------- checkout, commit

/** `POST /v1/projects/:id/checkout` (editor+, idempotent) -> 200 {@link projectCheckoutSchema}. Empty body. */
export const checkoutProjectRequestSchema = z.strictObject({});
export type CheckoutProjectRequest = z.infer<typeof checkoutProjectRequestSchema>;

/**
 * `GET /v1/projects/:id/checkouts` (owners, admins: "Working copies") -> list with the member and
 * `changed_files`, how many files the working copy changes against its base (uncommitted work a
 * project delete would discard, KOBE-780).
 */
export const projectCheckoutsResponseSchema = z.strictObject({
  checkouts: z.array(
    projectCheckoutSchema.extend({
      user_id: uuidSchema,
      changed_files: z.number().int().nonnegative(),
    }),
  ),
});
export type ProjectCheckoutsResponse = z.infer<typeof projectCheckoutsResponseSchema>;

/** `POST /v1/projects/:id/commit` (editor+). */
export const commitProjectRequestSchema = z.strictObject({ message: newMessageSchema });
export type CommitProjectRequest = z.infer<typeof commitProjectRequestSchema>;

/** A git commit id on the host (SHA-1, or SHA-256 for a SHA-256 repository). */
export const gitCommitShaSchema = z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/);
/** A branch Kaiju pushed a Repo commit to (`refs/heads/<branch>`, at most 255 characters). */
export const repoBranchSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^\s:~^?*[\\]+$/);
/** The host's web link, or "" when the host gave none Kaiju could keep. */
const hostWebUrlSchema = z.union([z.url({ protocol: /^https?$/ }).max(2048), z.literal("")]);

/**
 * KOBE-767 (spec workspace-git G18, GQ11): a commit to a Repo from Kaiju's commit flow became a git
 * commit on the host. By default it is pushed to a branch of its own and a pull request is opened
 * (`opened`: true) or, while the member's pull request from the same working copy is still open,
 * added to it (`opened`: false). `fallback`: the connection allows direct commits but the host
 * refused one to the default branch (a protected branch), so a pull request was opened instead.
 */
export const repoPullRequestCommitSchema = z.strictObject({
  status: z.literal("pull_request"),
  branch: repoBranchSchema,
  commit_sha: gitCommitShaSchema,
  number: z.number().int().positive(),
  url: hostWebUrlSchema,
  opened: z.boolean(),
  fallback: z.boolean(),
});
export type RepoPullRequestCommit = z.infer<typeof repoPullRequestCommitSchema>;

/**
 * KOBE-767: a commit to a Repo pushed straight to its default branch (the connection allows direct
 * commits, G18). `seq`/`commit_id`: Kaiju's copy of the Repo took the same commit; null when the
 * working copy changed meanwhile (Kaiju's copy then follows at its next refresh).
 */
export const repoPushedCommitSchema = z.strictObject({
  status: z.literal("pushed"),
  branch: repoBranchSchema,
  commit_sha: gitCommitShaSchema,
  seq: seqSchema.nullable(),
  commit_id: uuidSchema.nullable(),
});
export type RepoPushedCommit = z.infer<typeof repoPushedCommitSchema>;

/** A member's Repo working copy as their sandbox last reported it (KOBE-767, G19). */
export const repoWorkingCopySchema = z.strictObject({
  /** Null: detached HEAD. */
  branch: repoBranchSchema.nullable(),
  head_sha: gitCommitShaSchema.nullable(),
  /** What ahead/behind count against (`origin/<branch>`, else `origin/<default>`). */
  upstream: repoBranchSchema.nullable(),
  ahead: z.number().int().min(0).max(10_000),
  behind: z.number().int().min(0).max(10_000),
  /** Uncommitted changes in the working copy. */
  dirty: z.boolean(),
  /** False when the last fetch failed: `behind` may be stale. */
  fetched: z.boolean(),
  problem: z.string().max(200).nullable(),
  reported_at: timestampSchema,
});
export type RepoWorkingCopy = z.infer<typeof repoWorkingCopySchema>;

/**
 * `GET /v1/projects/:id/repo-status` (KOBE-767, readers and up): where the caller's commits to
 * this Repo go and what is in flight. `repo` null for a project that is not a Repo.
 * `direct_commits`: the connection allows committing straight to `default_branch` (where the host
 * permits it); otherwise commits open a pull request. `can_commit`: the caller may commit here now
 * (editor or owner, the Contributor role, the connection at Read and write). `pull_request`: the
 * caller's pull request from their working copy that the next commit adds to while it is open.
 */
export const repoCommitInfoSchema = z.strictObject({
  repo: z
    .strictObject({
      default_branch: repoBranchSchema,
      direct_commits: z.boolean(),
      can_commit: z.boolean(),
      pull_request: z
        .strictObject({
          branch: repoBranchSchema,
          number: z.number().int().positive(),
          url: hostWebUrlSchema,
        })
        .nullable(),
      working_copy: repoWorkingCopySchema.nullable(),
    })
    .nullable(),
});
export type RepoCommitInfo = z.infer<typeof repoCommitInfoSchema>;

/**
 * 200 answers of commit and revert. A conflict is the 409 {@link commitConflictErrorSchema}, a
 * quota refusal the 413 {@link projectQuotaErrorSchema}. A commit to a Repo answers
 * {@link repoPullRequestCommitSchema} or {@link repoPushedCommitSchema} (KOBE-767).
 */
export const commitProjectResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("committed"), seq: seqSchema, commit_id: uuidSchema }),
  z.strictObject({ status: z.literal("nothing_to_commit") }),
  repoPullRequestCommitSchema,
  repoPushedCommitSchema,
]);
export type CommitProjectResponse = z.infer<typeof commitProjectResponseSchema>;

// ----------------------------------------------------------------------------- accept a proposal

/**
 * `POST /v1/projects/:id/commits/from-proposal` (KOBE-591, projects-in-conversations PE4-PE6): the
 * thread's owner accepts an agent's `propose_file_edit` for a file of the conversation's project, or
 * of a shared folder attached to the conversation (KOBE-1213);
 * the server commits exactly the recorded content (never content from the request) as the head
 * tree with that one file replaced or added. `message` (the edited commit message) defaults to
 * the proposal's summary. Idempotent on `proposal_id`: a second accept answers the same commit.
 */
export const commitFromProposalRequestSchema = z.strictObject({
  thread_id: uuidSchema,
  proposal_id: uuidSchema,
  message: newMessageSchema.optional(),
});
export type CommitFromProposalRequest = z.infer<typeof commitFromProposalRequestSchema>;

export const commitFromProposalResponseSchema = z.strictObject({
  status: z.literal("committed"),
  seq: seqSchema,
  commit_id: uuidSchema,
});
export type CommitFromProposalResponse = z.infer<typeof commitFromProposalResponseSchema>;

/** 409: the file at the head is no longer the proposal's base (or a new file now exists). */
export const proposalStaleErrorSchema = z.strictObject({
  code: z.literal("proposal_stale"),
  message: z.string().max(2000),
  head_seq: seqSchema,
});
export type ProposalStaleError = z.infer<typeof proposalStaleErrorSchema>;

/**
 * Why a proposal can no longer be accepted (PE5): the conversation `moved` to another project (or
 * out of it), the shared folder was `detached` from it (KOBE-1213), the member has `no_edit_access` now, the project is `archived`, or the proposal is
 * for the member's own files (`not_a_project_proposal`: accepted with the save route instead).
 */
export const PROPOSAL_NOT_ALLOWED_REASONS = [
  "moved",
  "detached",
  "no_edit_access",
  "archived",
  "not_a_project_proposal",
] as const;
export const proposalNotAllowedErrorSchema = z.strictObject({
  code: z.literal("proposal_not_allowed"),
  message: z.string().max(2000),
  reason: z.enum(PROPOSAL_NOT_ALLOWED_REASONS),
});
export type ProposalNotAllowedError = z.infer<typeof proposalNotAllowedErrorSchema>;

/**
 * `POST /v1/projects/:id/checkout/update` -> 200. The head's version takes a path both sides
 * changed and the member's edit stays beside it as `<name>.conflict-<time><ext>` (D13); those
 * paths are listed. The base moves to the head.
 */
export const updateCheckoutResponseSchema = z.strictObject({
  base_commit_seq: seqSchema.nullable(),
  conflict_paths: z.array(workspacePathSchema).max(500),
});
export type UpdateCheckoutResponse = z.infer<typeof updateCheckoutResponseSchema>;

/** `DELETE /v1/projects/:id/checkout` -> 204, no body (discard). */

// ----------------------------------------------------------------------------- history, diff, revert

/** `GET /v1/projects/:id/commits?before=&limit=`: `before` is a seq, newest first below it. */
export const projectHistoryQuerySchema = z.strictObject({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(PROJECT_HISTORY_PAGE_MAX).optional(),
});
export type ProjectHistoryQuery = z.infer<typeof projectHistoryQuerySchema>;

export const projectHistoryResponseSchema = z.strictObject({
  commits: z.array(projectCommitSchema).max(PROJECT_HISTORY_PAGE_MAX),
  /** Pass as `before` for the next page; null = no older commit. */
  next_before: seqSchema.nullable(),
});
export type ProjectHistoryResponse = z.infer<typeof projectHistoryResponseSchema>;

export const projectDiffEntrySchema = z.discriminatedUnion("change", [
  z.strictObject({
    change: z.literal("added"),
    path: workspacePathSchema,
    size_bytes: countSchema,
  }),
  z.strictObject({
    change: z.literal("modified"),
    path: workspacePathSchema,
    size_bytes: countSchema,
    previous_size_bytes: countSchema,
  }),
  z.strictObject({
    change: z.literal("deleted"),
    path: workspacePathSchema,
    previous_size_bytes: countSchema,
  }),
]);
export type ProjectDiffEntry = z.infer<typeof projectDiffEntrySchema>;

/** `GET /v1/projects/:id/commits/:seq`: the commit, its tree and the diff to its parent. */
export const projectCommitDetailSchema = z.strictObject({
  commit: projectCommitSchema,
  /** At most the files of a shared folder (KOBE-1202); the diff, two full ones. */
  tree: z.array(projectTreeEntrySchema).max(1000),
  diff: z.array(projectDiffEntrySchema).max(2000),
});
export type ProjectCommitDetail = z.infer<typeof projectCommitDetailSchema>;

/**
 * `POST /v1/projects/:id/commits/:seq/revert` (editor+): a new commit whose tree is the tree at
 * `seq`; `message` absent = the server writes `Revert to #<seq>`. Answers like a commit.
 *
 * `head_seq` is the newest version the member saw: 409 `commit_conflict` when there is a newer one,
 * so a save they have not seen is never undone. Required where changes are saved directly
 * (KOBE-1203, SV2).
 */
export const revertProjectRequestSchema = z.strictObject({
  message: newMessageSchema.optional(),
  head_seq: seqSchema.optional(),
});
export type RevertProjectRequest = z.infer<typeof revertProjectRequestSchema>;

/**
 * `POST /v1/projects/:id/commits/:seq/restore` (KOBE-1201, SF9; anyone who may edit): a new commit
 * in which `path` is as it was at `seq`, every other file unchanged; also brings back a file
 * deleted since. Answers as revert does; 404 `not_found` when `seq` has no such file. Only where
 * changes are saved directly (409 `checkout_required` otherwise).
 *
 * `base_sha256` is the version the member sees at `path` now, `null` when there is no such file
 * (KOBE-1203, SV2): 409 `commit_conflict` when it is another one.
 */
export const restoreProjectFileRequestSchema = z.strictObject({
  path: workspacePathSchema,
  base_sha256: sha256HexSchema.nullable(),
  message: newMessageSchema.optional(),
});
export type RestoreProjectFileRequest = z.infer<typeof restoreProjectFileRequestSchema>;

// ----------------------------------------------------------------------------- agent commit (CM6)

/**
 * Model-facing input of `commit_project` (capability `projects`, registered only when
 * `run.start.project.access` is `write`). The project is the thread's own and the files are the
 * working copy the agent just pushed; neither is chosen by the model.
 */
export const commitProjectToolInputSchema = z.strictObject({ message: newMessageSchema });
export type CommitProjectToolInput = z.infer<typeof commitProjectToolInputSchema>;

/**
 * Hello capability of agents that understand the Repo outcomes of `commit_project` (KOBE-767):
 * `pull_request` and `pushed`. An agent without it gets those as a failed call whose message says
 * what happened (its parser fails closed on an unknown status).
 */
export const CAPABILITY_REPO_COMMITS = "repo_commits";

/**
 * What the server answers an agent commit (CM6). `pending_approval`: the signed approval is open
 * and the commit happens when it is granted, over the same canonical input. `pull_request` and
 * `pushed` (KOBE-767): the project is a Repo and the commit went to the git host; only to agents
 * announcing {@link CAPABILITY_REPO_COMMITS}.
 */
export const projectCommitOutcomeSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("committed"), seq: seqSchema }),
  z.strictObject({ status: z.literal("commit_conflict"), head_seq: seqSchema }),
  z.strictObject({ status: z.literal("nothing_to_commit") }),
  z.strictObject({ status: z.literal("pending_approval") }),
  z.strictObject({
    status: z.literal("pull_request"),
    branch: repoBranchSchema,
    number: z.number().int().positive(),
    url: hostWebUrlSchema,
    opened: z.boolean(),
  }),
  z.strictObject({
    status: z.literal("pushed"),
    branch: repoBranchSchema,
    seq: seqSchema.nullable(),
  }),
]);
export type ProjectCommitOutcome = z.infer<typeof projectCommitOutcomeSchema>;

/** Open on the sandbox side (like `projectProposeErrorSchema`). */
export const projectCommitFailSchema = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  message: z.string().max(2000),
});
export const projectCommitOkFields = {
  ok: z.literal(true),
  op: z.literal("project_commit"),
  outcome: projectCommitOutcomeSchema,
} as const;
export const projectCommitFailFields = {
  ok: z.literal(false),
  error: projectCommitFailSchema,
} as const;

/** kaiju-tools request (fd 4); member of the tools request union. */
export const projectCommitToolsRequestSchema = z.strictObject({
  id: idSchema,
  op: z.literal("project.commit"),
  tool_call_id: idSchema,
  tool: z.literal("commit_project"),
  input: commitProjectToolInputSchema,
});
export type ProjectCommitToolsRequest = z.infer<typeof projectCommitToolsRequestSchema>;

// ----------------------------------------------------------------------------- list, owner transfer

/**
 * `GET /v1/projects?role=editor&include_archived=&kind=` (PJ2): `role=editor` = only projects the
 * caller may edit. Shared folders are left out unless asked for: `kind=folder` lists only them
 * (KOBE-1201), so a client that does not know folders never shows one as a project.
 */
export const listProjectsQuerySchema = z.strictObject({
  role: z.literal("editor").optional(),
  kind: z.literal("folder").optional(),
  include_archived: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});
export type ListProjectsQuery = z.infer<typeof listProjectsQuerySchema>;

/**
 * `POST /v1/projects/:id/owner` (PR5; owners and team admins) -> 200. The target must be in the
 * workspace; it becomes an owner. `previous_owner_user_id` is the caller when an owner handed
 * over (who stays an editor), null when a team admin assigned one.
 */
export const transferOwnerRequestSchema = z.strictObject({ user_id: uuidSchema });
export type TransferOwnerRequest = z.infer<typeof transferOwnerRequestSchema>;
export const transferOwnerResponseSchema = z.strictObject({
  project_id: uuidSchema,
  owner_user_id: uuidSchema,
  previous_owner_user_id: uuidSchema.nullable(),
});
export type TransferOwnerResponse = z.infer<typeof transferOwnerResponseSchema>;
