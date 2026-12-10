import { MEMORY_INDEX_FILE, MEMORY_INDEX_MAX_LINES, type MemoryScope } from "@kaiju/protocol";
import type { KaijuTx } from "@kaiju/db";
import type { BlobStore } from "../../retention/blobs.js";
import { indexOf, readIndexDoc } from "../agent.js";
import type { MemoryTarget } from "../store.js";
import type { PreviewNotes, PreviewNotesFile } from "./types.js";

/**
 * The Notes part of the preview (MW-D3): which `MEMORY.md` files a run sends, as `buildRunMemory`
 * reads them (`readIndexDoc`, the same 200-line cut), and the other note files, listed as
 * available to `recall`. Personal notes only for the viewer's own view (`personalOwner`); project
 * notes only when the caller found that the viewer (and the member viewed) may read the project.
 */
export interface NotesInput {
  readonly teamId: string;
  /** The agent gets Notes (`all`, `notes_only`). */
  readonly enabled: boolean;
  /** The Workspace/Site Notes switches per scope (`readSwitches(...).effective`). */
  readonly switches: Readonly<Record<MemoryScope, boolean>>;
  /** The viewer, in their own view; null in a shared view (personal notes are not read). */
  readonly personalOwner: string | null;
  /** The project whose notes may be read, or null. */
  readonly projectId: string | null;
  /** The project's notes would not reach this member's run (no access), though readable here. */
  readonly projectWithheld?: string;
}

const lineCount = (raw: string) => (raw === "" ? 0 : raw.split("\n").length);

async function fileOf(
  tx: KaijuTx,
  blobs: BlobStore | undefined,
  teamId: string,
  target: MemoryTarget,
  why: string | undefined,
): Promise<{ file: PreviewNotesFile; topics: string[] }> {
  const { docs, doc, raw } = await readIndexDoc(tx, blobs, teamId, target);
  const topics = docs.map((d) => d.path).filter((p) => p !== MEMORY_INDEX_FILE);
  const text = doc && raw !== null ? raw : "";
  const cut = indexOf(text);
  const lines = lineCount(text);
  return {
    file: {
      scope: target.scope,
      path: MEMORY_INDEX_FILE,
      sent: why === undefined,
      ...(why === undefined ? {} : { reason: why }),
      version: doc && raw !== null ? doc.currentVersion : 0,
      lines,
      cutAfterLine: cut.truncated ? MEMORY_INDEX_MAX_LINES : null,
      content: cut.content,
    },
    topics,
  };
}

const OFF_BY_AGENT = "The agent's Memory setting is Off: it gets no notes.";

export async function previewNotes(
  tx: KaijuTx,
  blobs: BlobStore | undefined,
  input: NotesInput,
): Promise<PreviewNotes> {
  const targets: { target: MemoryTarget; why: string | undefined }[] = [];
  if (input.personalOwner !== null) {
    const why = !input.enabled
      ? OFF_BY_AGENT
      : input.switches.user
        ? undefined
        : "Personal notes are switched off.";
    targets.push({ target: { scope: "user", ownerUserId: input.personalOwner }, why });
  }
  if (input.projectId !== null) {
    const why = !input.enabled
      ? OFF_BY_AGENT
      : !input.switches.project
        ? "Project notes are switched off."
        : input.projectWithheld;
    targets.push({ target: { scope: "project", projectId: input.projectId }, why });
  }
  const files: PreviewNotesFile[] = [];
  const topics: { scope: MemoryScope; path: string }[] = [];
  for (const { target, why } of targets) {
    const read = await fileOf(tx, blobs, input.teamId, target, why);
    files.push(read.file);
    topics.push(...read.topics.map((path) => ({ scope: target.scope, path })));
  }
  return { enabled: input.enabled, files, topics: input.enabled ? topics : [] };
}
