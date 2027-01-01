"use client";

/**
 * Compare two commits of a project (KOBE-878, html-iteration HI9): the files that differ between
 * them, then one file's two versions in the same tabs as a proposal review (New version, Diffs,
 * Old version). HTML renders only in the server's commit frame route (sandboxed, opaque origin,
 * never `srcdoc`); Markdown renders with the safe renderer; other text files get Diffs alone.
 * Nothing here changes the project.
 */
import { Suspense, useEffect, useRef, useState } from "react";
import { editorLanguage } from "../../lib/files/editor";
import { hasVersionTabs, previewOf } from "../../lib/files/preview";
import type { Project } from "../../lib/projects/api";
import {
  projectCommitFrameUrl,
  treeChanges,
  type ProjectCommitsApi,
  type ProjectTreeEntry,
  type TreeChange,
} from "../../lib/projects/commits-api";
import { useTeamAccess } from "../admin/console-context";
import { ResourceView } from "../admin/parts";
import { useResource } from "../admin/use-resource";
import { ProposalTabs, VersionView, type VersionSource } from "../files/proposal-tabs";
import { CodeEditor, EditorFallback } from "../files/text-modes";
import {
  Button,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
} from "../ui/console";
import { savesDirectly } from "../../lib/projects/workspace";
import { useCommitsApi } from "./use-projects";

const CHANGE_LABEL: Readonly<Record<TreeChange, string>> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
};

/** The largest file compared (the frame's cap). */
const COMPARE_MAX_BYTES = 1024 * 1024;

export function CommitCompare({
  project,
  seqs,
  onClose,
}: {
  readonly project: Project;
  /** The two commits, in either order. */
  readonly seqs: readonly [number, number];
  onClose(): void;
}) {
  const api = useCommitsApi();
  const word = savesDirectly(project) ? "version" : "commit";
  const older = Math.min(...seqs);
  const newer = Math.max(...seqs);
  const { state } = useResource(async () => {
    const [a, b] = await Promise.all([
      api.commitDetail(project.id, older),
      api.commitDetail(project.id, newer),
    ]);
    if (!a.ok) return a;
    if (!b.ok) return b;
    return { ...b, data: { older: a.data.tree, newer: b.data.tree } };
  });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Section title={`Compare #${older} with #${newer}`} level={3}>
      <Button size="sm" onClick={onClose}>
        Close Compare
      </Button>
      <ResourceView state={state} label={`the ${word}s`}>
        {(trees) => {
          const changes = treeChanges(trees.older, trees.newer);
          if (changes.length === 0) {
            return <p className="m-0 text-sm">The files are the same in both {word}s.</p>;
          }
          return (
            <>
              <Table caption={`Files that differ between #${older} and #${newer}`}>
                <TableHead>
                  <TableRow>
                    <TableHeader>File</TableHeader>
                    <TableHeader>Change</TableHeader>
                    <TableHeader>
                      <span className="sr-only">Actions</span>
                    </TableHeader>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {changes.map((c) => (
                    <TableRow key={c.path}>
                      <TableRowHeader className="break-all">{c.path}</TableRowHeader>
                      <TableCell>{CHANGE_LABEL[c.change]}</TableCell>
                      <TableCell>
                        <Button size="sm" onClick={() => setOpen(c.path)}>
                          Compare<span className="sr-only"> {c.path}</span>
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {open !== null && (
                <FileCompare
                  key={open}
                  api={api}
                  project={project}
                  path={open}
                  newer={{ seq: newer, entry: trees.newer.find((e) => e.path === open) }}
                  older={{ seq: older, entry: trees.older.find((e) => e.path === open) }}
                />
              )}
            </>
          );
        }}
      </ResourceView>
    </Section>
  );
}

interface Side {
  readonly seq: number;
  /** The file in that commit's tree; undefined when it is not there. */
  readonly entry: ProjectTreeEntry | undefined;
}

type Text =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "note"; readonly note: string };

const decoder = new TextDecoder("utf-8", { fatal: true });

async function readSide(
  api: ProjectCommitsApi,
  projectId: string,
  path: string,
  side: Side,
): Promise<Text> {
  if (side.entry === undefined) return { kind: "note", note: `Not in #${side.seq}.` };
  if (side.entry.sizeBytes > COMPARE_MAX_BYTES) {
    return { kind: "note", note: `Too large to compare in #${side.seq}.` };
  }
  const res = await api.downloadAt(projectId, side.seq, path);
  if (!res.ok) return { kind: "note", note: res.error.message };
  try {
    return { kind: "text", text: decoder.decode(res.data) };
  } catch {
    return { kind: "note", note: `Not a text file in #${side.seq}.` };
  }
}

function FileCompare({
  api,
  project,
  path,
  newer,
  older,
}: {
  readonly api: ProjectCommitsApi;
  readonly project: Project;
  readonly path: string;
  readonly newer: Side;
  readonly older: Side;
}) {
  const teamId = useTeamAccess().team.id;
  const [texts, setTexts] = useState<{ readonly newer: Text; readonly older: Text } | null>(null);
  // The sides are rebuilt on every render of the list; read again only when what they name changes.
  const sides = useRef({ newer, older });
  sides.current = { newer, older };
  const which = `${newer.seq}:${newer.entry?.sha256 ?? ""}:${older.seq}:${older.entry?.sha256 ?? ""}`;
  useEffect(() => {
    let current = true;
    const { newer: n, older: o } = sides.current;
    void Promise.all([readSide(api, project.id, path, n), readSide(api, project.id, path, o)]).then(
      ([a, b]) => {
        if (current) setTexts({ newer: a, older: b });
      },
    );
    return () => {
      current = false;
    };
  }, [api, project.id, path, which]);
  const heading = `${path}: #${newer.seq} compared with #${older.seq}`;
  if (texts === null) return <p role="status">Loading both files…</p>;
  const html = previewOf(path).kind === "html";
  const source = (side: Side, text: Text): VersionSource =>
    side.entry === undefined || text.kind === "note"
      ? { kind: "note", note: text.kind === "note" ? text.note : `Not in #${side.seq}.` }
      : html
        ? { kind: "frame", src: projectCommitFrameUrl(project.id, side.seq, path, teamId) }
        : { kind: "text", text: text.text };
  const textOf = (t: Text) => (t.kind === "text" ? t.text : "");
  const notes = [texts.newer, texts.older].flatMap((t) => (t.kind === "note" ? [t.note] : []));
  const diff = (
    <>
      {notes.map((note) => (
        <p key={note} role="note" className="m-0 text-sm text-console-muted">
          {note}
        </p>
      ))}
      <Suspense fallback={<EditorFallback />}>
        <CodeEditor
          value={textOf(texts.newer)}
          original={textOf(texts.older)}
          readOnly
          language={editorLanguage(previewOf(path))}
          label={`Changes to ${path} from #${older.seq} to #${newer.seq}`}
        />
      </Suspense>
    </>
  );
  return (
    <section aria-label={heading} className="mt-2 flex min-h-96 min-w-0 flex-col gap-2">
      <p className="m-0 text-sm font-medium">{heading}</p>
      {hasVersionTabs(path) ? (
        <ProposalTabs
          name={path}
          actions={null}
          newVersion={
            <VersionView
              source={source(newer, texts.newer)}
              path={path}
              title={`${path} at #${newer.seq}`}
            />
          }
          diffs={diff}
          oldVersion={
            <VersionView
              source={source(older, texts.older)}
              path={path}
              title={`${path} at #${older.seq}`}
            />
          }
        />
      ) : (
        diff
      )}
    </section>
  );
}
