/**
 * A Workbench draft's revisions (KOBE-961 server, KOBE-963 builder; skill builder SB-9, SB-D4):
 * every content change is a revision with who made it (a member, or a member's agent in a run),
 * when and a one-line summary, holding the draft's file set after it by content hash. Undo puts
 * back the revision before the newest; restore puts back any kept one. Both name the draft
 * revision they were made against (`If-Match`) and are refused (409 `agent_turn`) while an agent
 * turn holds the draft.
 */
import { apiRequest, apiTextFile, type ApiResult } from "../api/client";
import { filePath, type DraftSummary } from "./drafts-api";

const enc = encodeURIComponent;
const BASE = "/v1/skills/drafts";

export interface RevisionAuthor {
  readonly kind: "member" | "agent";
  readonly userId: string;
  /** The member's display name (for an agent: whose agent); null when unknown. */
  readonly name: string | null;
}

export interface RevisionFile {
  readonly path: string;
  readonly sha256: string;
}

export interface DraftRevision {
  readonly rev: number;
  readonly author: RevisionAuthor;
  /** The agent's run (agent revisions only). */
  readonly runId: string | null;
  readonly summary: string;
  readonly at: string;
  /** The revision whose files it put back (an Undo or a restore); null for an edit. */
  readonly restoredFrom: number | null;
  /** Older revisions folded into this one (only the last 100 are kept). */
  readonly squashed: number;
  readonly files: readonly RevisionFile[];
}

/** A builder edit waiting for the agent's turn to end (SB-10). */
export interface HeldEdit {
  readonly path: string;
  readonly deleted: boolean;
  readonly author: { readonly userId: string; readonly name: string | null };
  readonly queuedAt: string;
}

export interface DraftRevisions {
  readonly draft: DraftSummary;
  readonly agentTurn: boolean;
  /** Newest first. */
  readonly revisions: readonly DraftRevision[];
  readonly queued: readonly HeldEdit[];
}

export interface PutBack {
  readonly rev: number;
  readonly restoredFrom: number;
  readonly draft: DraftSummary;
}

export function listRevisions(teamId: string, id: string): Promise<ApiResult<DraftRevisions>> {
  return apiRequest(`${BASE}/${enc(id)}/revisions`, { teamId });
}

/** A text file's content at a kept revision. */
export async function readRevisionText(
  teamId: string,
  id: string,
  rev: number,
  path: string,
): Promise<ApiResult<string>> {
  const res = await apiTextFile(`${BASE}/${enc(id)}/revisions/${rev}/files/${filePath(path)}`, {
    teamId,
  });
  return res.ok ? { ...res, data: res.data.text } : res;
}

export function undoDraft(teamId: string, id: string, rev: number): Promise<ApiResult<PutBack>> {
  return apiRequest(`${BASE}/${enc(id)}/undo`, {
    method: "POST",
    json: {},
    ifMatch: `"${rev}"`,
    teamId,
  });
}

export function restoreRevision(
  teamId: string,
  id: string,
  rev: number,
  to: number,
): Promise<ApiResult<PutBack>> {
  return apiRequest(`${BASE}/${enc(id)}/revisions/${to}/restore`, {
    method: "POST",
    json: {},
    ifMatch: `"${rev}"`,
    teamId,
  });
}

/** What changed from `before` to `after`, by path: added, edited (another hash) or deleted. */
export type FileChange = {
  readonly path: string;
  readonly kind: "added" | "edited" | "deleted";
};

export function changedFiles(
  before: readonly RevisionFile[] | undefined,
  after: readonly RevisionFile[],
): readonly FileChange[] {
  const was = new Map((before ?? []).map((f) => [f.path, f.sha256]));
  const now = new Map(after.map((f) => [f.path, f.sha256]));
  const out: FileChange[] = [];
  for (const [path, sha] of now) {
    const old = was.get(path);
    if (old === undefined) out.push({ path, kind: "added" });
    else if (old !== sha) out.push({ path, kind: "edited" });
  }
  for (const path of was.keys()) if (!now.has(path)) out.push({ path, kind: "deleted" });
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** "Kaiju (Ana's agent)", "Ana", or "a member": who made a revision, for the history list. */
export function authorLabel(author: RevisionAuthor, viewerId: string): string {
  const who = author.userId === viewerId ? "you" : (author.name ?? "a member");
  if (author.kind === "member") return author.userId === viewerId ? "You" : who;
  return author.userId === viewerId ? "Kaiju (your agent)" : `Kaiju (${who}'s agent)`;
}
