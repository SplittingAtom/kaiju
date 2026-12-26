import { useSyncExternalStore } from "react";
import { sandboxPathOf } from "@kaiju/protocol";
import type { ArtifactSummaryView } from "../../lib/chat/artifacts";
import { canvasTabKind } from "../../lib/chat/canvas-tab-kind";
import type { EditDraftStore } from "../../lib/files/editor-state";
import { filePathOfTab } from "../../lib/files/preview";
import { noteIdOfTab } from "../../lib/memory/note-tabs";
import type { CanvasTabView } from "./canvas-tab-strip";

/**
 * What each canvas tab card shows (KOBE-1132): its kind's icon (CT-3, an artifact's from the
 * thread's list), the full path as its tooltip, the unsaved dot (CT-4; a file's draft is keyed by
 * its path, a memory note's by its tab id, KOBE-1055) and Copy path for a file (CT-6).
 */
export function useCanvasTabViews(
  tabs: readonly { readonly id: string; readonly title: string }[],
  artifacts: readonly ArtifactSummaryView[] | null | undefined,
  drafts: EditDraftStore,
): CanvasTabView[] {
  const unsaved = useSyncExternalStore(drafts.subscribe, drafts.snapshot, drafts.snapshot);
  const kinds = new Map(artifacts?.map((a) => [a.id, a.kind]));
  return tabs.map(({ id, title }) => {
    const path = filePathOfTab(id);
    const draftKey = path ?? (noteIdOfTab(id) !== null ? id : null);
    return {
      id,
      title,
      kind: canvasTabKind(id, kinds.get(id)),
      tooltip: path ?? title,
      dirty: draftKey !== null && unsaved.has(draftKey),
      copy: path === null ? undefined : { label: "Copy path", text: sandboxPathOf(path) },
    };
  });
}
