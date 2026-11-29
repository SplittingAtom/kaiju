/**
 * Site console: a Workspace's deletion (`/v1/site/teams/:id/deletion`, KOBE-790/791, spec
 * delete-workspace §5.3, §5.15). The server's `teams` guard enforces the approval rule; the
 * `actions` it returns say what the viewer may try, so the console shows only those. No call here
 * deactivates an account: the API has no such option (§5.5). Responses arrive camelized.
 */
import { apiRequest, type ApiResult } from "../../../api/client";

const enc = encodeURIComponent;

export type WorkspaceState = "active" | "pending_deletion" | "deleting" | "deleted";
export type DeletionRule = "two_admins" | "owner_only";
export type DeletionBlocker = "registry_team" | "last_workspace" | "legal_hold";

export interface DeletionPerson {
  readonly id: string;
  readonly name: string | null;
}

export interface LeftWithoutWorkspace {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

export interface DeletionSummary {
  readonly members: number;
  /** Members in no other active Workspace: their accounts stay active (Q5). */
  readonly leftWithoutWorkspace: readonly LeftWithoutWorkspace[];
  readonly threads: number;
  readonly projects: number;
  readonly files: number;
  readonly bytes: number;
  readonly agents: number;
  readonly skills: number;
  readonly schedules: number;
  readonly connectors: number;
}

export interface DeletionActions {
  readonly request: boolean;
  readonly approve: boolean;
  readonly deny: boolean;
  readonly withdraw: boolean;
  readonly cancel: boolean;
  readonly confirm: boolean;
}

export interface WorkspaceDeletion {
  readonly teamId: string;
  readonly slug: string;
  readonly name: string;
  readonly state: WorkspaceState;
  readonly rule: DeletionRule;
  readonly blockers: readonly DeletionBlocker[];
  /** Null once the Workspace is being deleted (or a server before KOBE-791). */
  readonly summary?: DeletionSummary | null;
  /** The grace period and when it ends (if approved now, or the stored date once approved). */
  readonly grace?: { readonly days: number; readonly seconds: number; readonly endsAt: string };
  readonly request: {
    readonly requestedBy: DeletionPerson | null;
    readonly requestedAt: string | null;
    readonly reason: string | null;
    /** The requester still passes the stored rule; otherwise the request can only be denied. */
    readonly requesterMayAct?: boolean;
  } | null;
  readonly approval: {
    readonly requestedBy: DeletionPerson | null;
    readonly requestedAt: string | null;
    readonly reason: string | null;
    readonly approvedBy: DeletionPerson | null;
    readonly approvedAt: string | null;
    readonly selfApproved: boolean;
    readonly deleteAfter: string | null;
    readonly confirmedBy: DeletionPerson | null;
    readonly confirmedAt: string | null;
    readonly confirmationNeeded?: boolean;
  } | null;
  readonly actions: DeletionActions;
}

type Answer = ApiResult<WorkspaceDeletion>;

const base = (teamId: string) => `/v1/site/teams/${enc(teamId)}/deletion`;

function unwrap(res: ApiResult<{ deletion: WorkspaceDeletion }>): Answer {
  return res.ok ? { ...res, data: res.data.deletion } : res;
}

export async function getWorkspaceDeletion(teamId: string): Promise<Answer> {
  return unwrap(await apiRequest(base(teamId)));
}

/** Asks to delete: a reason (10-2000 characters) and the slug typed as confirmation. */
export async function requestWorkspaceDeletion(
  teamId: string,
  input: { readonly reason: string; readonly slug: string },
): Promise<Answer> {
  return unwrap(
    await apiRequest(base(teamId), {
      method: "POST",
      json: { reason: input.reason, slug: input.slug },
    }),
  );
}

export async function approveWorkspaceDeletion(teamId: string, slug: string): Promise<Answer> {
  return unwrap(await apiRequest(`${base(teamId)}/approve`, { method: "POST", json: { slug } }));
}

export async function denyWorkspaceDeletion(teamId: string): Promise<Answer> {
  return unwrap(await apiRequest(`${base(teamId)}/deny`, { method: "POST" }));
}

export async function withdrawWorkspaceDeletion(teamId: string): Promise<Answer> {
  return unwrap(await apiRequest(`${base(teamId)}/withdraw`, { method: "POST" }));
}

/** The renewed confirmation after a legal hold was released during the grace period (§5.6). */
export async function confirmWorkspaceDeletion(teamId: string): Promise<Answer> {
  return unwrap(await apiRequest(`${base(teamId)}/confirm`, { method: "POST" }));
}

export async function cancelWorkspaceDeletion(teamId: string, reason: string): Promise<Answer> {
  return unwrap(await apiRequest(`${base(teamId)}/cancel`, { method: "POST", json: { reason } }));
}
