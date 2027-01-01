"use client";

import type { RuleCovers } from "@kaiju/protocol";
import { visible } from "../../lib/security/visible";

const KIND = { folder: "shared folder", project: "project" } as const;
/** In a name even a line break is shown as an escape. */
const NEVER = /(?!)/;

/** What a rule for `save_shared_files` covers, in a few words, for titles and button names. */
export function coversText(covers: RuleCovers | undefined): string {
  if (covers === undefined) return "";
  if (covers.what === "all_folders") return " (all shared folders)";
  if (covers.what === "deleted") return " (a deleted folder or project)";
  return ` (${visible(covers.name, NEVER)})`;
}

/**
 * The folder or project a remembered approval or allow rule for saving covers (KOBE-1212), by its
 * name as it is now, and what the rule does once that folder is archived or deleted.
 */
export function Covers({ covers }: { readonly covers: RuleCovers }) {
  if (covers.what === "all_folders") return <>All shared folders, no projects</>;
  if (covers.what === "deleted") {
    return <>A folder or project that was deleted: this does nothing any more.</>;
  }
  return (
    <>
      Only the {KIND[covers.kind]} <strong>{visible(covers.name, NEVER)}</strong>
      {covers.archived && (
        <div className="text-sm text-console-muted">
          Archived: nothing can be saved there. This counts again if it is restored.
        </div>
      )}
    </>
  );
}
