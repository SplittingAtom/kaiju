"use client";

/**
 * A project's History tab (Workspaces CM7, CM8; KOBE-581): commits newest first (seq, author,
 * message, counts, time) with "Show older"; a commit opens its diff to the parent (added,
 * modified, deleted, with sizes) and its files, each downloadable as it was then; Revert writes
 * a new commit equal to that tree (editors and up; history is never rewritten). A shared folder's
 * History tab is the same with versions (KOBE-1204): its editors restore one file, only its owners
 * and Workspace admins revert all of it (SF9).
 */
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { visibleText } from "../../lib/admin/visible-text";
import type { ApiError, ApiResult } from "../../lib/api/client";
import { formatBytes } from "../../lib/files/format";
import { saveBytes } from "../../lib/files/save";
import type { Project } from "../../lib/projects/api";
import type {
  CommitResult,
  ProjectCommit,
  ProjectCommitDetail,
  ProjectDiffEntry,
} from "../../lib/projects/commits-api";
import { changeLabel, changeOf, isFolder, wordedFor } from "../../lib/projects/words";
import { savesDirectly } from "../../lib/projects/workspace";
import { ErrorNotice, MutationStatus } from "../admin/error-notice";
import { DateTime, ResourceView } from "../admin/parts";
import { CLIENT_ERROR, useMutation, useReloadOn, useResource } from "../admin/use-resource";
import {
  Button,
  EmptyState,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  eventTrigger,
  useConfirm,
} from "../ui/console";
import type { HistoryChanges } from "./use-history-changes";
import { useCommitsApi, useRoster } from "./use-projects";

// Brings the file previews (Markdown) with it, so it loads when a comparison opens.
const CommitCompare = lazy(() =>
  import("./commit-compare").then((m) => ({ default: m.CommitCompare })),
);

const CHANGE_LABEL = { added: "Added", modified: "Modified", deleted: "Deleted" } as const;

function sizeOf(entry: ProjectDiffEntry): string {
  if (entry.change === "added") return formatBytes(entry.sizeBytes);
  if (entry.change === "deleted") return formatBytes(entry.previousSizeBytes);
  return `${formatBytes(entry.previousSizeBytes)} → ${formatBytes(entry.sizeBytes)}`;
}

