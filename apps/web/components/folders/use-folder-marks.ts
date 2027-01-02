"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FolderMarks } from "../../lib/folders/changes";
import type { FoldersApi } from "../../lib/folders/api";
import type { Project } from "../../lib/projects/api";

const NONE: FolderMarks = new Map();

/**
 * The marks of the folders that are open in the rail (KOBE-1207). The folder list says which have
 * any, so only those are asked for, once per list: a folder open since the last visit to the page,
 * or a change meanwhile, reads the marks. Only {@link open}, the member's own doing, records a visit.
 */
export function useFolderMarks(
  api: FoldersApi | undefined,
  /** The live folders whose rows are open. */
  shown: readonly Project[],
) {
  const [marks, setMarks] = useState<ReadonlyMap<string, FolderMarks>>(new Map());
  /** The list's entry each folder's marks were read for, and its latest request. */
  const asked = useRef(new Map<string, { readonly folder: Project }>());

  const read = useCallback(
    (folder: Project, how: "changes" | "opened") => {
      const request = { folder };
      asked.current.set(folder.id, request);
      void api?.[how](folder.id).then((res) => {
        // Marks that can't be read leave the last ones: nothing else depends on them.
        if (!res.ok || asked.current.get(folder.id) !== request) return;
        setMarks((was) => new Map(was).set(folder.id, res.data));
      });
    },
    [api],
  );

  useEffect(() => {
    for (const folder of shown) {
      if (asked.current.get(folder.id)?.folder === folder) continue;
      if (folder.changedFiles !== undefined) {
        read(folder, "changes");
        continue;
      }
      asked.current.set(folder.id, { folder });
      setMarks((was) => (was.has(folder.id) ? new Map(was).set(folder.id, NONE) : was));
    }
  }, [shown, read]);

  return {
    marksOf: (folderId: string): FolderMarks => marks.get(folderId) ?? NONE,
    /** The member opens the folder, or one of its files. */
    open: (folder: Project) => read(folder, "opened"),
  };
}
