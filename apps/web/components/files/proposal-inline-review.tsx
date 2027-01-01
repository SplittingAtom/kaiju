"use client";

/**
 * The review under a proposal card that decides in the card itself (KOBE-592, projects spec PE4,
 * PE5): a proposed edit to a file of the conversation's project (Accept commits it) and a proposed
 * new file in the project or in My files (Accept creates it). The diff is the proposal against the
 * project's head (a new file: all added). The commit message starts as the agent's summary and is
 * editable (max 500). The server commits exactly the recorded content; this only sends the
 * message. Owner only: the card never mounts this for a shared reader. KOBE-874 (HI8): an HTML or
 * Markdown proposal shows New version, Diffs and Old version tabs, opening on Diffs (KOBE-920), with
 * Accept, Reject and Close on the tab row.
 */
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { COMMIT_MESSAGE_MAX } from "../../lib/projects/commits-api";
import { sha256Hex } from "../../lib/files/editor";
import {
  DIFF_RENDER_MAX_ROWS,
  displayRows,
  lineDiff,
  type DiffRow,
  type DisplayRow,
} from "../../lib/files/line-diff";
import {
  fileName,
  hasVersionTabs,
  previewOf,
  proposalFrameUrl,
  proposalRef,
} from "../../lib/files/preview";
import type { ProposalView, ReviewOutcome } from "../../lib/files/editor-state";
import type { ApiError } from "../../lib/api/client";
import { visible, visibleLine } from "../../lib/security/visible";
import { useChatSession } from "../chat/kaiju-runtime";
import styles from "../chat/chat.module.css";
import { ProposalTabs, VersionView, type VersionSource } from "./proposal-tabs";

export const STALE_NOTE =
  "This file changed after the agent proposed the edit. Ask it to propose again.";
export const NOT_ALLOWED_NOTES: Readonly<Record<string, string>> = {
  moved: "This conversation is no longer in that project, so the edit cannot be saved there.",
  detached:
    "This shared folder is no longer attached to this conversation. Attach it again to accept the edit.",
  no_edit_access: "You can no longer change these files.",
  archived: "It is archived, so its files can't change.",
  not_a_project_proposal: "This proposal is for your own files, not a project.",
};
const EXISTS_NOTE = "A file with that name now exists. Ask the agent to propose again.";

type Base =
  | { readonly status: "loading" | "failed" | "binary" | "stale" }
  | { readonly status: "ready"; readonly text: string };
export type Decision =
  | { readonly status: "idle" }
  | { readonly status: "accepting" }
  | { readonly status: "committed"; readonly seq: number | null }
  | { readonly status: "failed"; readonly note: string };

/** The path inside the project: `projects/<slug>/a/b.md` -> `a/b.md`. */
export const projectRelativePath = (path: string): string => path.split("/").slice(2).join("/");

function failure(error: ApiError): string {
  if (error.status === 409 && error.code === "proposal_stale") return STALE_NOTE;
  if (error.status === 409 && error.code === "proposal_not_allowed") {
    return (
      NOT_ALLOWED_NOTES[error.reason ?? ""] ??
      "This proposal can no longer be accepted. Ask the agent to propose again."
    );
  }
  if (error.status === 409 && error.code === "version_conflict") return EXISTS_NOTE;
  return error.message;
}

// A byte-order mark stays in the text, so the diff shows when accepting removes it.
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The file now; `stale` when it isn't the version proposed for, as the server would answer. */
async function asBase(bytes: Uint8Array, baseSha256: string): Promise<Base> {
  if ((await sha256Hex(bytes)) !== baseSha256) return { status: "stale" };
  try {
    const text = UTF8.decode(bytes);
    return text.includes("\u0000") ? { status: "binary" } : { status: "ready", text };
  } catch {
    return { status: "binary" };
  }
}

/** Why the changes can't be shown, and so not accepted. */
const BASE_NOTES = {
  loading: "Loading the current file…",
  failed:
    "The file as it is now could not be loaded, so the changes can't be shown. Close the review and open it again. If the file was deleted, ask the agent to propose it again.",
  stale: STALE_NOTE,
  binary:
    "The file as it is now isn't text, so the changes can't be shown and the edit can't be accepted.",
} as const;

