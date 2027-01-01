"use client";

/**
 * The canvas (KOBE-130, D-6/D-7 of docs/ledger/KOBE-55.md; tabs KOBE-200, CE6),
 * assistant-ui's with-artifacts pattern: a tab per artifact opened in the thread, opened from the
 * run notice, the tool card or the thread's artifact list, or by the agent creating one. The
 * column is a labelled region; Escape closes the active tab, and with no tabs it is gone. Artifacts
 * are view-only: text kinds open read-only in the file editor's UI, and the thread's owner can Edit
 * as file (KOBE-485), which copies a version into their workspace and opens that file. What it shows comes from `/v1/artifacts` (team in
 * `X-Kaiju-Team`); HTML and SVG are shown in a sandboxed frame loaded from the server's frame route
 * (`artifact-views.tsx`). Workspace files open here as tabs too (KOBE-268, `files/file-tab.tsx`).
 * State: `canvas-state.tsx`.
 */
import { useAui, useAuiState } from "@assistant-ui/react";
import {
  AppWindowIcon,
  BotIcon,
  FileIcon,
  FileTextIcon,
  SparklesIcon,
  WandSparklesIcon,
} from "lucide-react";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { artifactContentUrl, type ArtifactDetailView } from "../../lib/chat/artifacts";
import type { ApiError } from "../../lib/api/client";
import { canvasAsSheet } from "../../lib/shell/layout";
import { cn } from "../../lib/utils";
import { useDirectFilesApi } from "../projects/use-direct-files";
import type { FilesApi } from "../../lib/files/api";
import { fileName, filePathOfTab, tabDomId } from "../../lib/files/preview";
import { confirmDiscard, useUnsavedGuard } from "../files/file-editor";
import { FileTabContent } from "../files/file-tab";
import { useProjectHeads } from "../files/project-heads";
import { useFileChangeHint } from "./use-file-change-hint";
import type { TextMode } from "../files/text-modes";
import { AppFrame } from "../apps/app-frame";
import { useAppComposer } from "../apps/use-app-composer";
import { isAppTab, type AppTabSpec } from "../../lib/apps/app-tabs";
import { draftIdOfTab } from "../../lib/skills/skill-tabs";
import { SkillBuilderTab } from "../skills/builder/skill-builder-tab";
import { agentIdOfTab } from "../../lib/agents/agent-tabs";
import { AgentBuilderTab } from "../agents/builder/agent-builder-tab";
import { noteIdOfTab } from "../../lib/memory/note-tabs";
import { NoteTabContent } from "../memory/note-tab";
import { ErrorNotice } from "../admin/error-notice";
import { CanvasResizeHandle } from "../shell/canvas-resize";
import { useColumns } from "../shell/column-state";
import { command } from "../../lib/shell/commands";
import shellStyles from "../shell/shell.module.css";
import { IconAction } from "../shell/icon-action";
import { useShellBand } from "../shell/shell-band";
import { useModalLayer } from "../shell/use-modal-layer";
import { CanvasTabStrip, artifactTabId, artifactTabpanelId } from "./canvas-tab-strip";
import stripStyles from "./canvas-tab-strip.module.css";
import { useCanvasTabViews } from "./canvas-tab-views";
import { CanvasRequest, useCanvas } from "./canvas-state";
import { ArtifactBody } from "./artifact-views";
import { ArtifactCompare } from "./artifact-compare";
import { TOOL_BUTTON } from "../files/editor-toolbar";
import { AddToProject } from "../projects/add-to-project";
import { artifactProjectFileName } from "../../lib/projects/add-to-project";
import { useThreadReadOnly } from "./use-thread-read-only";
import { kaijuExtrasOf, useChatSession, useKaijuExtras } from "./kaiju-runtime";

interface Detail {
  readonly artifact: ArtifactDetailView | null;
  /** The last load failed: fatal without an artifact, a small notice with one. */
  readonly error: ApiError | null;
}

