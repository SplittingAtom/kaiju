"use client";

import { useEffect, useState } from "react";
import type { ApiResult } from "../../lib/api/client";
import type { FolderPreview } from "../../lib/projects/api";

export type PreviewState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string; readonly retry: () => void }
  | { readonly status: "ready"; readonly preview: FolderPreview };

/**
 * What a My files folder holds, hidden files too, asked from the server: the tree knows only the
 * folders that were opened (KOBE-1205).
 */
export function useFolderPreview(
  api: { previewFolder(path: string): Promise<ApiResult<FolderPreview>> },
  path: string | undefined,
): PreviewState {
  const [attempt, setAttempt] = useState(0);
  const key = `${attempt}:${path ?? ""}`;
  const [answer, setAnswer] = useState<{ key: string; res: ApiResult<FolderPreview> } | null>(null);
  useEffect(() => {
    if (path === undefined) return;
    let current = true;
    void api.previewFolder(path).then((res) => {
      if (current) setAnswer({ key, res });
    });
    return () => {
      current = false;
    };
  }, [api, path, key]);
  if (answer?.key !== key) return { status: "loading" };
  return answer.res.ok
    ? { status: "ready", preview: answer.res.data }
    : {
        status: "error",
        message: answer.res.error.message,
        retry: () => setAttempt((n) => n + 1),
      };
}

/** Says how many files move and names the hidden ones, which can hold passwords or keys. */
export function WhatMoves({ state }: { readonly state: PreviewState }) {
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
      <p className="m-0">
        {files === 1 ? "1 file moves." : `${files.toLocaleString("en-US")} files move.`}
      </p>
      {count > 0 && (
        <p className="text-foreground m-0 break-words">
          Hidden files and folders go along too, and can hold passwords or keys: {hidden.join(", ")}
          {more > 0 ? ` and ${more} more` : ""}.
        </p>
      )}
    </div>
  );
}