export function ProjectHistory({
  project,
  canRevert,
  canRestoreFile = false,
  changes,
}: {
  readonly project: Project;
  /** The page's: it hears of a change also when the member left this tab meanwhile. */
  readonly changes: HistoryChanges;
  readonly canRevert: boolean;
  /** Shared folders: one file back to an earlier version of it, as a new version (editors). */
  readonly canRestoreFile?: boolean;
}) {
  const api = useCommitsApi();
  const unit = changeOf(project);
  const roster = useRoster();
  const [before, setBefore] = useState<number | null>(null);
  const [older, setOlder] = useState<readonly ProjectCommit[]>([]);
  const { state, reload } = useResource(() => api.history(project.id));
  useReloadOn(changes.version, reload);
  const [open, setOpen] = useState<number | null>(null);
  const [olderError, setOlderError] = useState<ApiError | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // KOBE-878 (HI9): two commits chosen to compare; the two most recently ticked stay ticked.
  const [chosen, setChosen] = useState<readonly number[]>([]);
  const [comparing, setComparing] = useState<readonly [number, number] | null>(null);
  const choose = (seq: number) =>
    setChosen((was) =>
      was.includes(seq) ? was.filter((s) => s !== seq) : [...was, seq].slice(-2),
    );

  /** KOBE-1207: the agent's name is text a member wrote, so what hides in it is shown. */
  const author = (c: ProjectCommit) => {
    const member = roster.nameOf(c.authorUserId);
    if (c.authorKind !== "agent") return member;
    const agent = c.agentName ? `Agent “${visibleText(c.agentName)}”` : "Agent";
    return `${agent} for ${member}${c.bySchedule ? ", on a schedule" : ""}`;
  };

  async function more(next: number) {
    if (loadingOlder) return;
    setLoadingOlder(true);
    setOlderError(null);
    const res = await api.history(project.id, next);
    setLoadingOlder(false);
    if (!res.ok) return setOlderError(res.error);
    setOlder((prev) => {
      const seen = new Set(prev.map((c) => c.id));
      return [...prev, ...res.data.commits.filter((c) => !seen.has(c.id))];
    });
    setBefore(res.data.nextBefore ?? -1);
  }

  return (
    <Section
      title="History"
      description={
        isFolder(project)
          ? "The versions of the folder's files, newest first. Every version is kept for 30 days, then one a day for a year."
          : `Every ${unit} of the project's files, newest first.`
      }
    >
      <ResourceView state={state} label="the history">
        {(page) => {
          const firstIds = new Set(page.commits.map((c) => c.id));
          const commits = [...page.commits, ...older.filter((c) => !firstIds.has(c.id))];
          const next = before === null ? page.nextBefore : before === -1 ? null : before;
          if (commits.length === 0) return <EmptyState title={`No ${unit}s yet.`} />;
          return (
            <>
              <Table caption={`${changeLabel(project)}s`} hideCaption>
                <TableHead>
                  <TableRow>
                    <TableHeader>
                      <span className="sr-only">Compare</span>
                    </TableHeader>
                    <TableHeader>{changeLabel(project)}</TableHeader>
                    <TableHeader>Message</TableHeader>
                    <TableHeader>Author</TableHeader>
                    <TableHeader numeric>Files</TableHeader>
                    <TableHeader numeric>Size</TableHeader>
                    <TableHeader>When</TableHeader>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {commits.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell>
                        <input
                          type="checkbox"
                          aria-label={`Choose #${c.seq} to compare`}
                          checked={chosen.includes(c.seq)}
                          onChange={() => choose(c.seq)}
                        />
                      </TableCell>
                      <TableRowHeader>
                        <Button
                          size="sm"
                          aria-expanded={open === c.seq}
                          onClick={() => setOpen(open === c.seq ? null : c.seq)}
                        >
                          #{c.seq}
                          <span className="sr-only"> changes</span>
                        </Button>
                      </TableRowHeader>
                      <TableCell className="break-words">{c.message}</TableCell>
                      <TableCell>{author(c)}</TableCell>
                      <TableCell numeric>{c.fileCount}</TableCell>
                      <TableCell numeric>{formatBytes(c.bytes)}</TableCell>
                      <TableCell>
                        <DateTime value={c.createdAt} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Button
                className="mt-2"
                disabled={chosen.length !== 2}
                title={chosen.length !== 2 ? `Choose two ${unit}s to compare.` : undefined}
                onClick={() => {
                  const [a, b] = chosen;
                  if (a !== undefined && b !== undefined) setComparing([a, b]);
                }}
              >
                Compare<span className="sr-only"> the chosen {unit}s</span>
              </Button>
              {comparing !== null && (
                <Suspense fallback={<p role="status">Loading the comparison…</p>}>
                  <CommitCompare
                    key={comparing.join(":")}
                    project={project}
                    seqs={comparing}
                    onClose={() => setComparing(null)}
                  />
                </Suspense>
              )}
              {olderError && <ErrorNotice error={olderError} />}
              {next !== null && (
                <Button className="mt-2" disabled={loadingOlder} onClick={() => void more(next)}>
                  Show older {unit}s
                </Button>
              )}
              {open !== null && (
                <CommitView
                  key={open}
                  project={project}
                  seq={open}
                  headSeq={savesDirectly(project) ? (page.commits[0]?.seq ?? open) : undefined}
                  canRevert={canRevert && project.archivedAt === null}
                  // The latest version is how the files are now.
                  canRestoreFile={
                    canRestoreFile && project.archivedAt === null && open !== commits[0]?.seq
                  }
                  onFailedAway={changes.failedAway}
                  onReverted={() => {
                    setOpen(null);
                    setOlder([]);
                    setBefore(null);
                    changes.changed();
                  }}
                />
              )}
            </>
          );
        }}
      </ResourceView>
    </Section>
  );
}

function CommitView({
  project,
  seq,
  headSeq,
  canRevert,
  canRestoreFile,
  onReverted,
  onFailedAway,
}: {
  readonly project: Project;
  readonly seq: number;
  /** Where changes are saved directly, the newest version listed: a newer one is never undone unseen. */
  readonly headSeq: number | undefined;
  readonly canRevert: boolean;
  readonly canRestoreFile: boolean;
  /** The project has a new commit: read the list again. */
  onReverted(): void;
  /** A change failed, and this view is not there any more to say so. */
  onFailedAway(error: ApiError): void;
}) {
  const unit = changeOf(project);
  const api = useCommitsApi();
  const { state } = useResource(() => api.commitDetail(project.id, seq));
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  /** A new commit or version of the project, which the member may not stay here for. */
  async function change(
    work: () => Promise<ApiResult<CommitResult>>,
    notice: (r: CommitResult) => string,
  ) {
    let error = CLIENT_ERROR;
    const done = await mutation.run(async () => {
      const res = wordedFor(project, await work());
      if (!res.ok) error = res.error;
      return res;
    }, notice);
    if (done) onReverted();
    else if (!here.current) onFailedAway(error);
  }

  async function download(path: string) {
    await mutation.run(
      () => api.downloadAt(project.id, seq, path),
      (bytes) => {
        saveBytes(path.slice(path.lastIndexOf("/") + 1), bytes);
        return `Downloaded ${path} as of #${seq}.`;
      },
    );
  }

  async function revert(trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Revert ${project.name} to #${seq}?`,
        description: `A new ${unit} makes the files as they were at #${seq}. Nothing in the history is removed.`,
        confirmLabel: "Revert",
      },
      trigger,
    );
    if (!yes) return;
    await change(
      () => api.revert(project.id, seq, headSeq),
      (r) => (r.status === "committed" ? `Reverted to #${seq} as #${r.seq}.` : "Nothing changed."),
    );
  }

  /** Over the file as the newest version listed here has it, so a newer one is never undone unseen. */
  async function restoreOver(path: string): Promise<ApiResult<CommitResult>> {
    const now = await api.commitDetail(project.id, headSeq ?? seq);
    if (!now.ok) return now;
    const current = now.data.tree.find((f) => f.path === path);
    return api.restoreFile(project.id, seq, path, current?.sha256 ?? null);
  }

  async function restore(path: string, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Restore ${path} from #${seq}?`,
        description: `A new version makes this file as it was at #${seq}. Other files stay as they are, and nothing in the history is removed.`,
        confirmLabel: "Restore file",
      },
      trigger,
    );
    if (!yes) return;
    await change(
      () => restoreOver(path),
      (r) =>
        r.status === "nothing_to_commit"
          ? `${path} is already as it was at #${seq}.`
          : `Restored ${path} from #${seq}.`,
    );
  }

  return (
    <Section title={`${changeLabel(project)} #${seq}`} level={3}>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      <ResourceView state={state} label={`the ${unit}`}>
        {(detail) => (
          <CommitDetailView
            detail={detail}
            unit={unit}
            pending={mutation.pending}
            onRestore={canRestoreFile ? (path, trigger) => void restore(path, trigger) : undefined}
            onDownload={(path) => void download(path)}
          />
        )}
      </ResourceView>
      {canRevert && (
        <Button
          className="mt-2"
          disabled={mutation.pending}
          onClick={(e) => void revert(eventTrigger(e))}
        >
          Revert to #{seq}
        </Button>
      )}
      {confirmDialog}
    </Section>
  );
}