function useArtifactDetail(id: string): Detail {
  const session = useChatSession();
  // Events of every pane's live run (KOBE-947 review): the second pane's agent may update it.
  const events = useCanvas()?.artifactEvents(id) ?? 0;
  const [state, setState] = useState<Detail>({ artifact: null, error: null });
  useEffect(() => {
    let current = true;
    void session.api.getArtifact(id).then((res) => {
      if (!current) return;
      // A failed refresh keeps the last good artifact on screen.
      setState((prev) =>
        res.ok
          ? { artifact: res.data, error: null }
          : { artifact: prev.artifact, error: res.error },
      );
    });
    return () => {
      current = false;
    };
  }, [session, id, events]);
  return state;
}

function VersionNav({
  versions,
  current,
  onChange,
  onCompare,
}: {
  readonly versions: readonly number[];
  readonly current: number;
  readonly onChange: (version: number) => void;
  /** KOBE-878 (HI9): compare the shown version with another one. */
  readonly onCompare: (other: number) => void;
}) {
  const index = versions.indexOf(current);
  const prev = versions[index - 1];
  const next = versions[index + 1];
  const others = versions.filter((v) => v !== current);
  return (
    <div role="group" aria-label="Versions" className="flex items-center gap-1 text-xs">
      <IconAction
        command="artifact-previous"
        disabled={prev === undefined}
        onClick={() => prev !== undefined && onChange(prev)}
      />
      <span aria-live="polite">{`Version ${current} of ${versions.at(-1) ?? current}`}</span>
      <IconAction
        command="artifact-next"
        disabled={next === undefined}
        onClick={() => next !== undefined && onChange(next)}
      />
      {others.length > 0 && (
        <>
          <button
            type="button"
            className={TOOL_BUTTON}
            disabled={prev === undefined}
            title={prev === undefined ? "This is the first version." : undefined}
            onClick={() => prev !== undefined && onCompare(prev)}
          >
            Compare with previous
          </button>
          <select
            aria-label="Compare with version"
            className="bg-background rounded-md border px-1 py-0.5 text-xs"
            value=""
            onChange={(e) => {
              const v = Number(e.target.value);
              if (others.includes(v)) onCompare(v);
            }}
          >
            <option value="">Compare with…</option>
            {others.map((v) => (
              <option key={v} value={v}>{`Version ${v}`}</option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}

export const artifactTitleId = (id: string) => `kaiju-artifact-title-${tabDomId(id)}`;

/**
 * One tab's artifact. Every open tab stays mounted (hidden while inactive), so a tab keeps the
 * version the member chose and its loaded content; `initialVersion` applies when the tab opens.
 */
function PanelContent({
  id,
  initialVersion,
  onTitle,
}: {
  readonly id: string;
  readonly initialVersion: number | undefined;
  readonly onTitle: (id: string, title: string) => void;
}) {
  const session = useChatSession();
  const detail = useArtifactDetail(id);
  const [pinned, setPinned] = useState<number | null>(initialVersion ?? null);
  const [mode, setMode] = useState<TextMode>("rendered");
  const [comparing, setComparing] = useState<number | null>(null);
  const readOnly = useThreadReadOnly();
  const artifact = detail.artifact;
  const title = artifact?.title;
  useEffect(() => {
    if (title !== undefined) onTitle(id, title);
  }, [id, title, onTitle]);
  const versions = artifact?.versions.map((v) => v.version) ?? [];
  const latest = artifact?.currentVersion ?? 1;
  const version = pinned !== null && versions.includes(pinned) ? pinned : latest;

  return (
    <>
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <h2 id={artifactTitleId(id)} className="min-w-0 flex-1 truncate text-sm font-medium">
          {artifact?.title ?? "Artifact"}
        </h2>
        {artifact && (
          <>
            <VersionNav
              versions={versions}
              current={version}
              onChange={(v) => {
                setComparing(null);
                setPinned(v === latest ? null : v);
              }}
              onCompare={setComparing}
            />
            <IconAction
              command="artifact-download"
              href={artifactContentUrl(artifact.id, version, session.teamId)}
              download
              label={`Download version ${version}`}
            />
            {!readOnly && (
              <AddToProject
                source={{ kind: "artifact", artifactId: artifact.id, version }}
                defaultName={artifactProjectFileName(
                  artifact.title,
                  artifact.kind,
                  artifact.language,
                )}
              />
            )}
          </>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {!artifact && !detail.error && <p role="status">Loading the artifact…</p>}
        {detail.error && !artifact && <ErrorNotice error={detail.error} />}
        {detail.error && artifact && (
          <p role="alert" className="text-destructive mb-2 text-xs">
            Could not refresh this artifact; showing the last version loaded.
          </p>
        )}
        {artifact && comparing !== null && versions.includes(comparing) && (
          <ArtifactCompare
            key={`${artifact.id}:${version}:${comparing}`}
            artifact={artifact}
            versions={[version, comparing]}
            onClose={() => setComparing(null)}
          />
        )}
        {artifact && (comparing === null || !versions.includes(comparing)) && (
          <ArtifactBody
            key={`${artifact.id}:${version}`}
            artifact={artifact}
            version={version}
            mode={mode}
            onMode={setMode}
            canEdit={!readOnly}
          />
        )}
      </div>
    </>
  );
}

/** Tab titles: the thread's list, else the run's announcement, else the loaded artifact. */
function useTabTitles(open: readonly string[]) {
  const panel = useCanvas();
  const [loaded, setLoaded] = useState<Readonly<Record<string, string>>>({});
  const onTitle = useCallback(
    (id: string, title: string) =>
      setLoaded((prev) => (prev[id] === title ? prev : { ...prev, [id]: title })),
    [],
  );
  const listed = new Map(panel?.artifacts?.map((a) => [a.id, a.title]));
  const tabs = open.map((id, index) => {
    const path = filePathOfTab(id);
    const title = path === null ? panel?.appTabs.get(id)?.app.title : fileName(path);
    // A skill builder (KOBE-963) is named by its draft once loaded.
    if (draftIdOfTab(id) !== null) return { id, title: loaded[id] ?? "Skill draft" };
    // An agent builder (KOBE-1035) likewise, by its agent's name.
    if (agentIdOfTab(id) !== null) return { id, title: loaded[id] ?? "Agent draft" };
    // A memory note (KOBE-1053) by its file name once read.
    if (noteIdOfTab(id) !== null) return { id, title: loaded[id] ?? "Note" };
    return {
      id,
      title:
        title ??
        listed.get(id) ??
        panel?.createdTitles[id] ??
        loaded[id] ??
        `Artifact ${index + 1}`,
    };
  });
  return { tabs, onTitle };
}

/**
 * Under 820 px the column is a sheet (CE7, CE8, KOBE-201): over the conversation from 768 px, full
 * screen and modal below it. Back (or Escape) hides it and focus returns to what opened it.
 */
function useSheetLayer(ref: RefObject<HTMLElement | null>) {
  const panel = useCanvas();
  const band = useShellBand();
  const sheet = canvasAsSheet(band);
  const hide = useCallback(() => panel?.hideSheet(), [panel]);
  useModalLayer(ref, panel?.sheetOpen === true, hide, {
    modal: band === "single",
    escape: false, // the panel's own Escape (below) goes back
  });
  return { sheet, modal: band === "single" };
}

/**
 * A workspace file's tab (KOBE-268). Its file is read once the tab is first shown, not while it
 * waits hidden behind others, and again each time the member opens it again (`openSeq`: the
 * open request's seq while it names this tab), which shows new content or drops a gone file.
 */
function FileTab({
  path,
  id,
  shown,
  onScreen,
  openSeq,
  filesApi,
}: {
  readonly path: string;
  readonly id: string;
  readonly shown: boolean;
  /** Active and visible (not hidden, not a closed sheet): the file the member is viewing. */
  readonly onScreen: boolean;
  readonly openSeq: number | null;
  readonly filesApi: FilesApi;
}) {
  // A shared folder's file opens from the folder itself when it is not in the sandbox (KOBE-1204).
  const api = useProjectHeads(filesApi);
  const panel = useCanvas();
  const dropFile = panel?.dropFile; // stable: the file is not read again
  const moveFiles = panel?.moveFiles;
  const session = useChatSession();
  // The composer's Viewing chip and the message's `viewing` (KOBE-463, FE7), for the panes'
  // threads that hold the tab only (KOBE-947).
  const viewers = panel?.viewersOf(id).join("\n");
  useEffect(() => {
    if (!onScreen) return;
    session.viewing.show(path, viewers === undefined ? undefined : viewers.split("\n"));
    return () => session.viewing.hide(path);
  }, [onScreen, path, session, viewers]);
  const [seen, setSeen] = useState(shown);
  if (shown && !seen) setSeen(true);
  const [reload, setReload] = useState({ seq: openSeq, count: 0 });
  if (openSeq !== null && openSeq !== reload.seq)
    setReload({ seq: openSeq, count: reload.count + 1 });
  // A read finding the old path of a move the stream named is the move, not a deletion
  // (KOBE-516): the tab follows it (or already did); anything else closes it with the notice.
  const changes = session.fileChanges;
  const onGone = useCallback(
    (gone: string) => {
      const to = changes.movedTo(gone);
      if (to !== undefined) moveFiles?.(gone, to);
      else dropFile?.(gone);
    },
    [changes, dropFile, moveFiles],
  );
  // The kernel of the conversation on screen (KOBE-465): notebooks and `.py` files run there.
  const threadId = useAuiState((s) => kaijuExtrasOf(s)?.state.threadId ?? null);
  const readOnly = useThreadReadOnly();
  const changeHint = useFileChangeHint(path, threadId);
  // History's link to a committed proposal's conversation (KOBE-877).
  const aui = useAui();
  const openThread = useCallback((id: string) => aui.threads.switchToThread(id), [aui]);
  const kernel = useMemo(
    () => ({
      threadId,
      readOnly,
      api: session.notebooks,
      runs: session.notebookRuns,
      teamId: session.teamId,
      egressApi: session.api,
    }),
    [threadId, readOnly, session],
  );
  if (!seen) return null;
  return (
    <FileTabContent
      path={path}
      api={api}
      teamId={session.teamId}
      titleId={artifactTitleId(id)}
      reload={reload.count}
      onGone={onGone}
      drafts={session.editDrafts}
      reviews={session.fileReviews}
      kernel={kernel}
      changeHint={changeHint}
      changes={session.fileChanges}
      owner={!readOnly}
      focusOnOpen={panel?.focusOnOpen(path) ?? true}
      // Save As (KOBE-615): the tab moves to the copy, where the original's tab was.
      onOpenPath={moveFiles && ((to: string) => moveFiles(path, to))}
      onOpenThread={openThread}
    />
  );
}

/**
 * An app expanded from its card (KOBE-438, spec MA3): the same app, input and stored result in
 * the column's full height; its calls still go through the viewer's own MA-4 endpoint.
 */
function AppTab({ spec }: { readonly spec: AppTabSpec }) {
  const session = useChatSession();
  // Its card's thread, the one on screen: calls name it (KOBE-460 review LOW-1).
  const threadId = useKaijuExtras()?.state.threadId ?? null;
  const composer = useAppComposer({
    appId: spec.app.appId,
    connectorId: spec.connectorId,
    templateSha256: spec.app.sha256,
    title: spec.app.title,
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col p-2" id={artifactTitleId(`app:${spec.cardKey}`)}>
      <AppFrame
        app={spec.app}
        teamId={session.teamId}
        cardKey={spec.cardKey}
        placement="expanded"
        threadId={threadId}
        toolInput={spec.toolInput}
        toolResult={spec.toolResult}
        onMessage={composer.onMessage}
        onModelContext={composer.onModelContext}
        onDrag={composer.onDrag}
      />
    </div>
  );
}

const COLUMN_ID = "kaiju-canvas";

/** A text field, menu or editor inside a skill or agent builder tab: its Escape is its own. */
function inBuilderField(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || !target.closest("[data-skill-builder], [data-agent-builder]"))
    return false;
  return target.matches("input, textarea, select, [contenteditable], [contenteditable] *");
}

/** A skill builder's tab (KOBE-963): the draft beside the chat, named by its draft. */
function SkillTab({
  id,
  draftId,
  onTitle,
}: {
  readonly id: string;
  readonly draftId: string;
  readonly onTitle: (id: string, title: string) => void;
}) {
  const session = useChatSession();
  const panel = useCanvas();
  const closeTab = panel?.closeTab;
  const title = useCallback((name: string) => onTitle(id, name), [id, onTitle]);
  const close = useCallback(() => closeTab?.(id), [closeTab, id]);
  // KOBE-964: the builder's requests go to this conversation's composer, never sent by themselves.
  const threadId = useKaijuExtras()?.state.threadId ?? null;
  const ask = useCallback(
    (text: string) =>
      threadId !== null && session.composerInserts.request(threadId, text, "the skill builder"),
    [session, threadId],
  );
  return (
    <SkillBuilderTab
      teamId={session.teamId}
      draftId={draftId}
      titleId={artifactTitleId(id)}
      onTitle={title}
      onClose={close}
      ask={ask}
    />
  );
}
/**
 * An agent builder's tab (KOBE-1035): the agent's draft beside the chat in the shared editor,
 * named by the agent. Its helpers and Ask Kaiju put requests in this conversation's composer.
 */
function AgentTab({
  id,
  agentId,
  onTitle,
}: {
  readonly id: string;
  readonly agentId: string;
  readonly onTitle: (id: string, title: string) => void;
}) {
  const session = useChatSession();
  const panel = useCanvas();
  const closeTab = panel?.closeTab;
  const title = useCallback((name: string) => onTitle(id, name), [id, onTitle]);
  const close = useCallback(() => closeTab?.(id), [closeTab, id]);
  const threadId = useKaijuExtras()?.state.threadId ?? null;
  const ask = useCallback(
    (text: string) =>
      threadId !== null && session.composerInserts.request(threadId, text, "the agent builder"),
    [session, threadId],
  );
  const asSheet = canvasAsSheet(useShellBand()) && panel !== null;
  const shown = panel?.sheetOpen === true && panel.openId === id;
  const back = panel?.hideSheet;
  const sheet = useMemo(
    () => (asSheet && back ? { shown, back } : undefined),
    [asSheet, shown, back],
  );
  return (
    <AgentBuilderTab
      teamId={session.teamId}
      agentId={agentId}
      titleId={artifactTitleId(id)}
      onTitle={title}
      onClose={close}
      ask={ask}
      sheet={sheet}
    />
  );
}

/**
 * A memory note's tab (KOBE-1053), named by its file; its unsaved draft lives in the session's
 * draft store under the tab id, so the column's close and unload guards ask first (KOBE-1055).
 */
function NoteTab({
  id,
  docId,
  shown,
  onTitle,
}: {
  readonly id: string;
  readonly docId: string;
  readonly shown: boolean;
  readonly onTitle: (id: string, title: string) => void;
}) {
  const session = useChatSession();
  const panel = useCanvas();
  const title = useCallback((name: string) => onTitle(id, name), [id, onTitle]);
  return (
    <NoteTabContent
      teamId={session.teamId}
      onOpenFile={panel ? (entry) => panel.openFile(entry.path) : undefined}
      drafts={session.editDrafts}
      docId={docId}
      titleId={artifactTitleId(id)}
      shown={shown}
      onTitle={title}
    />
  );
}

const TOGGLE_KEYS = command("collapse-artifacts").shortcut;

/** A tab's icon on the collapsed strip: a file, an app, a skill builder or an artifact. */
function TabIcon({ id }: { readonly id: string }) {
  const Icon = isAppTab(id)
    ? AppWindowIcon
    : filePathOfTab(id) !== null
      ? FileIcon
      : draftIdOfTab(id) !== null
        ? WandSparklesIcon
        : agentIdOfTab(id) !== null
          ? BotIcon
          : noteIdOfTab(id) !== null
            ? FileTextIcon
            : SparklesIcon;
  return <Icon className="size-4" aria-hidden />;
}

/**
 * The canvas collapsed (KOBE-913): a slim strip on its left edge, beside the rail. Expand
 * at the top (where the expanded column's Collapse sits), then one icon per open tab, its title as
 * the tooltip and the accessible name; choosing one expands the column on that tab.
 */
function CollapsedTabs({
  tabs,
  active,
  onExpand,
  onPick,
  stripRef,
}: {
  readonly tabs: readonly { readonly id: string; readonly title: string }[];
  readonly active: string;
  readonly onExpand: () => void;
  readonly onPick: (id: string) => void;
  readonly stripRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div ref={stripRef} className={shellStyles.canvasStrip} data-canvas-strip>
      <IconAction
        command="expand-artifacts"
        side="right"
        shortcut={TOGGLE_KEYS}
        aria-expanded={false}
        aria-controls={COLUMN_ID}
        onClick={onExpand}
      />
      <ul className={shellStyles.canvasStripTabs} aria-label="Open tabs">
        {tabs.map(({ id, title }) => (
          <li key={id}>
            <IconAction
              command="expand-artifacts"
              label={title}
              shortcut={null}
              side="right"
              aria-current={id === active ? "true" : undefined}
              onClick={() => onPick(id)}
            >
              <TabIcon id={id} />
            </IconAction>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The canvas's content: tabs, the open artifacts and the resize handle. */
export function CanvasPanel({
  className,
  filesApi: ownFiles,
}: {
  readonly className?: string | undefined;
  /** Reads workspace files for file tabs (KOBE-268). */
  readonly filesApi: FilesApi;
}) {
  const panel = useCanvas();
  const filesApi = useDirectFilesApi(ownFiles);
  const request = useContext(CanvasRequest);
  const ref = useRef<HTMLElement>(null);
  const requestKey = request ? `${request.id}:${request.seq}` : null;
  useEffect(() => {
    if (requestKey !== null) ref.current?.focus();
  }, [requestKey]);
  const { sheet, modal } = useSheetLayer(ref);
  const { tabs, onTitle } = useTabTitles(panel?.tabs.open ?? []);
  const active = panel?.openId ?? null;
  const { editDrafts: drafts, viewing } = useChatSession();
  useUnsavedGuard(drafts);
  const tabViews = useCanvasTabViews(tabs, panel?.artifacts, drafts);
  // KOBE-913: collapsed to its strip (a column only, never the sheet).
  const columns = useColumns();
  const collapsed = !sheet && (columns?.canvasCollapsed ?? false);
  const strip = useRef<HTMLDivElement>(null);
  const was = useRef(collapsed);
  useEffect(() => {
    if (was.current === collapsed) return;
    was.current = collapsed;
    const focused = document.activeElement;
    const lost = focused === null || focused === document.body;
    // Collapsing from inside: focus goes to the strip's Expand; expanding: to the column.
    if (collapsed && (lost || ref.current?.contains(focused))) {
      strip.current?.querySelector<HTMLElement>("button")?.focus();
    }
    if (!collapsed && (lost || ref.current?.contains(focused))) ref.current?.focus();
  }, [collapsed]);
  // No tabs: no column (CE6). Hidden by the member (CE23), it stays mounted (the grid hides it),
  // so every preview keeps its state.
  if (!panel || active === null) return null;
  /** A file or memory note with unsaved changes asks before its tab closes (KOBE-463, KOBE-1055). */
  const mayClose = (id: string): boolean => {
    const path = filePathOfTab(id);
    if (path !== null) return confirmDiscard(drafts, path);
    if (noteIdOfTab(id) === null) return true;
    return confirmDiscard(drafts, id, tabs.find((t) => t.id === id)?.title ?? "this note");
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // Collapsed (KOBE-913), Escape on the strip closes nothing.
    if (event.key !== "Escape" || event.defaultPrevented || collapsed) return;
    // Escape in the file editor stays there: it never closes the tab being edited (KOBE-463).
    if ((event.target as Element | null)?.closest?.("[data-kaiju-code-editor]")) return;
    // Nor in a field of the skill builder (KOBE-963) or the agent builder (KOBE-1035).
    if (inBuilderField(event.target)) return;
    event.stopPropagation();
    if (sheet) {
      panel.hideSheet();
      return;
    }
    const activePath = filePathOfTab(active);
    if (!mayClose(active)) return;
    if (activePath !== null) viewing.closed(activePath);
    const last = panel.tabs.open.length === 1;
    panel.close();
    if (!last) ref.current?.focus();
  };
  return (
    <aside
      ref={ref}
      tabIndex={-1}
      role={modal ? "dialog" : "region"}
      aria-modal={modal || undefined}
      aria-labelledby={artifactTitleId(active)}
      onKeyDown={onKeyDown}
      className={cn("bg-card flex min-h-96 min-w-0 flex-col border-s outline-none", className)}
    >
      {collapsed && columns && (
        <CollapsedTabs
          tabs={tabs}
          active={active}
          stripRef={strip}
          onExpand={() => columns.collapse("artifact", false)}
          onPick={(id) => {
            panel.activate(id);
            columns.collapse("artifact", false);
          }}
        />
      )}
      <div
        className={cn("flex shrink-0 items-center [&[hidden]]:hidden", stripStyles.header)}
        hidden={collapsed}
      >
        {sheet && <IconAction command="artifact-back" onClick={panel.hideSheet} />}
        <div className="min-w-0 flex-1 self-end">
          <CanvasTabStrip
            tabs={tabViews}
            active={active}
            onSelect={panel.activate}
            onClose={(id) => {
              // A file with unsaved changes asks first (KOBE-463).
              const path = filePathOfTab(id);
              if (!mayClose(id)) return;
              if (path !== null) viewing.closed(path);
              panel.closeTab(id);
            }}
          />
        </div>
        {/* KOBE-921: at the header's right end, the column's outer edge. */}
        {!sheet && columns && columns.blocker === null && (
          <IconAction
            command="collapse-artifacts"
            side="left"
            aria-expanded
            aria-controls={COLUMN_ID}
            onClick={() => columns.collapse("artifact", true)}
          />
        )}
      </div>
      {tabs.map(({ id }) => {
        const path = filePathOfTab(id);
        return (
          <div
            key={id}
            role="tabpanel"
            id={artifactTabpanelId(id)}
            aria-labelledby={artifactTabId(id)}
            hidden={collapsed || id !== active}
            className="min-h-0 flex-1 flex-col [&:not([hidden])]:flex"
          >
            {isAppTab(id) ? (
              panel.appTabs.get(id) ? (
                <AppTab spec={panel.appTabs.get(id) as AppTabSpec} />
              ) : null
            ) : draftIdOfTab(id) !== null ? (
              <SkillTab id={id} draftId={draftIdOfTab(id) as string} onTitle={onTitle} />
            ) : agentIdOfTab(id) !== null ? (
              <AgentTab id={id} agentId={agentIdOfTab(id) as string} onTitle={onTitle} />
            ) : noteIdOfTab(id) !== null ? (
              <NoteTab
                id={id}
                docId={noteIdOfTab(id) as string}
                shown={id === active && !collapsed}
                onTitle={onTitle}
              />
            ) : path === null ? (
              <PanelContent
                id={id}
                initialVersion={request?.id === id ? request.version : undefined}
                onTitle={onTitle}
              />
            ) : (
              <FileTab
                path={path}
                id={id}
                shown={id === active}
                onScreen={
                  id === active && !panel.hidden && !collapsed && (!sheet || panel.sheetOpen)
                }
                openSeq={request?.id === id ? request.seq : null}
                filesApi={filesApi}
              />
            )}
          </div>
        );
      })}
      {!sheet && !collapsed && <CanvasResizeHandle width={panel.width} onChange={panel.setWidth} />}
    </aside>
  );
}

/** Opens an artifact's tab: used by the run notice and the tool card. */
export function OpenArtifactButton({
  id,
  version,
  title,
}: {
  readonly id: string;
  readonly version?: number | undefined;
  readonly title: string;
}) {
  const panel = useCanvas();
  if (!panel) return null;
  return (
    <IconAction
      command="open-artifact"
      label={`Open artifact: ${title}`}
      size="sm"
      className="ms-2"
      aria-expanded={panel.openId === id}
      onClick={() => panel.openArtifact(id, version)}
    />
  );
}
