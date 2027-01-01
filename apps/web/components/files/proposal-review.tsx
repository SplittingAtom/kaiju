"use client";

/**
 * An agent's proposed edit under review in the file editor (KOBE-463; layout KOBE-615): a
 * "Proposed edit" bubble with a gold glow naming the proposal, then one row to move between the
 * changes ("Change N of M"), accept or reject the current one, and Commit all or Discard all; the
 * inline diff below has an Accept and a Reject icon on each change. Commit all saves what is shown
 * at the proposal's base version (FE10); a file that moved on ends the review with a notice.
 * KOBE-874 (html-iteration HI8): a proposal to an HTML or Markdown file is reviewed in the tabs
 * New version, Diffs and Old version (`proposal-tabs.tsx`), opening on Diffs (KOBE-920), with Commit
 * all and Discard all on the tab row; other text files keep the Diffs view alone.
 */
import { visibleLine } from "../../lib/security/visible";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CircleCheckIcon,
  CircleXIcon,
  type LucideIcon,
} from "lucide-react";
import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { editorLanguage } from "../../lib/files/editor";
import type { EditDraftStore, FileReviewStore, ProposalView } from "../../lib/files/editor-state";
import type { FilesApi } from "../../lib/files/api";
import { merge3 } from "../../lib/files/merge3";
import {
  fileName,
  hasVersionTabs,
  previewOf,
  proposalFrameUrl,
  proposalRef,
  workspaceFrameUrl,
} from "../../lib/files/preview";
import type { ReviewControls } from "./code-editor";
import { SaveNotices, useSave } from "./editor-save";
import { TOOL_BUTTON } from "./editor-toolbar";
import { ProposalTabs, VersionView, type VersionSource } from "./proposal-tabs";
import { BUTTON, CodeEditor, EditorFallback } from "./text-modes";

export interface ProposalReviewProps {
  readonly path: string;
  /** The file as read now. */
  readonly text: string;
  readonly sha256: string | undefined;
  readonly api: FilesApi;
  readonly drafts: EditDraftStore;
  readonly reviews: FileReviewStore;
  onSaved(text: string, sha256: string): void;
  onReload(): void;
  readonly review: ProposalView;
  /** The member has unsaved changes to the file: the review waits for them. */
  readonly dirty: boolean;
  /** The active team, for the version tabs' frames (KOBE-874); absent: no frames. */
  readonly teamId?: string | undefined;
}

/** The bubble at the top: what the agent proposes, in its words. */
export function ProposalBubble({ summary }: { readonly summary: string }) {
  return (
    <p
      data-kaiju-proposal-bubble=""
      className="kaiju-glow-gold bg-card m-0 w-fit max-w-full shrink-0 self-start rounded-full px-3 py-1 text-sm break-words"
    >
      <strong>Proposed edit:</strong> {visibleLine(summary)}
    </p>
  );
}

function RowButton({
  label,
  icon: Icon,
  text,
  tone,
  onClick,
  disabled,
}: {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly text?: string | undefined;
  readonly tone?: "accept" | "reject" | undefined;
  onClick(): void;
  readonly disabled?: boolean | undefined;
}) {
  const colour =
    tone === "accept"
      ? "text-[var(--kaiju-diff-added)]"
      : tone === "reject"
        ? "text-[var(--kaiju-diff-deleted)]"
        : "";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`${TOOL_BUTTON} ${text === undefined ? "px-1" : ""}`}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon aria-hidden className={`size-3.5 ${colour}`} />
      {text}
    </button>
  );
}

function changeText(current: number | null, open: number | null): string {
  if (open === null) return "";
  if (open === 0) return "No changes left";
  return `Change ${current ?? 1} of ${open}`;
}

/**
 * Where the New version and Old version tabs read their page (KOBE-874, HI8). A chained proposal
 * (KOBE-878, HI10) is compared with the proposal it builds on; once applied to the current file,
 * Old version is the file as it is now.
 */
function versionSources(
  review: ProposalView,
  original: string,
  stale: boolean,
  teamId: string | undefined,
  applied: boolean,
): { readonly next: VersionSource; readonly old: VersionSource } {
  const name = fileName(review.path);
  const chained = !applied && review.basedOnContent !== undefined;
  if (previewOf(review.path).kind === "markdown") {
    return {
      next: { kind: "text", text: review.content },
      old:
        stale && !chained
          ? { kind: "note", note: OLD_GONE(name) }
          : { kind: "text", text: original },
    };
  }
  const id = proposalRef(review);
  if (teamId === undefined) {
    return { next: { kind: "note", note: NO_PREVIEW }, old: { kind: "note", note: NO_PREVIEW } };
  }
  const older =
    chained && review.basedOnProposalId !== undefined && review.threadId !== undefined
      ? { id: review.basedOnProposalId, threadId: review.threadId }
      : undefined;
  return {
    next:
      id === undefined
        ? { kind: "note", note: NO_PREVIEW }
        : { kind: "frame", src: proposalFrameUrl(id, teamId) },
    old: older
      ? { kind: "frame", src: proposalFrameUrl(older, teamId) }
      : applied
        ? { kind: "frame", src: workspaceFrameUrl(review.path, teamId) }
        : id !== undefined
          ? { kind: "frame", src: proposalFrameUrl(id, teamId, "base") }
          : stale
            ? { kind: "note", note: OLD_GONE(name) }
            : { kind: "frame", src: workspaceFrameUrl(review.path, teamId) },
  };
}

