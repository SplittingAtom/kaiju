"use client";

/**
 * A save refused because the file moved on, where changes are saved directly (KOBE-1203, SV2): the
 * member compares, saves their text as a copy, or replaces the version they were told of (it stays
 * in History). Their text stays a draft until one of these went through, so no answer loses it. For
 * the file editor and the notebook, in a project and in a shared folder.
 */
import { useEffect, useState, type ReactNode } from "react";
import type { ApiError, ApiResult } from "../../lib/api/client";
import type { FilesApi } from "../../lib/files/api";
import type { EditDraftStore } from "../../lib/files/editor-state";
import { describeFileError } from "../../lib/files/format";
import { openCopy } from "../../lib/files/open-copy";
import { decodePreviewText, fileName, TEXT_PREVIEW_MAX_BYTES } from "../../lib/files/preview";
import { directPath } from "../../lib/projects/direct-files-api";
import type { SeenFile } from "../../lib/projects/direct-files";
import { conflictOf, type SaveConflictItem } from "../../lib/projects/direct-save";
import { ErrorNotice } from "../admin/error-notice";
import type { useSave, SaveState } from "./editor-save";
import { savedCopyNote } from "./gone-draft";
import { CompareView, type Theirs } from "./outside-change-notice";
import { BUTTON } from "./text-modes";

const AGAIN = "It changed once more while you decided, so nothing was saved. ";

const TOO_LARGE: ApiError = {
  status: 413,
  code: "too_large",
  message: "This file can't be compared here: it is too large, or not text any more.",
};

/** What happened to the file, for the member whose save was refused. */
function whatHappened(name: string, item: SaveConflictItem): string {
  switch (item.reason) {
    case "changed":
    case "name_taken":
      return `Someone else changed ${name} since you opened it. Your changes are not saved yet.`;
    case "deleted":
      return item.movedTo === undefined
        ? `Someone deleted ${name} since you opened it. Your changes are not saved yet.`
        : `Someone renamed ${name} to ${item.movedTo}. Your changes are not saved yet.`;
    case "path_clash":
      return `A folder is now where ${name} was. Your changes are not saved yet.`;
  }
}

export interface DirectConflictOptions {
  readonly api: FilesApi;
  readonly path: string;
  /** The member's text as shown, and the version it is based on. */
  readonly text: string;
  readonly base: string | undefined;
  readonly drafts: EditDraftStore;
  readonly state: SaveState;
  readonly saver: Pick<ReturnType<typeof useSave>, "save" | "reset">;
  /** The comparison's edits become the draft. */
  onDraft(text: string): void;
  /** The tab shows this text at this version (Take theirs). */
  onShow(text: string, sha256: string): void;
  /** The member answered: an older notice about the same change goes too. */
  readonly onSettled?: (() => void) | undefined;
  /** The text was saved at another path: this tab opens it. */
  readonly onOpenPath?: ((path: string) => void) | undefined;
}

/** The notice and, while comparing, the comparison; null unless a direct save was refused. */
export function useDirectConflict(options: DirectConflictOptions): {
  readonly notice: ReactNode;
  readonly compare: ReactNode;
} | null {
  const { api, path, text, base, drafts, state, saver, onOpenPath } = options;
  const [comparing, setComparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [savedAs, setSavedAs] = useState<string | null>(null);
  // A save that went through settles it, whatever button it came from: the next refusal is a new
  // question.
  useEffect(() => {
    if (state.status !== "saved") return;
    setComparing(false);
    setAgain(false);
    setError(null);
    setSavedAs(null);
  }, [state.status]);
  const { direct } = api;
  const conflict = state.status === "conflict" ? state.conflict : undefined;
  const item = conflict?.conflicts[0];
  const target = direct?.targetOf(path);
  if (!direct || !conflict || !item || !target) return null;
  const name = fileName(path);
  const { current } = item;

  const finish = () => {
    setComparing(false);
    setAgain(false);
    setError(null);
    setSavedAs(null);
    options.onSettled?.();
  };
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setSavedAs(null);
    await work();
    setBusy(false);
  };
  const replace = (over: string) =>
    act(async () => {
      const done = await saver.save(over, text);
      if (done === "conflict") setAgain(true);
      else finish();
    });
  /** The text went to another path of the project: this tab, and what was typed since, follow. */
  const savedAt = async (res: ApiResult<SeenFile>) => {
    if (!res.ok) return setError(describeFileError(res.error));
    const to = directPath(target, res.data.path);
    const { sha256 } = res.data;
    if (!(await openCopy({ api, drafts, path, to, text, sha256, onOpenPath }))) {
      return setSavedAs(to);
    }
    finish();
    saver.reset();
  };
  const saveCopy = () =>
    act(async () => {
      const free = await direct.files.copyPath(target.id, target.path);
      if (!free.ok) return setError(free.error);
      await savedAt(await direct.files.saveText(target.id, free.data, null, text));
    });
  const saveRenamed = (to: string) =>
    act(async () => {
      const res = await direct.files.saveText(target.id, to, base ?? null, text);
      if (!res.ok && conflictOf(res.error) !== undefined) {
        return setError({
          ...res.error,
          message: `${to} was changed too. Save as a copy, then compare the two files.`,
        });
      }
      await savedAt(res);
    });
  const readCurrent = async (): Promise<Theirs | ApiError> => {
    const res = await direct.commits.downloadAt(target.id, conflict.headSeq, item.path);
    if (!res.ok) return describeFileError(res.error);
    const read =
      res.data.length > TEXT_PREVIEW_MAX_BYTES ? null : decodePreviewText(res.data, false);
    return read === null || current === undefined
      ? TOO_LARGE
      : { text: read, sha256: current.sha256 };
  };
  const takeTheirs = () => {
    if (!window.confirm(`Discard your unsaved changes to ${name} and show the current version?`)) {
      return;
    }
    void act(async () => {
      const theirs = await readCurrent();
      if (!("sha256" in theirs)) return setError(theirs);
      drafts.clear(path);
      finish();
      saver.reset();
      options.onShow(theirs.text, theirs.sha256);
    });
  };

  const button = (label: string, onClick: () => void, pressed?: boolean) => (
    <button
      type="button"
      className={BUTTON}
      disabled={busy}
      onClick={onClick}
      {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
    >
      {label}
    </button>
  );
  const { movedTo } = item;
  return {
    notice: (
      <div role="alert" data-kaiju-save-conflict="" className="rounded-md border p-2 text-sm">
        <p>
          {again ? AGAIN : ""}
          {whatHappened(name, item)}
          {current !== undefined && " Replace keeps their version in History."}
        </p>
        <div className="mt-1 flex flex-wrap gap-1">
          {current !== undefined && button("Compare", () => setComparing((c) => !c), comparing)}
          {button("Save as a copy", () => void saveCopy())}
          {current !== undefined && button("Replace", () => void replace(current.sha256))}
          {item.reason === "deleted" &&
            (movedTo === undefined
              ? button("Save it again", () => void replace(""))
              : button(`Save to ${fileName(movedTo)}`, () => void saveRenamed(movedTo)))}
          {current !== undefined && button("Take theirs", takeTheirs)}
        </div>
        {savedAs !== null && <p role="status">{savedCopyNote(savedAs)}</p>}
        {error && <ErrorNotice error={error} />}
      </div>
    ),
    compare:
      comparing && current !== undefined ? (
        <CompareView
          key={`${conflict.headSeq}:${current.sha256}`}
          read={readCurrent}
          whose="the current version"
          path={path}
          name={name}
          draft={text}
          onDraft={options.onDraft}
        />
      ) : null,
  };
}
