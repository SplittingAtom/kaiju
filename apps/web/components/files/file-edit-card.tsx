"use client";

/**
 * The card under a `propose_file_edit` call (KOBE-463, spec FE8-FE10): the agent's proposed edit
 * to a workspace file, with Review, which opens the file with the inline diff. Built only from the
 * server's record of the proposal (the run's `file.edit_proposed` event while it streams, the
 * thread's proposal list after a reload), never from the tool result the sandbox relays. Only the
 * thread's owner may commit, so a member reading a shared thread sees the card without Review.
 *
 * KOBE-489: the owner's "Open edits automatically" switch (a stored member preference, off by
 * default). On, a live proposal (the controller's `fileEditRequest`, never a replayed backlog or a
 * reload) starts the review as Review does, once per proposal, without taking focus; it holds back
 * over unsaved changes to the file and says so. Accepting or rejecting stays the member's click.
 */
import type { Project } from "../../lib/projects/api";
import { savesDirectly } from "../../lib/projects/workspace";
import { FilePenIcon } from "lucide-react";
import { Switch as SwitchPrimitive } from "radix-ui";
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import type { KaijuEventPayload } from "@kaiju/protocol";
import {
  proposalFromEvent,
  type AutoOpenOutcome,
  type ProposalView,
} from "../../lib/files/editor-state";
import { fileName } from "../../lib/files/preview";
import { visibleLine } from "../../lib/security/visible";
import { useShellPreferences } from "../../lib/shell/preferences";
import { useCanvas } from "../chat/canvas-state";
import { useChatSession, useKaijuExtras } from "../chat/kaiju-runtime";
import styles from "../chat/chat.module.css";
import { projectRelativePath, ProposalInlineReview } from "./proposal-inline-review";
import { BUILDS_ON_NOTE, REPLACED_NOTE } from "./proposal-review";

export const EXPIRED_NOTE =
  "This proposal is no longer available: proposals are kept 7 days after their run.";
/** KOBE-943: the listing left older proposals out for space (`FILE_EDIT_PROPOSALS_MAX_BYTES`). */
export const OMITTED_NOTE =
  "This proposal is not shown: newer proposals in this conversation fill the space for reviews.";
export const AUTO_OPEN_LABEL = "Open edits automatically";
export const AUTO_OPEN_HELD_NOTE = "Review when you have saved your changes";

type Recorded =
  | { readonly status: "loading" }
  | { readonly status: "missing"; readonly omitted?: boolean }
  | { readonly status: "found"; readonly proposal: ProposalView };

/** The proposal from the live stream, else from the thread's list once the call is done. */
function useProposal(
  toolCallId: string,
  live: KaijuEventPayload<"file.edit_proposed"> | undefined,
  done: boolean,
): Recorded {
  const session = useChatSession();
  const threadId = useKaijuExtras()?.state.threadId ?? undefined;
  const [listed, setListed] = useState<Recorded>({ status: "loading" });
  useEffect(() => {
    if (live !== undefined || !done || threadId === undefined) return;
    let current = true;
    void session.api.fileEditProposals(threadId).then((res) => {
      if (!current) return;
      // KOBE-878 (HI10): every listed proposal is known, so a chained one finds what it builds
      // on and an older one learns it was replaced.
      if (res.ok) for (const p of res.data) session.fileReviews.register({ ...p, threadId });
      const found = res.ok ? res.data.find((p) => p.toolCallId === toolCallId) : undefined;
      setListed(
        found
          ? { status: "found", proposal: { ...found, threadId } }
          : { status: "missing", omitted: res.ok && (res.data.omitted ?? 0) > 0 },
      );
    });
    return () => {
      current = false;
    };
  }, [session, threadId, toolCallId, live, done]);
  return live === undefined
    ? listed
    : { status: "found", proposal: { ...proposalFromEvent(live), threadId } };
}

/** A proposal the card reviews itself: a project file (Accept commits) or a new file. */
const isInline = (p: ProposalView | undefined): boolean =>
  p !== undefined && (p.projectId !== undefined || p.isNew === true);

/** The project or shared folder a proposal is for, once it is read. */
function useProposalProject(projectId: string | undefined): Project | undefined {
  const session = useChatSession();
  const [project, setProject] = useState<Project>();
  useEffect(() => {
    if (projectId === undefined) return;
    let current = true;
    void session.project(projectId).then((res) => {
      if (current && res.ok) setProject(res.data);
    });
    return () => {
      current = false;
    };
  }, [session, projectId]);
  return project;
}

