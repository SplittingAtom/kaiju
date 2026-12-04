"use client";

/**
 * An agent's proposed edit under review in the file editor (KOBE-463; layout KOBE-615): a
 * "Proposed edit" bubble with a gold glow naming the proposal, then one row to move between the
 * changes ("Change N of M"), accept or reject the current one, and Commit all or Discard all; the
 * inline diff below has an Accept and a Reject icon on each change. Commit all saves what is shown
 * at the proposal's base version (FE10); a file that moved on ends the review with a notice.
 * KOBE-874 (html-iteration HI8): a proposal to an HTML or Markdown file is reviewed in the tabs
 * New version, Diffs and Old version (`proposal-tabs.tsx`), opening on New version, with Commit
 * all and Discard all on the tab row; other text files keep the Diffs view alone.
 */
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CircleCheckIcon,
  CircleXIcon,
  type LucideIcon,
} from "lucide-react";
import { Suspense, useState } from "react";
import { editorLanguage } from "../../lib/files/editor";
import type { EditDraftStore, FileReviewStore, ProposalView } from "../../lib/files/editor-state";
import type { FilesApi } from "../../lib/files/api";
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
      <strong>Proposed edit:</strong> {summary}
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

/** Where the New version and Old version tabs read their page (KOBE-874, HI8). */
function versionSources(
  review: ProposalView,
  original: string,
  stale: boolean,
  teamId: string | undefined,
): { readonly next: VersionSource; readonly old: VersionSource } {
  const name = fileName(review.path);
  if (previewOf(review.path).kind === "markdown") {
    return {
      next: { kind: "text", text: review.content },
      old: stale ? { kind: "note", note: OLD_GONE(name) } : { kind: "text", text: original },
    };
  }
  const id = proposalRef(review);
  if (teamId === undefined) {
    return { next: { kind: "note", note: NO_PREVIEW }, old: { kind: "note", note: NO_PREVIEW } };
  }
  return {
    next:
      id === undefined
        ? { kind: "note", note: NO_PREVIEW }
        : { kind: "frame", src: proposalFrameUrl(id, teamId) },
    old:
      id !== undefined
        ? { kind: "frame", src: proposalFrameUrl(id, teamId, "base") }
        : stale
          ? { kind: "note", note: OLD_GONE(name) }
          : { kind: "frame", src: workspaceFrameUrl(review.path, teamId) },
  };
}

const NO_PREVIEW = "This proposal was recorded before previews: see Diffs.";
const OLD_GONE = (name: string) =>
  `${name} changed since the agent proposed this edit; the version it was based on is not shown here.`;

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
  const [proposed, setProposed] = useState(review.content);
  // The file as the review started: a re-read never rebuilds the diff (and its accept/reject);
  // a file that moved on ends the review with the notice below instead.
  const [original] = useState(text);
  const [open, setOpen] = useState<number | null>(null);
  const [current, setCurrent] = useState<number | null>(null);
  const [controls, setControls] = useState<ReviewControls | null>(null);
  const { state, save } = useSave(api, path, (saved, version) => {
    reviews.finish(path, "committed");
    onSaved(saved, version);
  });
  const discard = () => reviews.finish(path, "discarded");
  const name = fileName(path);
  const stale = sha256 !== review.baseSha256;
  const none = controls === null || open === null || open === 0;
  const tabbed = hasVersionTabs(path);
  const notice = stale ? (
    <div role="alert" className="rounded-md border p-2 text-sm">
      <p>
        {name} changed since the agent proposed this edit, so it can no longer be applied. Discard
        it and ask the agent to propose again.
      </p>
      <button type="button" className={`${BUTTON} mt-1`} onClick={discard}>
        Discard the proposal
      </button>
    </div>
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
        onClick={() => void save(review.baseSha256, proposed, proposalRef(review))}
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
        : `${open === 1 ? "1 change" : `${open} changes`} to accept or reject. Commit all saves what is shown.`}
    </p>
  );
  const diffEditor = (
    <Suspense fallback={<EditorFallback />}>
      <CodeEditor
        value={review.content}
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
    const sources = versionSources(review, original, stale, teamId);
    return (
      <section aria-label={`Proposed edit to ${name}`} className={section}>
        <ProposalBubble summary={review.summary} />
        {notice}
        <SaveNotices state={state} onReload={onReload} />
        <ProposalTabs
          name={name}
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