const NO_PREVIEW = "This proposal was recorded before previews: see Diffs.";
const OLD_GONE = (name: string) =>
  `${name} changed since the agent proposed this edit; the version it was based on is not shown here.`;

export const REPLACED_NOTE = "Replaced by a newer proposal.";

/** The proposal applied to the file as it is now (HI10). */
interface Applied {
  /** The file when it was applied, and its version (what Commit all must still find). */
  readonly original: string;
  readonly sha256: string;
  readonly merged: string;
}

/** What a three-way merge of a stale proposal gives: still looking, clean, overlapping, or none. */
type Merge =
  | { readonly status: "idle" | "loading" | "unavailable" | "overlap" }
  | { readonly status: "clean"; readonly text: string };

const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * HI10: once the file has moved on, merge the proposal into it (web only): the version it was
 * based on (from the server, the caller's own proposal), the file now, and the proposal.
 */
function useMerge(api: FilesApi, review: ProposalView, enabled: boolean, current: string): Merge {
  const [merge, setMerge] = useState<Merge>({ status: "idle" });
  const ref = proposalRef(review);
  const id = ref?.id;
  const threadId = ref?.threadId;
  const { content, isNew } = review;
  useEffect(() => {
    if (!enabled || id === undefined || threadId === undefined || isNew === true) {
      setMerge({ status: "idle" });
      return;
    }
    let live = true;
    setMerge({ status: "loading" });
    void api.proposalBase({ id, threadId }, PROPOSAL_BASE_MAX_BYTES).then((res) => {
      if (!live) return;
      if (!res.ok || res.data.truncated) return setMerge({ status: "unavailable" });
      let base: string;
      try {
        base = decoder.decode(res.data.bytes);
      } catch {
        return setMerge({ status: "unavailable" });
      }
      const merged = merge3(base, current, content);
      setMerge(merged.ok ? { status: "clean", text: merged.text } : { status: "overlap" });
    });
    return () => {
      live = false;
    };
  }, [api, enabled, id, threadId, isNew, content, current]);
  return merge;
}

/** The largest base the merge reads (the server's cap). */
const PROPOSAL_BASE_MAX_BYTES = 1024 * 1024;

function StaleNotice({
  name,
  merge,
  onApply,
  onDiscard,
}: {
  readonly name: string;
  readonly merge: Merge;
  onApply(merged: string): void;
  onDiscard(): void;
}) {
  return (
    <div role="alert" className="rounded-md border p-2 text-sm">
      {merge.status === "clean" ? (
        <p>
          {name} changed since the agent proposed this edit. The changes do not overlap, so you can
          apply the proposal to the current file and review the result.
        </p>
      ) : merge.status === "overlap" ? (
        <p>
          {name} changed since the agent proposed this edit, and the changes overlap, so it can no
          longer be applied. Discard it and ask the agent to propose again.
        </p>
      ) : merge.status === "loading" ? (
        <p>{name} changed since the agent proposed this edit. Checking whether it still applies…</p>
      ) : (
        <p>
          {name} changed since the agent proposed this edit, so it can no longer be applied. Discard
          it and ask the agent to propose again.
        </p>
      )}
      <span className="mt-1 flex flex-wrap gap-1">
        {merge.status === "clean" && (
          <button type="button" className={BUTTON} onClick={() => onApply(merge.text)}>
            Apply to the current file
          </button>
        )}
        <button type="button" className={BUTTON} onClick={onDiscard}>
          Discard the proposal
        </button>
      </span>
    </div>
  );
}

export function ProposalReview({
  path,
  text,
  sha256,
  api,
  drafts,
  reviews,
  onSaved,
  onReload,
  review,
  dirty,
  teamId,
}: ProposalReviewProps) {
  // "Apply to the current file" (KOBE-878, HI10): the proposal merged into the file as it is now;
  // the review then starts again from that file, at its version.
  const [applied, setApplied] = useState<Applied | null>(null);
  const content = applied?.merged ?? review.content;
  const [proposed, setProposed] = useState(review.content);
  // The file as the review started (or, for a chained proposal, the proposal it builds on): a
  // re-read never rebuilds the diff (and its accept/reject); a file that moved on ends the review
  // with the notice below instead.
  const [started] = useState(review.basedOnContent ?? text);
  const original = applied?.original ?? started;
  const baseSha256 = applied?.sha256 ?? review.baseSha256;
  const replaced = useSyncExternalStore(
    reviews.subscribe,
    () => reviews.isReplaced(review.proposalId),
    () => false,
  );
  const [open, setOpen] = useState<number | null>(null);
  const [current, setCurrent] = useState<number | null>(null);
  const [controls, setControls] = useState<ReviewControls | null>(null);
  const { state, save } = useSave(api, path, (saved, version) => {
    reviews.finish(path, "committed");
    onSaved(saved, version);
  });
  const discard = () => reviews.finish(path, "discarded");
  const name = fileName(path);
  const stale = sha256 !== baseSha256;
  const merge = useMerge(api, review, stale && !dirty && applied === null, text);
  const none = controls === null || open === null || open === 0;
  const tabbed = hasVersionTabs(path);
  const apply = (merged: string) => {
    setApplied({ original: text, merged, sha256: sha256 ?? "" });
    setProposed(merged);
    setOpen(null);
  };
  const notice = replaced ? (
    <div role="alert" className="rounded-md border p-2 text-sm">
      <p>{REPLACED_NOTE} Review the newer one instead.</p>
      <button type="button" className={`${BUTTON} mt-1`} onClick={discard}>
        Discard the proposal
      </button>
    </div>
  ) : stale && !dirty ? (
    <StaleNotice name={name} merge={merge} onApply={apply} onDiscard={discard} />
  ) : dirty ? (
    <div role="alert" className="rounded-md border p-2 text-sm">
      <p>You have unsaved changes to {name}. Save or discard them to review the proposal.</p>
      <button type="button" className={`${BUTTON} mt-1`} onClick={() => drafts.clear(path)}>
        Discard my changes
      </button>
    </div>
  ) : null;
  const decide = (
    <>
      <button
        type="button"
        className={TOOL_BUTTON}
        disabled={notice !== null || state.status === "saving" || proposed === original}
        onClick={() => void save(baseSha256, proposed, proposalRef(review))}
      >
        {state.status === "saving" ? "Committing…" : "Commit all"}
      </button>
      <button type="button" className={TOOL_BUTTON} onClick={discard}>
        Discard all
      </button>
    </>
  );
  const changeButtons = (
    <>
      <RowButton
        label="Previous change"
        icon={ChevronUpIcon}
        disabled={none}
        onClick={() => controls?.previous()}
      />
      <RowButton
        label="Next change"
        icon={ChevronDownIcon}
        disabled={none}
        onClick={() => controls?.next()}
      />
      <span
        className="text-muted-foreground px-1 text-xs tabular-nums"
        data-kaiju-change-position=""
      >
        {changeText(current, open)}
      </span>
      <RowButton
        label="Accept current change"
        icon={CircleCheckIcon}
        text="Accept"
        tone="accept"
        disabled={none}
        onClick={() => controls?.accept()}
      />
      <RowButton
        label="Reject current change"
        icon={CircleXIcon}
        text="Reject"
        tone="reject"
        disabled={none}
        onClick={() => controls?.reject()}
      />
    </>
  );
  const diffStatus = (
    <p role="status" className="text-muted-foreground m-0 text-xs empty:hidden">
      {open === null
        ? ""
        : `${applied ? "Applied to the current file. " : ""}${open === 1 ? "1 change" : `${open} changes`} to accept or reject. Commit all saves what is shown.`}
    </p>
  );
  const diffEditor = (
    <Suspense fallback={<EditorFallback />}>
      <CodeEditor
        key={applied === null ? "proposal" : "applied"}
        value={content}
        original={original}
        language={editorLanguage(previewOf(path))}
        label={`Proposed content of ${name}`}
        onChange={setProposed}
        onChunks={setOpen}
        onReview={setControls}
        onCurrent={setCurrent}
      />
    </Suspense>
  );
  const section = "flex min-h-0 min-w-0 flex-1 flex-col gap-2 pt-1";
  if (tabbed) {
    const sources = versionSources(review, original, stale, teamId, applied !== null);
    return (
      <section aria-label={`Proposed edit to ${name}`} className={section}>
        <ProposalBubble summary={review.summary} />
        {notice}
        <SaveNotices state={state} onReload={onReload} />
        <ProposalTabs
          name={name}
          initialTab="diffs"
          actions={decide}
          newVersion={
            <VersionView source={sources.next} path={path} title={`New version of ${name}`} />
          }
          diffs={
            notice === null ? (
              <>
                <div
                  role="toolbar"
                  aria-label="Review changes"
                  className="flex shrink-0 flex-wrap items-center gap-1"
                >
                  {changeButtons}
                </div>
                {diffStatus}
                {diffEditor}
              </>
            ) : (
              <p role="note" className="text-muted-foreground text-sm">
                The changes show here once the notice above is settled.
              </p>
            )
          }
          oldVersion={
            <VersionView source={sources.old} path={path} title={`Old version of ${name}`} />
          }
        />
      </section>
    );
  }
  return (
    <section aria-label={`Proposed edit to ${name}`} className={section}>
      <ProposalBubble summary={review.summary} />
      {notice ?? (
        <>
          <div
            role="toolbar"
            aria-label="Review changes"
            className="flex shrink-0 flex-wrap items-center gap-1"
          >
            {changeButtons}
            <span className="ms-auto flex gap-1">{decide}</span>
          </div>
          {diffStatus}
          <SaveNotices state={state} onReload={onReload} />
          {diffEditor}
        </>
      )}
    </section>
  );
}
