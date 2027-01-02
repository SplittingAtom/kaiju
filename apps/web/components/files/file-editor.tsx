"use client";

/**
 * A workspace text file in the canvas (KOBE-463, spec docs/specs/file-editor.md):
 * Rendered (today's renderers) and Raw (CodeMirror, loaded lazily) modes. Raw edits are kept as
 * a draft per file (the session's `editDrafts`) until saved; Save sends the version the draft was
 * based on, and a 409 says the file changed meanwhile (nothing is overwritten). Project files,
 * thread uploads and files over the preview cap open read-only with a notice. An agent proposal
 * under review (the session's `fileReviews`) replaces both modes with the inline diff
 * (`proposal-review.tsx`). KOBE-615: the editor fills the canvas and follows its size;
 * one toolbar at the top holds Save, Save As (also for read-only files, into My files) and the
 * Rendered/Raw switch, plus a runnable file's Run and kernel controls (`actions`, `status`); a
 * run's output opens below the code in a split (`output`). KOBE-874 (HI7): an HTML file's
 * Rendered mode is the workspace frame of the saved file (`rendered`); Raw edits it as code.
 */
import { HistoryIcon, SaveIcon, SaveAllIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { OutsideChange } from "./use-outside-change";
import type { ApiError } from "../../lib/api/client";
import type { FilesApi } from "../../lib/files/api";
import { useWorkspaceProjects } from "../projects/workspace-projects";
import { editBlockReason, readOnlyNote } from "../../lib/files/editor";
import type { EditDraftStore, FileReviewStore } from "../../lib/files/editor-state";
import { fileVersion } from "../../lib/files/outside-change";
import type { KernelCompleter } from "../../lib/notebooks/kernel-completer";
import { defaultModeOf, fileName, previewOf } from "../../lib/files/preview";
import { ErrorNotice } from "../admin/error-notice";
import {
  ChangedBadge,
  ChangesStatus,
  CompareView,
  LIVE_OFF_NOTE,
  OutsideChoices,
  readTheirs,
  TAKE_THEIRS_PROMPT,
  UPDATED_NOTE,
} from "./outside-change-notice";
import { afterSaveAs, savedCopyNote, useGoneDraft } from "./gone-draft";
import { useDirectConflict } from "./direct-conflict";
import { useDraft, useReview, useSave, type SaveState } from "./editor-save";
import { viewTool, type ToolbarAction } from "./editor-toolbar";
import { FileToolbar } from "./file-toolbar";
import { useToolbarSlot } from "./toolbar-slot";
import { FOLD, TOOL_SHORTCUTS, type ToolGroup } from "../../lib/files/toolbar";
import { FileHistory } from "./file-history";
import { ProposalReview } from "./proposal-review";
import { SaveAsForm } from "./save-as";
import { SplitPane } from "./split-pane";
import type { SelectedLines } from "./code-editor";
import { BUTTON, EditorFallback, TextModeBody, type TextMode } from "./text-modes";

export { BUTTON, EditorFallback };
export {
  CONFLICT_NOTICE,
  SaveNotices,
  useDraft,
  useReview,
  useSave,
  type SaveState,
} from "./editor-save";

const CHANGED_AGAIN: ApiError = {
  status: 409,
  code: "version_conflict",
  message:
    "The file changed again, so nothing was saved. Compare again, or Keep mine to save over the newest version.",
};
const DISCARD_PROMPT = (name: string) => `Discard your unsaved changes to ${name}?`;

/** Asks before the page unloads while any file has unsaved changes. */
export function useUnsavedGuard(drafts: EditDraftStore): void {
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!drafts.hasAny()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [drafts]);
}

/**
 * Whether the file's tab may close: no unsaved draft, or the member agreed to drop it. `path` is
 * the draft's key (a memory note's is its tab id, KOBE-1055, so `name` names it then).
 */
export function confirmDiscard(
  drafts: EditDraftStore,
  path: string,
  name: string = fileName(path),
): boolean {
  if (drafts.get(path) === undefined) return true;
  if (!window.confirm(DISCARD_PROMPT(name))) return false;
  drafts.clear(path);
  return true;
}

/** A run's output under the code (KOBE-615): the split shows while `node` is given. */
export interface EditorOutput {
  readonly label: string;
  readonly node: ReactNode;
  /** In the pane's header instead of its label (the run pane's tabs, KOBE-804). */
  readonly header?: ReactNode;
  onClose(): void;
}