const OUTCOME_LABEL = { committed: "Committed", discarded: "Discarded" } as const;

/** The member's auto-open switch: their choice on this page, else the stored preference. */
function useAutoOpenEdits() {
  const store = useChatSession().autoOpenEdits;
  const shell = useShellPreferences();
  const chosen = useSyncExternalStore(store.subscribe, store.chosen, () => undefined);
  const stored = shell?.preferences;
  const on = chosen ?? stored?.autoOpenEdits ?? false;
  // Known once the member chose, the preferences loaded, or there are none (outside the shell).
  const known = chosen !== undefined || shell === null || stored != null;
  const save = shell?.save;
  const set = (next: boolean) => {
    store.set(next);
    save?.({ autoOpenEdits: next });
  };
  return { on, known, set } as const;
}

/**
 * What auto-open does with a live proposal, decided when it arrives (KOBE-489): skipped while the
 * switch is off, its state unknown (preferences still loading) or there is no canvas, so
 * neither a late preference nor a later column ever opens an old proposal; held over unsaved
 * changes; else opened. Undefined: not yet (the proposal's record is still on its way).
 */
export function autoOpenDecision(at: {
  readonly known: boolean;
  readonly enabled: boolean;
  readonly panel: boolean;
  readonly proposal: boolean;
  readonly unsaved: boolean;
}): AutoOpenOutcome | undefined {
  if (!at.known || !at.enabled || !at.panel) return "skipped";
  if (!at.proposal) return undefined;
  return at.unsaved ? "held" : "opened";
}

/**
 * Starts the review of a live proposal by itself when the switch is on (KOBE-489): once per
 * proposal, never over unsaved changes (held back instead). True while held back.
 */
function useAutoReview(
  toolCallId: string,
  proposal: ProposalView | undefined,
  enabled: boolean,
  /** False while the switch's state is unknown (the preferences are still loading). */
  known: boolean,
): boolean {
  const session = useChatSession();
  const store = session.autoOpenEdits;
  const panel = useCanvas();
  const request = useKaijuExtras()?.state.fileEditRequest;
  const key = request?.toolCallId === toolCallId ? `${request.runId}:${toolCallId}` : undefined;
  const [held, setHeld] = useState(() => key !== undefined && store.outcomeOf(key) === "held");
  useEffect(() => {
    if (key === undefined || store.outcomeOf(key) !== undefined) return;
    const decision = autoOpenDecision({
      known,
      enabled,
      panel: panel !== null,
      proposal: proposal !== undefined,
      unsaved: proposal !== undefined && session.editDrafts.get(proposal.path) !== undefined,
    });
    if (decision === undefined) return;
    store.record(key, decision);
    if (decision === "held") setHeld(true);
    if (decision !== "opened" || proposal === undefined || !panel) return;
    session.fileReviews.start(proposal);
    panel.autoOpenFile(proposal.path);
  }, [key, enabled, known, panel, proposal, session, store]);
  return held;
}