function CommitDetailView({
  detail,
  unit,
  pending,
  onDownload,
  onRestore,
}: {
  readonly detail: ProjectCommitDetail;
  readonly unit: "commit" | "version";
  readonly pending: boolean;
  onDownload(path: string): void;
  readonly onRestore: ((path: string, trigger: HTMLElement | null) => void) | undefined;
}) {
  return (
    <>
      <p className="m-0 mb-2 text-sm">{detail.commit.message}</p>
      {detail.diff.length === 0 ? (
        <p className="m-0 text-sm text-console-muted">No file changed in this {unit}.</p>
      ) : (
        <Table caption={`Changes in this ${unit}`}>
          <TableHead>
            <TableRow>
              <TableHeader>File</TableHeader>
              <TableHeader>Change</TableHeader>
              <TableHeader numeric>Size</TableHeader>
              <TableHeader>
                <span className="sr-only">Actions</span>
              </TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {detail.diff.map((d) => (
              <TableRow key={`${d.change}:${d.path}`}>
                <TableRowHeader className="break-all">{d.path}</TableRowHeader>
                <TableCell>{CHANGE_LABEL[d.change]}</TableCell>
                <TableCell numeric>{sizeOf(d)}</TableCell>
                <TableCell>
                  {d.change !== "deleted" && (
                    <Button size="sm" disabled={pending} onClick={() => onDownload(d.path)}>
                      Download<span className="sr-only"> {d.path}</span>
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <details className="mt-2 text-sm">
        <summary>
          All {detail.tree.length} files at this {unit}
        </summary>
        <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
          {detail.tree.map((f) => (
            <li key={f.path} className="flex flex-wrap items-center gap-2">
              <span className="break-all">{f.path}</span>
              <span className="text-console-muted">{formatBytes(f.sizeBytes)}</span>
              <Button size="sm" disabled={pending} onClick={() => onDownload(f.path)}>
                Download
                <span className="sr-only">
                  {" "}
                  {f.path} at this {unit}
                </span>
              </Button>
              {onRestore && (
                <Button
                  size="sm"
                  disabled={pending}
                  onClick={(e) => onRestore(f.path, eventTrigger(e))}
                >
                  Restore<span className="sr-only"> {f.path} from this version</span>
                </Button>
              )}
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}