/** The text of the file at the project's head ("" for a new file or a project without commits). */
function useBase(proposal: ProposalView): Base {
  const session = useChatSession();
  const [base, setBase] = useState<Base>(
    proposal.projectId === undefined || proposal.isNew
      ? { status: "ready", text: "" }
      : { status: "loading" },
  );
  const { projectId, path, isNew, baseSha256 } = proposal;
  useEffect(() => {
    if (projectId === undefined || isNew) return;
    let current = true;
    const commits = session.commits();
    void (async () => {
      const history = await commits.history(projectId);
      const seq = history.ok ? history.data.commits[0]?.seq : undefined;
      const file =
        seq === undefined
          ? undefined
          : await commits.downloadAt(projectId, seq, projectRelativePath(path));
      // Without the file as it is now, the diff would not show what accepting removes.
      const read = file?.ok ? await asBase(file.data, baseSha256) : ({ status: "failed" } as const);
      if (current) setBase(read);
    })();
    return () => {
      current = false;
    };
  }, [session, projectId, path, isNew, baseSha256]);
  return base;
}

const ROW_MARK = { same: "  ", removed: "- ", added: "+ " } as const;
const ROW_STYLE = {
  same: "",
  removed: "bg-[var(--kaiju-diff-deleted-bg)] line-through",
  added: "bg-[var(--kaiju-diff-added-bg)]",
} as const;

function Diff({ rows, name }: { readonly rows: readonly DisplayRow[]; readonly name: string }) {
  return (
    <pre
      role="region"
      aria-label={`Proposed changes to ${name}`}
      tabIndex={0}
      className="max-h-80 overflow-auto rounded-md border p-1 font-mono text-xs"
    >
      {/* KOBE-943: a large diff renders at most DIFF_RENDER_MAX_ROWS rows. */}
      {rows.map((row, i) =>
        row.kind === "skipped" || row.kind === "more" ? (
          <div key={i} data-diff-gap={row.kind} className="text-muted-foreground italic">
            {"⋯ "}
            {row.count.toLocaleString("en")}
            {row.kind === "skipped" ? " unchanged lines" : " more lines not shown"}
          </div>
        ) : (
          <div key={i} data-diff={row.kind} className={ROW_STYLE[row.kind]}>
            {ROW_MARK[row.kind]}
            {visible(row.text, /\t/)}
          </div>
        ),
      )}
    </pre>
  );
}

const NEW_FILE_NOTE = "A new file: there is no old version.";
const NO_PREVIEW_NOTE = "This proposal was recorded before previews: see Diffs.";

/** The New version and Old version tabs' pages: HTML in the proposal frame, Markdown rendered. */
function inlineSources(
  proposal: ProposalView,
  base: string,
  teamId: string,
): { readonly next: VersionSource; readonly old: VersionSource } {
  if (previewOf(proposal.path).kind === "markdown") {
    return {
      next: { kind: "text", text: proposal.content },
      old: proposal.isNew ? { kind: "note", note: NEW_FILE_NOTE } : { kind: "text", text: base },
    };
  }
  const id = proposalRef(proposal);
  if (id === undefined) {
    return {
      next: { kind: "note", note: NO_PREVIEW_NOTE },
      old: { kind: "note", note: NO_PREVIEW_NOTE },
    };
  }
  return {
    next: { kind: "frame", src: proposalFrameUrl(id, teamId) },
    // The version the proposal is for: the current file whenever Accept can succeed (else stale).
    old: proposal.isNew
      ? { kind: "note", note: NEW_FILE_NOTE }
      : { kind: "frame", src: proposalFrameUrl(id, teamId, "base") },
  };
}