export function FileEditCard({
  toolCallId,
  live,
  done,
  failed,
}: {
  readonly toolCallId: string;
  /** The `file.edit_proposed` event of this call, while the run streams. */
  readonly live: KaijuEventPayload<"file.edit_proposed"> | undefined;
  readonly done: boolean;
  /** The call failed or was denied: no proposal was recorded. */
  readonly failed: boolean;
}) {
  const session = useChatSession();
  const panel = useCanvas();
  const readOnly = useKaijuExtras()?.state.summary?.readOnly === true;
  const recorded = useProposal(toolCallId, live, done && !failed);
  const autoOpen = useAutoOpenEdits();
  const found = recorded.status === "found" ? recorded.proposal : undefined;
  const inline = isInline(found);
  const [reviewing, setReviewing] = useState(false);
  const project = useProposalProject(found?.projectId);
  // Names and the agent's text are data: hidden characters show as escapes (KOBE-1213, SE2).
  const projectName = project && visibleLine(project.name);
  const inFolder = project?.kind === "folder";
  // Where changes are saved directly nothing is called a commit (KOBE-1203, UI6).
  const direct = project ? savesDirectly(project) : found?.projectId !== undefined;
  const threadId = useKaijuExtras()?.state.threadId ?? undefined;
  const held = useAutoReview(
    toolCallId,
    inline ? undefined : found,
    autoOpen.on && !readOnly,
    autoOpen.known,
  );
  const reviews = session.fileReviews;
  const outcome = useSyncExternalStore(
    reviews.subscribe,
    () => reviews.outcomeOf(toolCallId),
    () => undefined,
  );
  useEffect(() => {
    if (found) reviews.register(found);
  }, [reviews, found]);
  const replaced = useSyncExternalStore(
    reviews.subscribe,
    () => reviews.isReplaced(found?.proposalId),
    () => false,
  );
  if (failed) return null;
  if (recorded.status !== "found") {
    return recorded.status === "missing" && !readOnly ? (
      <p className={styles.fileMeta}>{recorded.omitted === true ? OMITTED_NOTE : EXPIRED_NOTE}</p>
    ) : null;
  }
  const { proposal } = recorded;
  const review = () => {
    if (inline) return setReviewing(true);
    reviews.start(proposal);
    panel?.openFile(proposal.path);
  };
  const inProject = proposal.projectId !== undefined;
  // The folder on disk until its name is known.
  const where = projectName ?? visibleLine(proposal.path.split("/")[1] ?? "");
  // In a project or folder the path inside it: several folders can hold a README.md.
  const name = visibleLine(
    inProject ? projectRelativePath(proposal.path) : fileName(proposal.path),
  );
  const verb = proposal.isNew ? "Proposed new file" : "Proposed edit to";
  return (
    <>
      <div className={`${styles.fileCard} kaiju-panel`} data-kaiju-file-edit={proposal.path}>
        <FilePenIcon aria-hidden className="size-4" />
        <div className={styles.fileInfo}>
          <span className={styles.fileName} title={visibleLine(proposal.path)}>
            {inProject || proposal.isNew ? (
              <>
                <span className="text-status-failed font-semibold">{verb}</span> {name}
                {inProject ? ` in ${inFolder ? "the shared folder " : ""}${where}` : ""}
              </>
            ) : (
              <>
                <span className="text-status-failed font-semibold">Proposed edit:</span> {name}
              </>
            )}
          </span>
          <span className={styles.fileMeta}>{visibleLine(proposal.summary)}</span>
          <span className={styles.fileMeta}>
            {outcome !== undefined
              ? direct && outcome === "committed"
                ? "Saved"
                : OUTCOME_LABEL[outcome]
              : replaced
                ? REPLACED_NOTE
                : direct
                  ? "Nothing is changed until you accept it."
                  : "Nothing is changed until you commit it."}
          </span>
          {proposal.basedOnProposalId !== undefined && outcome === undefined && !replaced && (
            <span className={styles.fileMeta}>{BUILDS_ON_NOTE}</span>
          )}
          {held && outcome === undefined && (
            <span className={styles.fileMeta} role="status">
              {AUTO_OPEN_HELD_NOTE}
            </span>
          )}
          {!readOnly && panel && <AutoOpenSwitch checked={autoOpen.on} onChange={autoOpen.set} />}
        </div>
        {!readOnly && (panel || inline) && outcome !== "committed" && !replaced && !reviewing && (
          <button
            type="button"
            className="bg-confirm text-confirm-fg hover:bg-confirm-hover focus-visible:ring-ring rounded-md px-2 py-0.5 text-xs font-medium focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:outline-none"
            aria-label={`Review the proposed edit to ${name}`}
            onClick={review}
          >
            Review
          </button>
        )}
      </div>
      {inline && !readOnly && reviewing && !replaced && (
        <ProposalInlineReview
          proposal={proposal}
          threadId={threadId}
          projectName={projectName}
          folder={inFolder}
          direct={direct}
          onDone={(done) => {
            reviews.record(toolCallId, done);
            if (done === "discarded") setReviewing(false);
          }}
          onClose={() => setReviewing(false)}
        />
      )}
    </>
  );
}

/** The "Open edits automatically" switch (role=switch, named by its label, Space toggles). */
function AutoOpenSwitch({
  checked,
  onChange,
}: {
  readonly checked: boolean;
  readonly onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <span className="mt-1 inline-flex items-center gap-2">
      <SwitchPrimitive.Root
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        className="bg-muted data-[state=checked]:bg-primary focus-visible:ring-ring inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full border border-transparent p-0 transition-colors focus-visible:ring-2 focus-visible:outline-none"
      >
        <SwitchPrimitive.Thumb className="bg-background pointer-events-none block size-3 rounded-full shadow-sm transition-transform data-[state=checked]:translate-x-3" />
      </SwitchPrimitive.Root>
      <label htmlFor={id} className={`${styles.fileMeta} cursor-pointer`}>
        {AUTO_OPEN_LABEL}
      </label>
    </span>
  );
}
