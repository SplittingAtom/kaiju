"use client";

/**
 * A workspace file's History (KOBE-877, html-iteration HI4/HI6/HI9): the versions its reviewed
 * changes kept, newest first, each with what made it ("You saved", "You committed the agent's
 * proposal" with its summary and a link to the conversation, "Before review"), when, and the size
 * change. Choose two to **Compare** them in the review's tabs (New version, Diffs, Old version; an
 * HTML version renders only in the server's sandboxed version frame, never `srcdoc`), or one to
 * **Restore** it: the server writes it as the file's newest version (origin `restore`); history
 * is never rewritten.
 */
import { FILE_VERSION_MAX_BYTES } from "@kaiju/protocol";
import { Suspense, useCallback, useEffect, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import type { FilesApi, FileVersionView } from "../../lib/files/api";
import { editorLanguage, sha256Hex } from "../../lib/files/editor";
import { describeFileError } from "../../lib/files/format";
import { fileName, hasVersionTabs, previewOf, versionFrameUrl } from "../../lib/files/preview";
import { compareOrder, sizeChangeText, versionOrigin, versionTime } from "../../lib/files/versions";
import { ErrorNotice } from "../admin/error-notice";
import { TOOL_BUTTON } from "./editor-toolbar";
import { ProposalTabs, VersionView, type VersionSource } from "./proposal-tabs";
import { CodeEditor, EditorFallback } from "./text-modes";

export interface FileHistoryProps {
  readonly path: string;
  readonly api: FilesApi;
  /** The active team, for an HTML version's frame; absent: no rendered tabs. */
  readonly teamId?: string | undefined;
  /** The version open in the editor (Restore's base); undefined when unknown. */
  readonly sha256: string | undefined;
  /** Unsaved changes: Restore waits until they are saved or discarded. */
  readonly dirty: boolean;
  /** A restore went through: the tab shows `text` at version `sha256`. */
  onRestored(text: string, sha256: string): void;
  onClose(): void;
  /** Opens a committed proposal's conversation; absent: no link. */
  readonly onOpenThread?: ((threadId: string) => void) | undefined;
}

type Listing =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: ApiError }
  | { readonly status: "ready"; readonly versions: readonly FileVersionView[] };

const decoder = new TextDecoder();

/** A version's text, or the error that stopped reading it. */
async function versionText(api: FilesApi, id: string): Promise<string | ApiError> {
  const res = await api.readVersion(id, FILE_VERSION_MAX_BYTES);
  if (!res.ok) return describeFileError(res.error);
  return decoder.decode(res.data.bytes);
}