export function ProposalInlineReview({
  proposal,
  threadId,
  projectName,
  direct = false,
  folder = false,
  onDone,
  onClose,
}: {
  readonly proposal: ProposalView;
  readonly threadId: string | undefined;
  readonly projectName: string | undefined;
  /** The project saves directly (KOBE-1203): Accept is a save, not a commit. */
  readonly direct?: boolean | undefined;
  /** A shared folder (KOBE-1213). */
  readonly folder?: boolean | undefined;
  /** Accepted or discarded: the card shows the outcome. */
  readonly onDone: (outcome: ReviewOutcome) => void;
  readonly onClose: () => void;
}) {
  const session = useChatSession();
  const base = useBase(proposal);
  // As the member sees it is how it is saved.
  const summary = visibleLine(proposal.summary).slice(0, COMMIT_MESSAGE_MAX);
  const [message, setMessage] = useState(summary);
  const [decision, setDecision] = useState<Decision>({ status: "idle" });
  const messageId = useId();
  const project = proposal.projectId !== undefined;
  const name = visibleLine(project ? projectRelativePath(proposal.path) : fileName(proposal.path));
  const [maxRows, setMaxRows] = useState(DIFF_RENDER_MAX_ROWS);
  const busy = decision.status === "accepting";

  const accept = async () => {
    setDecision({ status: "accepting" });
    if (project) {
      if (proposal.proposalId === undefined || threadId === undefined || !proposal.projectId) {
        setDecision({ status: "failed", note: "This proposal is too old to accept. Ask again." });
        return;
      }
      const res = await session.commits().commitFromProposal(proposal.projectId, {
        threadId,
        proposalId: proposal.proposalId,
        message: message.trim() === "" ? summary : message.trim(),
      });
      if (!res.ok) return setDecision({ status: "failed", note: failure(res.error) });
      setDecision({ status: "committed", seq: res.data.seq });
    } else {
      // KOBE-877: the new file's first version names the proposal it came from.
      const ref =
        proposal.proposalId !== undefined && threadId !== undefined
          ? { id: proposal.proposalId, threadId }
          : undefined;
      const res = await session.files.save(proposal.path, "", proposal.content, ref);
      if (!res.ok) return setDecision({ status: "failed", note: failure(res.error) });
      setDecision({ status: "committed", seq: null });
    }
    onDone("committed");
  };

  if (decision.status === "committed") {
    return (
      <p role="status" className={styles.fileMeta}>
        {decision.seq === null ? (
          `Saved ${name} to your files.`
        ) : (
          <>
            {direct ? "Saved as version" : "Committed as"} #{decision.seq}.{" "}
            <Link
              className="underline"
              href={`/me/${folder ? "folders" : "projects"}/${proposal.projectId}#history`}
            >
              Open History
            </Link>
            {projectName === undefined ? "" : ` of ${projectName}`}
          </>
        )}
      </p>
    );
  }
  // Always the file as it is (KOBE-1213), also for a proposal that builds on another (HI10):
  // accepting saves the whole contents, so nothing in them may look unchanged when it isn't.
  const from = base.status === "ready" ? base.text : undefined;
  const rows = from === undefined ? [] : displayRows(lineDiff(from, proposal.content), maxRows);
  const last = rows.at(-1);
  const diff =
    base.status !== "ready" ? (
      <p className={styles.fileMeta} role={base.status === "loading" ? undefined : "alert"}>
        {BASE_NOTES[base.status]}
      </p>
    ) : (
      <Diff rows={rows} name={name} />
    );
  // Outside the tabs and the scrolling list, next to Accept.
  const cut = last?.kind === "more" && (
    <p role="note" className="text-sm">
      Not all changes are shown: {last.count.toLocaleString("en")} more lines. Accept saves those
      too.{" "}
      <button type="button" className="underline" onClick={() => setMaxRows(maxRows * 2)}>
        Show more in Diffs
      </button>
    </p>
  );
  const buttons = (
    <>
      <button
        type="button"
        className="bg-confirm text-confirm-fg hover:bg-confirm-hover rounded-md px-2 py-0.5 text-xs font-medium disabled:opacity-50"
        disabled={busy || base.status !== "ready"}
        onClick={() => void accept()}
      >
        {busy ? (project && !direct ? "Committing…" : "Saving…") : "Accept"}
      </button>
      <button
        type="button"
        className="hover:bg-muted rounded-md border px-2 py-0.5 text-xs"
        disabled={busy}
        onClick={() => onDone("discarded")}
      >
        Reject
      </button>
      <button
        type="button"
        className="hover:bg-muted rounded-md border px-2 py-0.5 text-xs"
        disabled={busy}
        onClick={onClose}
      >
        Close
      </button>
    </>
  );
  const tabbed = hasVersionTabs(proposal.path);
  const sources = tabbed ? inlineSources(proposal, from ?? "", session.teamId) : undefined;
  return (
    <section aria-label={`Review of ${name}`} className="flex flex-col gap-2 px-2 pb-2">
      {sources ? (
        <ProposalTabs
          name={name}
          compact
          initialTab="diffs"
          actions={buttons}
          newVersion={
            <VersionView
              source={sources.next}
              path={proposal.path}
              title={`New version of ${name}`}
            />
          }
          diffs={diff}
          oldVersion={
            from === undefined ? (
              diff
            ) : (
              <VersionView
                source={sources.old}
                path={proposal.path}
                title={`Old version of ${name}`}
              />
            )
          }
        />
      ) : (
        diff
      )}
      {cut}
      {project && (
        <div className="flex flex-col gap-1">
          <label htmlFor={messageId} className={styles.fileMeta}>
            {direct ? "What changed" : "Commit message"}
          </label>
          <input
            id={messageId}
            value={message}
            maxLength={COMMIT_MESSAGE_MAX}
            onChange={(e) => setMessage(e.target.value)}
            className="bg-background rounded-md border px-2 py-1 text-sm"
          />
        </div>
      )}
      {decision.status === "failed" && (
        <p role="alert" className="text-sm">
          {decision.note}
        </p>
      )}
      {!sources && <div className="flex gap-1">{buttons}</div>}
    </section>
  );
}
