"use client";

/**
 * The file editor's shared state hooks (KOBE-463; split out in KOBE-615): a file's draft and
 * review from the session's stores, and one save at a version with its notices. The editor, the
 * proposal review and the notebook all save through `useSave`.
 */
import { useState, useSyncExternalStore } from "react";
import type { ApiError } from "../../lib/api/client";
import type { FilesApi, ProposalRef } from "../../lib/files/api";
import { sha256Hex } from "../../lib/files/editor";
import type { EditDraftStore, FileReviewStore } from "../../lib/files/editor-state";
import { conflictOf, type SaveConflict } from "../../lib/projects/direct-save";
import { describeFileError } from "../../lib/files/format";
import { ErrorNotice } from "../admin/error-notice";
import { BUTTON } from "./text-modes";

export const CONFLICT_NOTICE =
  "This file changed since it was opened here (another save, or the agent), so nothing was saved.";

/** The editor's saved version: the server's, else computed from what was saved. */
async function savedVersion(text: string, sha256: string | undefined): Promise<string> {
  return sha256 ?? sha256Hex(new TextEncoder().encode(text));
}

export function useDraft(drafts: EditDraftStore, path: string) {
  return useSyncExternalStore(
    drafts.subscribe,
    () => drafts.get(path),
    () => undefined,
  );
}

export function useReview(reviews: FileReviewStore, path: string) {
  return useSyncExternalStore(
    reviews.subscribe,
    () => reviews.reviewOf(path),
    () => undefined,
  );
}

export type SaveState =
  | { readonly status: "idle" | "saving" | "saved" }
  /** `conflict`: what a direct save found instead (KOBE-1203), with its own choices. */
  | { readonly status: "conflict"; readonly conflict?: SaveConflict | undefined }
  | { readonly status: "error"; readonly error: ApiError };

/**
 * Whether a refused save may be one of a file that is gone. My files don't say what they found;
 * the save that follows names no version, so it never replaces a file either way.
 */
function isGone(res: Awaited<ReturnType<FilesApi["save"]>>): boolean {
  if (res.ok || res.error.code !== "version_conflict") return false;
  const item = conflictOf(res.error)?.conflicts[0];
  return item === undefined || (item.reason === "deleted" && item.movedTo === undefined);
}

/** One save at a version; reports conflicts and errors, and the new version on success. */
export function useSave(
  api: FilesApi,
  path: string,
  onSaved: (text: string, sha256: string) => void,
) {
  const [state, setState] = useState<SaveState>({ status: "idle" });
  /** `proposal`: the save commits that proposal (KOBE-877: its version names it). */
  const save = async (
    base: string,
    text: string,
    proposal?: ProposalRef,
  ): Promise<"saved" | "conflict" | "error"> => {
    setState({ status: "saving" });
    return settle(text, await api.save(path, base, text, proposal));
  };
  /**
   * The same, and a file that is gone is made again (KOBE-1203); one that was renamed or changed is
   * a conflict as ever, and so is another file of its name.
   */
  const saveAgain = async (base: string, text: string) => {
    setState({ status: "saving" });
    const res = await api.save(path, base, text);
    return settle(text, isGone(res) ? await api.save(path, "", text) : res);
  };
  const settle = async (
    text: string,
    res: Awaited<ReturnType<FilesApi["save"]>>,
  ): Promise<"saved" | "conflict" | "error"> => {
    if (res.ok) {
      onSaved(text, await savedVersion(text, res.data.sha256));
      setState({ status: "saved" });
      return "saved";
    }
    const conflict = res.error.code === "version_conflict";
    setState(
      conflict
        ? { status: "conflict", conflict: conflictOf(res.error) }
        : { status: "error", error: describeFileError(res.error) },
    );
    return conflict ? "conflict" : "error";
  };
  return { state, save, saveAgain, reset: () => setState({ status: "idle" }) };
}

export function SaveNotices({ state, onReload }: { readonly state: SaveState; onReload(): void }) {
  if (state.status === "error") return <ErrorNotice error={state.error} />;
  if (state.status !== "conflict") return null;
  return (
    <div role="alert" className="mb-2 rounded-md border p-2 text-sm">
      <p>{`${CONFLICT_NOTICE} Copy your changes if you need them, then reload the file.`}</p>
      <button type="button" className={`${BUTTON} mt-1`} onClick={onReload}>
        Reload the file
      </button>
    </div>
  );
}
