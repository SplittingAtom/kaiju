"use client";

import { useState } from "react";
import {
  getSkillFile,
  type FileContent,
  type ReviewFile,
} from "../../../lib/admin/api/site/connector-skills";
import { Badge, Button } from "../../ui/console";
import { SourceDiff } from "./source-diff";

/**
 * A connector skill's files in its review (KOBE-1018, MS-C §6 step 3): each file with its size and
 * SHA-256; a text file shown as escaped text, and for a changed skill as a line diff against the
 * approved version; a binary by type and size only. Contents come from Kaiju's stored copy as
 * JSON text, never from the connector and never rendered.
 */
const kib = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`);

type Change = "added" | "changed" | "same" | "removed";

interface Row {
  readonly path: string;
  readonly now?: ReviewFile;
  readonly before?: ReviewFile;
  readonly change: Change | null;
}

/** The reviewed files next to the approved version's (null: a new skill, nothing to compare). */
export function fileRows(
  files: readonly ReviewFile[],
  approved: readonly ReviewFile[] | null,
): Row[] {
  if (approved === null) return files.map((f) => ({ path: f.path, now: f, change: null }));
  const before = new Map(approved.map((f) => [f.path, f]));
  const rows: Row[] = files.map((f) => {
    const old = before.get(f.path);
    const change: Change = !old ? "added" : old.sha256 === f.sha256 ? "same" : "changed";
    return { path: f.path, now: f, ...(old ? { before: old } : {}), change };
  });
  const paths = new Set(files.map((f) => f.path));
  for (const f of approved)
    if (!paths.has(f.path)) rows.push({ path: f.path, before: f, change: "removed" });
  return rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const CHANGE_TEXT: Readonly<Record<Change, string>> = {
  added: "New",
  changed: "Changed",
  same: "Unchanged",
  removed: "Removed",
};

const textOf = (f: FileContent | null | undefined) => (f && "text" in f ? f.text : "");

function FileView({
  connectorId,
  skillId,
  row,
}: {
  readonly connectorId: string;
  readonly skillId: string;
  readonly row: Row;
}) {
  const [shown, setShown] = useState<{ now?: FileContent; before?: FileContent } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const file = row.now ?? row.before;
  if (!file) return null;

  async function show() {
    const [now, before] = await Promise.all([
      row.now ? getSkillFile(connectorId, skillId, row.path, "review") : null,
      row.before && row.change !== "same"
        ? getSkillFile(connectorId, skillId, row.path, "approved")
        : null,
    ]);
    const failed = [now, before].find((r) => r !== null && !r.ok);
    if (failed && !failed.ok) {
      setError(failed.error.message);
      return;
    }
    setShown({
      ...(now?.ok ? { now: now.data } : {}),
      ...(before?.ok ? { before: before.data } : {}),
    });
  }

  const binary = !file.text;
  const truncated = [shown?.now, shown?.before].some(
    (f) => f !== undefined && "text" in f && f.truncated,
  );
  const label = row.change === "changed" ? "Show changes" : "Show";
  return (
    <li aria-label={row.path} className="grid gap-1 border-b border-console-border py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <code className="break-all">{row.path}</code>
        {row.change !== null ? <Badge>{CHANGE_TEXT[row.change]}</Badge> : null}
        <span className="text-console-muted">
          {kib(file.size)}
          {binary ? ` · binary${file.mimeType ? ` (${file.mimeType})` : ""}` : ""}
        </span>
        <span className="break-all text-console-muted">
          SHA-256 <code>{file.sha256.slice(0, 12)}…</code>
        </span>
        {!binary && shown === null ? (
          <Button size="sm" onClick={() => void show()}>
            {label}
            <span className="sr-only"> {row.path}</span>
          </Button>
        ) : null}
      </div>
      {error ? <p className="m-0 text-console-danger">{error}</p> : null}
      {truncated ? <p className="m-0 text-console-muted">Only the first 2 MiB are shown.</p> : null}
      {shown !== null ? (
        row.change === null || row.change === "same" || row.change === "added" ? (
          <pre className="m-0 max-h-96 overflow-auto rounded-md border border-console-border bg-console-panel p-2 text-xs break-all whitespace-pre-wrap">
            {textOf(shown.now)}
          </pre>
        ) : (
          <SourceDiff uri={row.path} approved={textOf(shown.before)} live={textOf(shown.now)} />
        )
      ) : null}
    </li>
  );
}

export function SkillFiles({
  connectorId,
  skillId,
  files,
  approvedFiles,
}: {
  readonly connectorId: string;
  readonly skillId: string;
  readonly files: readonly ReviewFile[];
  readonly approvedFiles: readonly ReviewFile[] | null;
}) {
  const rows = fileRows(files, approvedFiles);
  return (
    <ul aria-label="Files" className="m-0 list-none p-0">
      {rows.map((r) => (
        <FileView key={r.path} connectorId={connectorId} skillId={skillId} row={r} />
      ))}
    </ul>
  );
}
