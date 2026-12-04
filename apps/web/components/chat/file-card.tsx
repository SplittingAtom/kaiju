"use client";

/**
 * The download card for `file.shared` (KOBE-152): name, size, type and a Download button. The
 * bytes come from `GET /v1/files/:id/content` (KOBE-150), which only the thread's readers get; a
 * refused scan or a missing object shows as a plain message, never as a broken link.
 *
 * A share that names its source (KOBE-875, HI3) says "Shared copy of <path> from <time>". For the
 * thread's owner (whose workspace the path is in) the card compares the file now with the shared
 * version: when it changed, it says so and offers **Share the current version**, which asks the
 * agent to call `share_file` again, so the share goes through the same policy and approval.
 */
import { useContext, useEffect, useState } from "react";
import { DownloadIcon, FileIcon } from "lucide-react";
import type { KaijuEventPayload } from "@kaiju/protocol";
import type { ApiError } from "../../lib/api/client";
import { formatBytes } from "../../lib/files/format";
import { saveBytes } from "../../lib/files/save";
import {
  shareCurrentVersionText,
  sharedCopyStatus,
  type SharedCopyStatus,
} from "../../lib/files/shared-copy";
import { ChatSessionContext, useKaijuExtras } from "./kaiju-runtime";
import styles from "./chat.module.css";

type SharedSource = NonNullable<KaijuEventPayload<"file.shared">["source"]>;

/** The words for a failed download; 404 covers a rejected scan and a thread you cannot read. */
export function describeDownloadError(error: ApiError): string {
  if (error.status === 404) return "This file is no longer available.";
  if (error.status === 503) return "The file store is unavailable right now. Try again shortly.";
  if (error.status === 0) return "Could not reach the server. Check your connection and try again.";
  return "The download failed. Try again.";
}

export function FileCard({ file }: { readonly file: KaijuEventPayload<"file.shared"> }) {
  const api = useContext(ChatSessionContext)?.api;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = async () => {
    if (!api) return;
    setBusy(true);
    setError(null);
    const res = await api.downloadSharedFile(file.file_id);
    setBusy(false);
    if (!res.ok) return setError(describeDownloadError(res.error));
    saveBytes(file.name, res.data);
  };

  return (
    <div className={`${styles.fileCard} kaiju-panel`}>
      <FileIcon aria-hidden className="size-4" />
      <div className={styles.fileInfo}>
        <span className={styles.fileName}>{file.name}</span>
        <span className={styles.fileMeta}>
          {formatBytes(file.size)}
          {file.mime_type ? ` · ${file.mime_type}` : ""}
        </span>
        {file.description && <span className={styles.fileMeta}>{file.description}</span>}
        {file.source && <SourceLine source={file.source} />}
        {error && (
          <span role="alert" className={styles.errorText}>
            {error}
          </span>
        )}
      </div>
      <button
        type="button"
        className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs"
        aria-label={`Download ${file.name}`}
        disabled={busy || !api}
        onClick={() => void download()}
      >
        <DownloadIcon aria-hidden className="size-3" />
        {busy ? "Downloading…" : "Download"}
      </button>
    </div>
  );
}

function sharedAt(iso: string): string {
  const when = new Date(iso);
  return Number.isNaN(when.getTime())
    ? iso
    : when.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** The owner's file compared with the shared version once per card; undefined for anyone else. */
function useSharedCopyStatus(source: SharedSource): SharedCopyStatus | undefined {
  const files = useContext(ChatSessionContext)?.files;
  const extras = useKaijuExtras();
  const owner = extras?.state.summary != null && extras.state.summary.readOnly !== true;
  const [status, setStatus] = useState<SharedCopyStatus | undefined>(undefined);
  const { path, sha256 } = source;
  useEffect(() => {
    if (!files || !owner) return undefined;
    const abort = new AbortController();
    void sharedCopyStatus(files, { path, sha256 }, abort.signal).then((s) => {
      if (!abort.signal.aborted) setStatus(s);
    });
    return () => abort.abort();
  }, [files, owner, path, sha256]);
  return owner ? status : undefined;
}

function SourceLine({ source }: { readonly source: SharedSource }) {
  const controller = useKaijuExtras()?.controller ?? null;
  const status = useSharedCopyStatus(source);
  const [asked, setAsked] = useState(false);
  const share = async () => {
    if (!controller) return;
    setAsked(true);
    if (!(await controller.send(shareCurrentVersionText(source.path)))) setAsked(false);
  };
  return (
    <>
      <span className={styles.fileMeta}>
        Shared copy of {source.path} from {sharedAt(source.shared_at)}
      </span>
      {status === "changed" && (
        <span className={styles.fileMeta}>
          The file has changed since this was shared.{" "}
          <button
            type="button"
            className="underline"
            disabled={asked || !controller}
            onClick={() => void share()}
          >
            Share the current version
          </button>
        </span>
      )}
      {status === "gone" && (
        <span className={styles.fileMeta}>The file has been moved or deleted since.</span>
      )}
    </>
  );
}
