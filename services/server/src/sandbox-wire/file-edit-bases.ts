import type { KaijuTx } from "@kaiju/db";
import type { BlobStore } from "../retention/blobs.js";
import {
  findStoredBase,
  readStoredBase,
  type ProposalBaseRef,
} from "../workspace-files/proposal-base.js";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";

/** The largest base an edit-list proposal applies to (as the proposal frame's cap). */
export const FILE_EDIT_BASE_MAX_BYTES = 1024 * 1024;

// ignoreBOM keeps a leading byte-order mark in the text, so edits never drop it from the file.
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export type BaseText =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * KOBE-879 (html-iteration HI11): the text of a `propose_file_edit` base version, which an
 * edit-list proposal applies its edits to: the synced copy (workspace store, bound once it
 * exists, like `notebookFiles`) or the project's own object, checked against its SHA-256, at most
 * {@link FILE_EDIT_BASE_MAX_BYTES}, UTF-8 without NUL.
 */
export interface FileEditBases {
  use(sync: WorkspaceSync): void;
  readText(tx: KaijuTx, owner: WorkspaceOwner, base: ProposalBaseRef): Promise<BaseText>;
}

const UNAVAILABLE: BaseText = {
  ok: false,
  code: "storage_failed",
  message: "The file's current content could not be read; send the whole content instead.",
};

export function createFileEditBases(blobs: BlobStore | undefined): FileEditBases {
  let sync: WorkspaceSync | undefined;
  return {
    use(store) {
      sync = store;
    },
    async readText(tx, owner, base) {
      const stored = await findStoredBase(tx, { blobs, sync }, owner, base);
      if (typeof stored === "string") return UNAVAILABLE;
      const bytes = await readStoredBase(stored, base.base_sha256, FILE_EDIT_BASE_MAX_BYTES);
      if (bytes === "unavailable") return UNAVAILABLE;
      if (bytes === "too_large") {
        return {
          ok: false,
          code: "too_large",
          message: "The file is too large to edit by proposal.",
        };
      }
      let text: string;
      try {
        text = DECODER.decode(bytes);
      } catch {
        text = "\u0000";
      }
      if (text.includes("\u0000")) {
        return {
          ok: false,
          code: "not_allowed",
          message: "The file is not text; edits need text.",
        };
      }
      return { ok: true, text };
    },
  };
}