function useVersions(api: FilesApi, path: string) {
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const load = useCallback(async () => {
    const res = await api.versions(path);
    setListing(
      res.ok
        ? { status: "ready", versions: res.data.versions }
        : { status: "error", error: describeFileError(res.error) },
    );
  }, [api, path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { listing, reload: load };
}

function VersionRow({
  version,
  selected,
  onToggle,
  onOpenThread,
}: {
  readonly version: FileVersionView;
  readonly selected: boolean;
  onToggle(): void;
  readonly onOpenThread?: ((threadId: string) => void) | undefined;
}) {
  const threadId = version.threadId;
  return (
    <li
      className="flex items-start gap-2 border-b py-1.5 text-sm"
      data-kaiju-file-version={version.version}
    >
      <input
        type="checkbox"
        className="mt-1"
        aria-label={`Version ${version.version}`}
        checked={selected}
        onChange={onToggle}
      />
      <div className="min-w-0 flex-1">
        <p className="m-0">
          <span className="font-medium">{versionOrigin(version)}</span>
          {version.summary !== null && <span className="break-words">: {version.summary}</span>}
        </p>
        <p className="text-muted-foreground m-0 text-xs">
          {`Version ${version.version} · ${versionTime(version.createdAt)} · ${sizeChangeText(version.sizeChange)}`}
          {threadId !== null && onOpenThread && (
            <>
              {" · "}
              <button type="button" className="underline" onClick={() => onOpenThread(threadId)}>
                Open the conversation
              </button>
            </>
          )}
        </p>
      </div>
    </li>
  );
}

/** Where a compared version renders: the version frame (HTML) or the safe Markdown renderer. */
function sourceOf(
  path: string,
  version: FileVersionView,
  text: string,
  teamId: string | undefined,
): VersionSource {
  if (previewOf(path).kind === "markdown") return { kind: "text", text };
  return teamId === undefined
    ? { kind: "note", note: "See Diffs." }
    : { kind: "frame", src: versionFrameUrl(version.id, teamId) };
}

function CompareVersions({
  path,
  api,
  teamId,
  newer,
  older,
  onBack,
}: {
  readonly path: string;
  readonly api: FilesApi;
  readonly teamId: string | undefined;
  readonly newer: FileVersionView;
  readonly older: FileVersionView;
  onBack(): void;
}) {
  const [texts, setTexts] = useState<
    { readonly newer: string; readonly older: string } | ApiError | null
  >(null);
  useEffect(() => {
    let current = true;
    void Promise.all([versionText(api, newer.id), versionText(api, older.id)]).then(([n, o]) => {
      if (!current) return;
      if (typeof n !== "string") setTexts(n);
      else if (typeof o !== "string") setTexts(o);
      else setTexts({ newer: n, older: o });
    });
    return () => {
      current = false;
    };
  }, [api, newer.id, older.id]);
  const name = fileName(path);
  const back = (
    <button type="button" className={TOOL_BUTTON} onClick={onBack}>
      Back to History
    </button>
  );
  const heading = `Version ${newer.version} compared with version ${older.version}`;
  if (texts === null) return <p role="status">Loading the versions…</p>;
  if ("status" in texts) {
    return (
      <>
        <ErrorNotice error={texts} />
        <span>{back}</span>
      </>
    );
  }
  const diff = (
    <Suspense fallback={<EditorFallback />}>
      <CodeEditor
        value={texts.newer}
        original={texts.older}
        readOnly
        language={editorLanguage(previewOf(path))}
        label={`Changes from version ${older.version} to version ${newer.version} of ${name}`}
      />
    </Suspense>
  );
  return (
    <section aria-label={heading} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <p className="m-0 text-sm font-medium">{heading}</p>
      {hasVersionTabs(path) ? (
        <ProposalTabs
          name={name}
          actions={back}
          newVersion={
            <VersionView
              source={sourceOf(path, newer, texts.newer, teamId)}
              path={path}
              title={`Version ${newer.version} of ${name}`}
            />
          }
          diffs={diff}
          oldVersion={
            <VersionView
              source={sourceOf(path, older, texts.older, teamId)}
              path={path}
              title={`Version ${older.version} of ${name}`}
            />
          }
        />
      ) : (
        <>
          <span className="flex gap-1">{back}</span>
          {diff}
        </>
      )}
    </section>
  );
}

export function FileHistory(props: FileHistoryProps) {
  const { path, api } = props;
  const { listing, reload } = useVersions(api, path);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [comparing, setComparing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const name = fileName(path);
  const versions = listing.status === "ready" ? listing.versions : [];
  const picked = chosen.flatMap((id) => versions.filter((v) => v.id === id));
  // The two most recently ticked stay ticked.
  const toggle = (id: string) =>
    setChosen((was) => (was.includes(id) ? was.filter((x) => x !== id) : [...was, id].slice(-2)));

  if (comparing && picked.length === 2) {
    const [a, b] = picked as [FileVersionView, FileVersionView];
    const { newer, older } = compareOrder(a, b);
    return (
      <CompareVersions
        path={path}
        api={api}
        teamId={props.teamId}
        newer={newer}
        older={older}
        onBack={() => setComparing(false)}
      />
    );
  }

  const restore = async (version: FileVersionView) => {
    setRestoring(true);
    setNotice(null);
    setError(null);
    const text = await versionText(api, version.id);
    if (typeof text !== "string") {
      setRestoring(false);
      return setError(text);
    }
    const res = await api.restoreVersion(version.id, props.sha256 ?? "");
    setRestoring(false);
    if (!res.ok) {
      return res.error.code === "version_conflict"
        ? setNotice(
            `${name} changed since you opened it, so nothing was restored. Reload it first.`,
          )
        : setError(describeFileError(res.error));
    }
    setChosen([]);
    setNotice(`Restored version ${version.version} as the newest version.`);
    props.onRestored(text, res.data.sha256 ?? (await sha256Hex(new TextEncoder().encode(text))));
    void reload();
  };
  const one = picked.length === 1 ? picked[0] : undefined;
  const restoreReason = props.dirty
    ? "Save or discard your unsaved changes first."
    : one === undefined
      ? "Choose one version to restore."
      : undefined;

  return (
    <section
      aria-label={`History of ${name}`}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
      data-kaiju-file-history={path}
    >
      <div role="toolbar" aria-label="History" className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          className={TOOL_BUTTON}
          disabled={picked.length !== 2}
          title={picked.length !== 2 ? "Choose two versions to compare." : undefined}
          onClick={() => setComparing(true)}
        >
          Compare
        </button>
        <button
          type="button"
          className={TOOL_BUTTON}
          disabled={restoreReason !== undefined || restoring}
          title={restoreReason}
          onClick={() => one && void restore(one)}
        >
          {restoring ? "Restoring…" : "Restore"}
        </button>
        <button type="button" className={`${TOOL_BUTTON} ms-auto`} onClick={props.onClose}>
          Close History
        </button>
      </div>
      <p role="status" className="text-muted-foreground m-0 text-xs empty:hidden">
        {notice ?? ""}
      </p>
      {error && <ErrorNotice error={error} />}
      {listing.status === "loading" && <p role="status">Loading the history…</p>}
      {listing.status === "error" && <ErrorNotice error={listing.error} />}
      {listing.status === "ready" && versions.length === 0 && (
        <p className="text-muted-foreground text-sm">
          No versions yet. A version is kept each time you save this file, commit an agent&apos;s
          proposal to it, or restore a version.
        </p>
      )}
      {versions.length > 0 && (
        <ol
          aria-label={`Versions of ${name}`}
          className="m-0 min-h-0 flex-1 list-none overflow-auto p-0"
        >
          {versions.map((v) => (
            <VersionRow
              key={v.id}
              version={v}
              selected={chosen.includes(v.id)}
              onToggle={() => toggle(v.id)}
              onOpenThread={props.onOpenThread}
            />
          ))}
        </ol>
      )}
    </section>
  );
}