/**
 * What a runnable file's controls get from the editor (KOBE-805): save before running, and the
 * lines selected in Raw for Run selection.
 */
export interface EditorRunContext {
  /** Saves unsaved changes (if any); true once the saved file holds what is on screen. */
  saveFirst(): Promise<boolean>;
  /** The selected lines in Raw; null without a selection or in Rendered. */
  readonly selection: SelectedLines | null;
  /** Unsaved changes on screen. */
  readonly dirty: boolean;
}

/** Save As's toolbar action (KOBE-615): folds into More after History (KOBE-970, TB-6). */
export const saveAsAction = (onSelect: () => void): ToolbarAction => ({
  id: "save-as",
  label: "Save As",
  icon: SaveAllIcon,
  fold: FOLD.saveAs,
  onSelect,
});

/** History (KOBE-877, HI6): the file's versions; folds into More before Save As. */
export const historyAction = (open: boolean, onSelect: () => void): ToolbarAction => ({
  id: "history",
  // A fixed name; open shows as pressed (KOBE-970 review).
  label: "History",
  icon: HistoryIcon,
  fold: FOLD.history,
  pressed: open,
  onSelect,
});

/**
 * Save's toolbar action: enabled while there is something to save, with the unsaved dot then
 * (TB-1); never folds.
 */
export function saveAction(
  state: SaveState,
  canSave: boolean,
  onSelect: () => void,
): ToolbarAction {
  const saving = state.status === "saving";
  return {
    id: "save",
    label: "Save",
    text: saving ? "Saving…" : "Save",
    icon: SaveIcon,
    shortcut: TOOL_SHORTCUTS.save,
    dot: canSave,
    busy: saving,
    disabled: !canSave || saving,
    reason: saving ? undefined : "Nothing to save: no unsaved changes.",
    onSelect,
  };
}

export interface FileEditorProps {
  readonly path: string;
  /** The file as read. */
  readonly text: string;
  /** The version read; undefined when the read was cut (then it cannot be saved whole). */
  readonly sha256: string | undefined;
  readonly truncated: boolean;
  readonly api: FilesApi;
  readonly drafts: EditDraftStore;
  readonly reviews: FileReviewStore;
  /** A save went through: the tab shows `text` at version `sha256`. */
  onSaved(text: string, sha256: string): void;
  /** Read the file again (after a conflict). */
  onReload(): void;
  /** The file changed outside this tab (KOBE-491): read in, or waiting behind a draft. */
  readonly outside?: OutsideChange | null | undefined;
  /** Keep mine on the banner (or a save over the agent's version): stop showing it. */
  onOutsideDismiss?(): void;
  /** The badge's Reload (KOBE-496): read someone else's change in. */
  onOutsideReload?(): void;
  /** Past the change stream's path limit: this tab gets no live changes (KOBE-496). */
  readonly liveOff?: boolean | undefined;
  /** The file left the member's files and `text` is what they had not saved (KOBE-1203). */
  readonly gone?: boolean | undefined;
  /** Save As saved a copy: open that path in this tab (KOBE-615). */
  readonly onOpenPath?: ((path: string) => void) | undefined;
  /** The member opened this file: Raw may take the cursor when it opens (KOBE-802). */
  readonly takeFocus?: boolean | undefined;
  /**
   * More toolbar actions after Save and Save As (a `.py` file's Run and kernel controls); a
   * function gets the run context (KOBE-805).
   */
  readonly actions?:
    readonly ToolbarAction[] | ((ctx: EditorRunContext) => readonly ToolbarAction[]) | undefined;
  /** Shift+Enter / Mod+Enter in Raw (KOBE-805): run the selection, or all of the file. */
  readonly onRunKey?: ((ctx: EditorRunContext, scope: "all" | "selection") => void) | undefined;
  /** Go to this line in Raw each time `seq` changes (an error's line, KOBE-804). */
  readonly reveal?: { readonly line: number; readonly seq: number } | undefined;
  /** At the toolbar's end (the kernel's state). */
  readonly status?: ReactNode;
  /** Under the toolbar (the kernel's notices). */
  readonly notices?: ReactNode;
  /** A run's output: the editor splits, code on top. */
  readonly output?: EditorOutput | null | undefined;
  /** A `.py` file's kernel completion in Raw (KOBE-808). */
  readonly kernelCompletion?: KernelCompleter | undefined;
  /**
   * Rendered mode shows this instead of the text's renderer: an HTML file's locked-down frame of
   * the saved file (KOBE-874, HI7).
   */
  readonly rendered?: ReactNode;
  /** The active team, for a proposal review's version frames (KOBE-874). */
  readonly teamId?: string | undefined;
  /** History's link to a committed proposal's conversation (KOBE-877). */
  readonly onOpenThread?: ((threadId: string) => void) | undefined;
}

