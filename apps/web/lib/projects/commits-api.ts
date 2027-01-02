/**
 * Project checkouts, commits and history (Workspaces CM2-CM7, KOBE-581) over the shared client.
 * Shapes follow `packages/protocol/src/project-commits.ts` (KOBE-576), camelized by the client.
 * The routes are KOBE-579's; two are this ticket's reading of the spec where the protocol is
 * silent (the caller's own checkouts, and one checkout with its pending changes): see
 * docs/ledger/KOBE-581.md "Open for 579/582". The server decides; the UI only hides controls.
 */
import {
  apiDownload,
  apiReadCapped,
  apiRequest,
  type ApiResult,
  type CappedBytes,
} from "../api/client";
import { answered, readableCommit } from "./readable";

export interface ProjectCheckout {
  readonly projectId: string;
  readonly slug: string;
  /** Null when the project had no commit when it was checked out. */
  readonly baseCommitId: string | null;
  readonly baseCommitSeq: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ProjectDiffEntry =
  | { readonly change: "added"; readonly path: string; readonly sizeBytes: number }
  | {
      readonly change: "modified";
      readonly path: string;
      readonly sizeBytes: number;
      readonly previousSizeBytes: number;
    }
  | { readonly change: "deleted"; readonly path: string; readonly previousSizeBytes: number };

/** The caller's checkout with what changed against its base ("Changes", CM8). */
export interface CheckoutState extends ProjectCheckout {
  readonly diff: readonly ProjectDiffEntry[];
}

export interface WorkingCopy extends ProjectCheckout {
  readonly userId: string;
  /** Files the working copy changes against its base: uncommitted work (KOBE-780). */
  readonly changedFiles: number;
}

export interface ProjectCommit {
  readonly id: string;
  readonly projectId: string;
  readonly seq: number;
  readonly parentId: string | null;
  readonly authorUserId: string;
  readonly authorKind: "user" | "agent";
  readonly threadId: string | null;
  readonly runId: string | null;
  /** KOBE-1207: the agent that saved it, as named then. Null or absent: not known, or personal. */
  readonly agentName?: string | null | undefined;
  readonly bySchedule?: boolean | undefined;
  readonly message: string;
  readonly fileCount: number;
  readonly bytes: number;
  readonly createdAt: string;
}

export interface ProjectTreeEntry {
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly executable: boolean;
}

export interface ProjectHistoryPage {
  readonly commits: readonly ProjectCommit[];
  readonly nextBefore: number | null;
}

export interface ProjectCommitDetail {
  readonly commit: ProjectCommit;
  readonly tree: readonly ProjectTreeEntry[];
  readonly diff: readonly ProjectDiffEntry[];
}

export type CommitResult =
  | { readonly status: "committed"; readonly seq: number; readonly commitId: string }
  | { readonly status: "nothing_to_commit" }
  /** KOBE-767: a commit to a Repo went to a branch with a pull request (opened or added to). */
  | {
      readonly status: "pull_request";
      readonly branch: string;
      readonly commitSha: string;
      readonly number: number;
      /** The pull request on the host; "" when the host gave no link Kaiju could keep. */
      readonly url: string;
      readonly opened: boolean;
      /** Direct commits were allowed but the host refused the default branch. */
      readonly fallback: boolean;
    }
  /** KOBE-767: a commit to a Repo pushed straight to its default branch. */
  | {
      readonly status: "pushed";
      readonly branch: string;
      readonly commitSha: string;
      readonly seq: number | null;
      readonly commitId: string | null;
    };

/** `GET /v1/projects/:id/repo-status` (KOBE-767): where the caller's commits to a Repo go. */
export interface RepoCommitInfo {
  readonly repo: {
    readonly defaultBranch: string;
    readonly directCommits: boolean;
    readonly canCommit: boolean;
    readonly pullRequest: {
      readonly branch: string;
      readonly number: number;
      readonly url: string;
    } | null;
    readonly workingCopy: {
      readonly branch: string | null;
      readonly headSha: string | null;
      readonly upstream: string | null;
      readonly ahead: number;
      readonly behind: number;
      readonly dirty: boolean;
      readonly fetched: boolean;
      readonly problem: string | null;
      readonly reportedAt: string;
    } | null;
  } | null;
}

/** `POST /v1/projects/:id/commits/from-proposal` (KOBE-591): Accept on an agent's proposal. */
export interface FromProposalResult {
  readonly status: "committed";
  readonly seq: number;
  readonly commitId: string;
}

export interface UpdateResult {
  readonly baseCommitSeq: number | null;
  /** Paths both sides changed: the head's version took them, the member's edit sits beside. */
  readonly conflictPaths: readonly string[];
}

/** Longest commit message (CM1; `PROJECT_COMMIT_MESSAGE_MAX` in the protocol). */
export const COMMIT_MESSAGE_MAX = 500;

export interface ProjectCommitsApi {
  /** `POST /v1/projects/:id/checkout` (editor+, idempotent). */
  checkout(id: string): Promise<ApiResult<ProjectCheckout>>;
  /** `GET /v1/me/checkouts`: the caller's checkouts in the active workspace (the editing marks). */
  myCheckouts(): Promise<ApiResult<readonly ProjectCheckout[]>>;
  /** `GET /v1/projects/:id/checkout`: the caller's checkout and its diff; 404 = none. */
  checkoutState(id: string): Promise<ApiResult<CheckoutState | null>>;
  /** `DELETE /v1/projects/:id/checkout` (discard, 204). */
  discard(id: string): Promise<ApiResult<void>>;
  /** `POST /v1/projects/:id/commit`; 409 `commit_conflict` when the head moved on. */
  commit(id: string, message: string): Promise<ApiResult<CommitResult>>;
  /** `POST /v1/projects/:id/checkout/update`. */
  update(id: string): Promise<ApiResult<UpdateResult>>;
  /** `GET /v1/projects/:id/repo-status` (KOBE-767); `repo` null for an ordinary project. */
  repoStatus(id: string): Promise<ApiResult<RepoCommitInfo>>;
  /** `GET /v1/projects/:id/checkouts` (owners, admins: "Working copies"). */
  workingCopies(id: string): Promise<ApiResult<readonly WorkingCopy[]>>;
  history(id: string, before?: number | null): Promise<ApiResult<ProjectHistoryPage>>;
  commitDetail(id: string, seq: number): Promise<ApiResult<ProjectCommitDetail>>;
  /** A file as it was at commit `seq`. */
  downloadAt(id: string, seq: number, path: string): Promise<ApiResult<Uint8Array>>;
  /** Its first `maxBytes`, as `FilesApi.read` (a shared folder's file in a tab, KOBE-1204). */
  readAt(
    id: string,
    seq: number,
    path: string,
    maxBytes: number,
    wholeOnly?: boolean,
  ): Promise<ApiResult<CappedBytes>>;
  /**
   * The thread owner accepts a proposal for a file of the project: the server commits exactly the
   * recorded content (never the client's). 409 `proposal_stale` / `proposal_not_allowed`.
   */
  commitFromProposal(
    id: string,
    body: { readonly threadId: string; readonly proposalId: string; readonly message?: string },
  ): Promise<ApiResult<FromProposalResult>>;
  /**
   * A new commit whose tree is the tree at `seq` (editor+); answers like a commit. `headSeq`: the
   * newest one the member saw; 409 `commit_conflict` when there is a newer one.
   */
  revert(id: string, seq: number, headSeq?: number): Promise<ApiResult<CommitResult>>;
  /**
   * One file back to its version at `seq`, as a new version (editor+, where changes are saved
   * directly). `base`: the version of the file the member sees now, null when there is none; 409
   * `commit_conflict` when it is another one.
   */
  restoreFile(
    id: string,
    seq: number,
    path: string,
    base: string | null,
  ): Promise<ApiResult<CommitResult>>;
}

const enc = encodeURIComponent;
/** A path's segments each encoded, the slashes kept. */
const encPath = (path: string) => path.split("/").map(enc).join("/");

/**
 * The document of an HTML file as it was at a commit (KOBE-878, html-iteration HI9), for the
 * commit Compare's sandboxed iframe (never `srcdoc`). A frame can't send `X-Kaiju-Team`, so the
 * team goes in the query; the server serves it as the workspace frame.
 */
export function projectCommitFrameUrl(
  projectId: string,
  seq: number,
  path: string,
  teamId: string,
): string {
  const query = new URLSearchParams({ path, team: teamId }).toString();
  return `/v1/projects/${enc(projectId)}/commits/${seq}/frame?${query}`;
}

export type TreeChange = "added" | "modified" | "deleted";

/** The files that differ between two commits' trees, by path (KOBE-878). */
export function treeChanges(
  older: readonly ProjectTreeEntry[],
  newer: readonly ProjectTreeEntry[],
): readonly { readonly path: string; readonly change: TreeChange }[] {
  const before = new Map(older.map((e) => [e.path, e.sha256]));
  const after = new Map(newer.map((e) => [e.path, e.sha256]));
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  return paths.flatMap((path) => {
    const a = before.get(path);
    const b = after.get(path);
    if (a === b) return [];
    const change: TreeChange = a === undefined ? "added" : b === undefined ? "deleted" : "modified";
    return [{ path, change }];
  });
}

export function createCommitsApi(teamId: string, fetchFn?: typeof fetch): ProjectCommitsApi {
  const call = <T>(path: string, method: "GET" | "POST" | "DELETE" = "GET", json?: unknown) =>
    apiRequest<T>(path, { method, json, teamId, fetchFn });
  const base = (id: string) => `/v1/projects/${enc(id)}`;
  return {
    checkout: (id) => call(`${base(id)}/checkout`, "POST", {}),
    myCheckouts: async () => {
      const res = await call<{ checkouts: ProjectCheckout[] }>("/v1/me/checkouts");
      return res.ok ? { ...res, data: res.data.checkouts } : res;
    },
    checkoutState: async (id) => {
      const res = await call<CheckoutState>(`${base(id)}/checkout`);
      if (!res.ok && res.error.status === 404) return { ok: true, status: 404, data: null };
      return res;
    },
    discard: (id) => call(`${base(id)}/checkout`, "DELETE"),
    commit: (id, message) => call(`${base(id)}/commit`, "POST", { message }),
    update: (id) => call(`${base(id)}/checkout/update`, "POST", {}),
    repoStatus: (id) => call(`${base(id)}/repo-status`),
    workingCopies: async (id) => {
      const res = await call<{ checkouts: WorkingCopy[] }>(`${base(id)}/checkouts`);
      return res.ok ? { ...res, data: res.data.checkouts } : res;
    },
    history: (id, before) =>
      answered(
        call<ProjectHistoryPage>(`${base(id)}/commits${before == null ? "" : `?before=${before}`}`),
        (page) => ({ ...page, commits: page.commits.map(readableCommit) }),
      ),
    commitDetail: (id, seq) =>
      answered(call<ProjectCommitDetail>(`${base(id)}/commits/${seq}`), (detail) => ({
        ...detail,
        commit: readableCommit(detail.commit),
      })),
    downloadAt: (id, seq, path) =>
      apiDownload(`${base(id)}/commits/${seq}/files/${encPath(path)}`, { teamId, fetchFn }),
    readAt: (id, seq, path, maxBytes, wholeOnly = false) =>
      apiReadCapped(`${base(id)}/commits/${seq}/files/${encPath(path)}`, maxBytes, {
        teamId,
        fetchFn,
        wholeOnly,
      }),
    commitFromProposal: (id, { threadId, proposalId, message }) =>
      call(`${base(id)}/commits/from-proposal`, "POST", {
        thread_id: threadId,
        proposal_id: proposalId,
        ...(message === undefined ? {} : { message }),
      }),
    revert: (id, seq, headSeq) =>
      call(
        `${base(id)}/commits/${seq}/revert`,
        "POST",
        headSeq === undefined ? {} : { head_seq: headSeq },
      ),
    restoreFile: (id, seq, path, base256) =>
      call(`${base(id)}/commits/${seq}/restore`, "POST", { path, base_sha256: base256 }),
  };
}

/** The diff's size in words: "3 changes" (CM8 "Changes"). */
export function changesLabel(count: number): string {
  return count === 1 ? "1 change" : `${count} changes`;
}
