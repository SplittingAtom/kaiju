"use client";

import { useEffect, useMemo, useState } from "react";
import type { ApiResult } from "../../lib/api/client";
import type { FolderPreview } from "../../lib/projects/api";

export type PreviewState<T = FolderPreview> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string; readonly retry: () => void }
  | { readonly status: "ready"; readonly preview: T; readonly reload: () => void };

/** `read`'s answer for what `what` names; `read` must be stable while `what` stays the same. */
export function usePreview<T>(
  read: (() => Promise<ApiResult<T>>) | undefined,
  what: string,
): PreviewState<T> {
  const [attempt, setAttempt] = useState(0);
  const key = `${attempt}:${what}`;
  const [answer, setAnswer] = useState<{ key: string; res: ApiResult<T> } | null>(null);
  useEffect(() => {
    if (read === undefined) return;
    let current = true;
    void read().then((res) => {
      if (current) setAnswer({ key, res });
    });
    return () => {
      current = false;
    };
  }, [read, key]);
  if (answer?.key !== key) return { status: "loading" };
  const again = () => setAttempt((n) => n + 1);
  return answer.res.ok
    ? { status: "ready", preview: answer.res.data, reload: again }
    : { status: "error", message: answer.res.error.message, retry: again };
}

/**
 * What a My files folder holds, hidden files too, asked from the server: the tree knows only the
 * folders that were opened (KOBE-1205).
 */
export function useFolderPreview(
  api: { previewFolder(path: string): Promise<ApiResult<FolderPreview>> },
  path: string | undefined,
): PreviewState {
  const read = useMemo(
    () => (path === undefined ? undefined : () => api.previewFolder(path)),
    [api, path],
  );
  return usePreview(read, path ?? "");
}

/**
 * The hash of the files the member was told of, for the request that shares them; when the server
 * says the files are others by now (409 `files_changed`), the preview is read again.
 */
export async function asTold<T>(
  state: PreviewState,
  send: (filesSha256: string) => Promise<ApiResult<T>>,
): Promise<ApiResult<T>> {
  const res = await send(state.status === "ready" ? state.preview.filesSha256 : "");
  if (!res.ok && res.error.code === "files_changed" && state.status === "ready") state.reload();
  return res;
}

const filesMove = (files: number) =>
  files === 1 ? "1 file moves." : `${files.toLocaleString("en-US")} files move.`;

/** Says how many files move and names the hidden ones, which can hold passwords or keys. */
export function WhatMoves({
  state,
  count: counted = filesMove,
}: {
  readonly state: PreviewState<Pick<FolderPreview, "files" | "hidden" | "hiddenCount">>;
  readonly count?: (files: number) => string;
}) {
  if (state.status === "error") {
    return (
      <p role="alert" className="text-destructive m-0">
        {state.message}{" "}
        <button type="button" className="underline" onClick={state.retry}>
          Try again
        </button>
      </p>
    );
  }
  if (state.status === "loading") {
    return (
      <p role="status" className="m-0">
        Looking at the folder&apos;s files…
      </p>
    );
  }
  const { files, hidden, hiddenCount: count } = state.preview;
  const more = count - hidden.length;
  return (
    <div role="status" className="flex flex-col gap-1">
      <p className="m-0">{counted(files)}</p>
      {count > 0 && (
        <p className="text-foreground m-0 break-words">
          Hidden files and folders go along too, and can hold passwords or keys: {hidden.join(", ")}
          {more > 0 ? ` and ${more} more` : ""}.
        </p>
      )}
    </div>
  );
}