/**
 * History open or not (KOBE-877): the toolbar's History toggles it, and the file's ⋯ menu asks for
 * it through the drafts store (also before this editor mounted).
 */
function useHistoryOpen(drafts: EditDraftStore, path: string) {
  const [open, setOpen] = useState(false);
  const asked = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.historyAsked(path),
    () => 0,
  );
  useEffect(() => {
    if (asked > 0 && drafts.takeHistoryRequest(path)) setOpen(true);
  }, [asked, drafts, path]);
  return [open, setOpen] as const;
}

export function FileEditor(props: FileEditorProps) {
  const { path, text, sha256, truncated, drafts, reviews } = props;
  const draft = useDraft(drafts, path);
  const review = useReview(reviews, path);
  const [mode, setMode] = useState<TextMode>(() =>
    draft === undefined ? (drafts.chosenModes.get(path) ?? defaultModeOf(path)) : "raw",
  );
  // The cursor goes into the editor only when the file opened in Raw by itself (KOBE-802).
  const [openedRaw] = useState(props.takeFocus === true && mode === "raw");
  const [savingAs, setSavingAs] = useState(false);
  const [selection, setSelection] = useState<SelectedLines | null>(null);
  // Going to a line shows the code in Raw.
  const revealSeq = props.reveal?.seq;
  useEffect(() => {
    if (revealSeq !== undefined) setMode("raw");
  }, [revealSeq]);
  const [savedAs, setSavedAs] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useHistoryOpen(drafts, path);
  const slot = useToolbarSlot();
  const { state, save, saveAgain, reset } = useSave(props.api, path, (saved, version) => {
    // Keystrokes typed while the save was in flight stay unsaved, now based on the new version.
    const latest = drafts.get(path);
    if (latest === undefined || latest.text === saved) drafts.clear(path);
    else drafts.set(path, { text: latest.text, baseSha256: version });
    props.onSaved(saved, version);
  });
  const projects = useWorkspaceProjects() ?? undefined;
  const blocked =
    editBlockReason(path, truncated, projects) ??
    (sha256 === undefined ? "This file's version is unknown, so it opens read-only." : undefined);
  const current = draft?.text ?? text;
  const base = draft?.baseSha256 ?? sha256;
  const name = fileName(path);
  const edit = (next: string) => {
    if (base === undefined) return;
    if (next === text && base === sha256) drafts.clear(path);
    else drafts.set(path, { text: next, baseSha256: base });
    if (state.status === "saved") reset();
  };
  const isDirect = props.api.direct?.targetOf(path) !== undefined;
  const refused = useDirectConflict({
    api: props.api,
    path,
    text: current,
    base,
    drafts,
    state,
    saver: { save, reset },
    onDraft: edit,
    onShow: props.onSaved,
    onSettled: props.onOutsideDismiss,
    onOpenPath: props.onOpenPath,
  });
  /** The file is gone and this is unsaved text: Save makes it again (KOBE-1205). */
  const gone = props.gone === true && draft !== undefined;
  const write = gone ? saveAgain : save;
  const goneNotice = useGoneDraft({
    api: props.api,
    path,
    gone: gone && refused === null,
    text: current,
    base,
    drafts,
    saver: { state, saveAgain },
    writable: blocked === undefined,
    projects: projects?.writable,
    onOpenPath: props.onOpenPath,
  });
  const outside = useOutsideChoices(props, draft, state, { save, reset });

  if (review !== undefined) {
    return (
      <ProposalReview
        key={review.toolCallId}
        {...props}
        review={review}
        dirty={draft !== undefined}
      />
    );
  }
  const savedCopy = async (to: string, saved: string, version: string | undefined) => {
    setSavingAs(false);
    setSavedAs(
      await afterSaveAs({
        api: props.api,
        drafts,
        path,
        to,
        text: saved,
        sha256: version,
        onOpenPath: props.onOpenPath,
        gone,
      }),
    );
  };
  const canSave = blocked === undefined && draft !== undefined && base !== undefined;
  const saveNow = () => {
    if (canSave && state.status !== "saving") void write(base, current);
  };
  const runContext: EditorRunContext = {
    saveFirst: async () => {
      if (draft === undefined) return true;
      // Never a second save of the same version while one is in flight (review M1).
      if (!canSave || state.status === "saving") return false;
      return (await write(base, current)) === "saved";
    },
    selection: mode === "raw" ? selection : null,
    dirty: draft !== undefined,
  };
  const extra = typeof props.actions === "function" ? props.actions(runContext) : props.actions;
  const onRunKey = props.onRunKey;
  const groups: ToolGroup[] = [
    {
      id: "file",
      label: "File",
      tools: [
        ...(blocked === undefined ? [saveAction(state, canSave, saveNow)] : []),
        saveAsAction(() => setSavingAs(true)),
        // Only files the member may write keep versions (their own files and checkouts); where
        // they save directly, the project's History does (KOBE-1203).
        ...(blocked === undefined && !isDirect
          ? [historyAction(historyOpen, () => setHistoryOpen((o) => !o))]
          : []),
      ],
    },
    {
      id: "view",
      label: "View",
      tools: [
        viewTool(mode, (next) => {
          drafts.chosenModes.set(path, next);
          setMode(next);
        }),
      ],
    },
    { id: "run", label: "Run", tools: extra ?? [] },
    // The rendered HTML preview's tools while it is on screen (TB-3).
    ...slot.groups,
  ];
  const updated =
    props.outside?.kind === "updated" && props.outside.sha256 === sha256 && draft === undefined;
  const body =
    historyOpen && blocked === undefined && !isDirect ? (
      <FileHistory
        path={path}
        api={props.api}
        teamId={props.teamId}
        sha256={sha256}
        dirty={draft !== undefined}
        onRestored={(restored, version) => props.onSaved(restored, version)}
        onClose={() => setHistoryOpen(false)}
        onOpenThread={props.onOpenThread}
      />
    ) : refused?.compare != null ? (
      refused.compare
    ) : outside.comparing && draft !== undefined && refused === null ? (
      <CompareView
        read={() => readTheirs(props.api, path)}
        whose={isDirect ? "the current version" : undefined}
        path={path}
        name={name}
        draft={current}
        onDraft={edit}
        onTheirs={outside.setTheirs}
      />
    ) : (
      <div
        data-kaiju-editor-body={mode}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto"
      >
        {mode === "rendered" && props.rendered !== undefined ? (
          <>
            {draft !== undefined && (
              <p role="note" className="text-muted-foreground mb-1 text-xs">
                Rendered shows the saved file; save to see your changes here.
              </p>
            )}
            <slot.Provider>{props.rendered}</slot.Provider>
          </>
        ) : (
          <TextModeBody
            mode={mode}
            text={current}
            preview={previewOf(path)}
            label={`Edit ${name}`}
            readOnly={blocked !== undefined}
            autoFocus={openedRaw}
            onChange={edit}
            kernel={props.kernelCompletion}
            keys={{
              // Mod+S never opens the browser's Save page in the editor (KOBE-805).
              onSave: saveNow,
              onSelectionLines: setSelection,
              ...(onRunKey ? { onRun: (scope) => onRunKey(runContext, scope) } : {}),
              ...(props.reveal ? { reveal: props.reveal } : {}),
            }}
          />
        )}
      </div>
    );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2" data-kaiju-file-editor={path}>
      <FileToolbar label={`${name} view`} groups={groups} status={props.status} />
      {savingAs && (
        <SaveAsForm
          api={props.api}
          path={path}
          text={current}
          truncated={truncated}
          checkedOut={projects?.writable}
          onSaved={(to, saved, version) => void savedCopy(to, saved, version)}
          onCancel={() => setSavingAs(false)}
        />
      )}
      <ChangesStatus>
        {props.outside?.kind === "remote" && draft === undefined && (
          <ChangedBadge
            by={props.outside.by}
            name={name}
            onReload={() => (props.onOutsideReload ?? props.onReload)()}
          />
        )}
      </ChangesStatus>
      {props.liveOff === true && (
        <p role="note" className="text-muted-foreground text-xs">
          {LIVE_OFF_NOTE}
        </p>
      )}
      <p role="status" className="text-muted-foreground text-xs empty:hidden">
        {draft !== undefined
          ? `${savedAs === null ? "" : `${savedCopyNote(savedAs)} `}Unsaved changes.`
          : state.status === "saved"
            ? "Saved."
            : savedAs !== null
              ? savedCopyNote(savedAs)
              : updated
                ? UPDATED_NOTE
                : ""}
      </p>
      {blocked !== undefined && (
        <p role="note" className="text-muted-foreground text-xs">
          {readOnlyNote(blocked, draft !== undefined)}
        </p>
      )}
      {state.status === "error" && <ErrorNotice error={state.error} />}
      {refused?.notice}
      {goneNotice}
      {outside.mode !== null && refused === null && goneNotice === null && (
        <OutsideChoices
          direct={isDirect}
          mode={outside.mode}
          by={props.outside?.kind === "changed" ? props.outside.by : undefined}
          busy={state.status === "saving"}
          comparing={outside.comparing}
          onCompare={outside.toggleCompare}
          onKeepMine={() => void outside.keepMine(current)}
          onTakeTheirs={outside.takeTheirs}
        />
      )}
      {outside.error && <ErrorNotice error={outside.error} />}
      {props.notices}
      {props.output !== undefined ? (
        // A runnable file always renders the split, so opening its output keeps the editor (and
        // its cursor and undo history) in place.
        <SplitPane
          top={body}
          bottom={props.output?.node ?? null}
          bottomLabel={props.output?.label ?? ""}
          header={props.output?.header}
          onClose={props.output?.onClose ?? (() => {})}
        />
      ) : (
        body
      )}
    </div>
  );
}

/**
 * The banner and conflict choices (KOBE-491). The agent's version is named once: by Compare's
 * read, by the change that raised the banner, or by a version read when a save was refused; Keep
 * mine saves over exactly that version, so a newer change is refused again, never overwritten.
 */
function useOutsideChoices(
  props: FileEditorProps,
  draft: { readonly text: string } | undefined,
  state: SaveState,
  saver: Pick<ReturnType<typeof useSave>, "save" | "reset">,
) {
  const { api, path, drafts, outside } = props;
  const [comparing, setComparing] = useState(false);
  const [theirs, setTheirs] = useState<{ readonly sha256: string } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const conflict = state.status === "conflict";
  // While a save runs, the change heard may be that save itself: its answer says (KOBE-1203).
  const banner = outside?.kind === "changed" && draft !== undefined && state.status !== "saving";
  // A refused save: name the version that is there now.
  useEffect(() => {
    if (!conflict) return;
    let current = true;
    void fileVersion(api, path).then((v) => {
      if (current && v.kind === "version") setTheirs((t) => t ?? { sha256: v.sha256 });
    });
    return () => {
      current = false;
    };
  }, [conflict, api, path]);
  const done = () => {
    setComparing(false);
    setTheirs(null);
    setError(null);
  };
  const keepMine = async (text: string) => {
    setError(null);
    if (!conflict) {
      // The banner's Keep mine: nothing is saved yet; Save asks again.
      setComparing(false);
      props.onOutsideDismiss?.();
      return;
    }
    const base = theirs?.sha256 ?? (outside?.kind === "changed" ? outside.sha256 : undefined);
    if (base === undefined) return;
    const result = await saver.save(base, text);
    if (result === "saved") {
      done();
      props.onOutsideDismiss?.();
      return;
    }
    if (result !== "conflict") return;
    // It changed again since that version: say so, and name the newest for the next Keep mine.
    setError(CHANGED_AGAIN);
    const latest = await fileVersion(api, path);
    setTheirs(latest.kind === "version" ? { sha256: latest.sha256 } : null);
  };
  const takeTheirs = () => {
    if (!window.confirm(TAKE_THEIRS_PROMPT(fileName(path)))) return;
    drafts.clear(path);
    done();
    saver.reset();
    props.onReload();
  };
  return {
    mode: conflict ? ("conflict" as const) : banner ? ("banner" as const) : null,
    comparing: comparing && (conflict || banner),
    toggleCompare: () => setComparing((c) => !c),
    setTheirs,
    keepMine,
    takeTheirs,
    error,
  };
}
