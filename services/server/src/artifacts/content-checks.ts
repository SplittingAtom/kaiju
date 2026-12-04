import { createHash } from "node:crypto";
import { sql, type KaijuTx } from "@kaiju/db";
import { workspaceRelative } from "../thread-file-links/paths.js";
import { currentEntries } from "../workspace-sync/store.js";

/**
 * What `create_artifact` refuses beyond its schema (KOBE-875, spec html-iteration HI1/HI2): a
 * placeholder (`content_required`), and an HTML or Markdown page that is a copy of a workspace file
 * the run wrote (`use_file`). A page the member may revise is one workspace file; an artifact copy
 * of it drifts from the file at the first edit. Both answers tell the model what to do instead.
 */

/** Content longer than this is never a placeholder. */
export const PLACEHOLDER_MAX_CHARS = 40;

/** Kinds that are pages the member may revise: they belong in a workspace file (HI1). */
const REVISABLE_KINDS: ReadonlySet<string> = new Set(["html", "markdown"]);

/** `write`/`edit` calls of the run read for `use_file` at most (newest first). */
const WRITES_MAX = 200;
/** Distinct written paths compared with the synced workspace at most. */
const PATHS_MAX = 50;

export const CONTENT_REQUIRED_MESSAGE =
  "Nothing was created: the content is empty or a placeholder; create the artifact with its real content in one call (never a placeholder to fill in later).";

export function useFileMessage(path: string): string {
  return `This content is the same as /workspace/${path}, a workspace file this run wrote, so no artifact was created: a page the user may revise stays one file. Call open_file with /workspace/${path} to show it to the user, and change that file instead of keeping a copy (with propose_file_edit while the user has it open). Use share_file only if the user wants a copy to download.`;
}

/**
 * Words that stand in for content, lower case. Content is a placeholder when, without surrounding
 * brackets, quotes and end punctuation, it consists of at most three of these (joined by spaces,
 * `_` or `-`: `PLACEHOLDER_CONTENT`, `lorem ipsum`), or only dots. Any other word passes, so a
 * one-word artifact such as "OK" or "Done" is still created.
 */
export const PLACEHOLDER_WORDS: readonly string[] = [
  "placeholder",
  "todo",
  "tbd",
  "tba",
  "lorem",
  "ipsum",
  "xxx",
  "test",
  "dummy",
  "sample",
  "content",
  "wip",
];
const KNOWN = new Set(PLACEHOLDER_WORDS);
const MAX_PLACEHOLDER_WORDS = 3;
const WRAPPING = /^[[<({"'`]+|[\]>)}"'`.:!]+$/gu;

/** Empty, whitespace, only dots, or a known placeholder (`PLACEHOLDER`, `[TODO]`, `lorem ipsum`). */
export function isPlaceholderContent(content: string): boolean {
  const trimmed = content.trim();
  if (trimmed === "" || /^[.\u2026]+$/u.test(trimmed)) return true;
  if ([...trimmed].length > PLACEHOLDER_MAX_CHARS) return false;
  const words = trimmed
    .replace(WRAPPING, "")
    .toLowerCase()
    .split(/[\s_-]+/u);
  return words.length <= MAX_PLACEHOLDER_WORDS && words.every((w) => w !== "" && KNOWN.has(w));
}

export function isRevisablePageKind(kind: string): boolean {
  return REVISABLE_KINDS.has(kind);
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The workspace path (relative to `/workspace`) of a file the run wrote whose content equals
 * `content` (ignoring surrounding whitespace), or undefined. Two sources, both the server's own
 * records: the content of the run's `write` calls (as recorded on `tool.call`; an input over the
 * event cap is omitted there), and the synced workspace copy of every path the run wrote or edited
 * (a file the agent pushed, or one synced before this run). Paths come from tool input (untrusted)
 * and are only looked up in the owner's own workspace.
 */
export async function fileWrittenByRun(
  tx: KaijuTx,
  owner: { readonly teamId: string; readonly userId: string },
  runId: string,
  content: string,
): Promise<string | undefined> {
  const trimmed = content.trim();
  const res = await tx.execute<{ path: unknown; same: boolean | null }>(sql`
    SELECT payload->'input'->'path' AS path,
           (payload->>'tool' = 'write'
             AND btrim(payload->'input'->>'content', E' \t\r\n') = ${trimmed}) AS same
      FROM run_events
     WHERE team_id = ${owner.teamId} AND run_id = ${runId} AND type = 'tool.call'
       AND payload->>'tool' IN ('write', 'edit')
     ORDER BY seq DESC
     LIMIT ${WRITES_MAX}`);
  const paths: string[] = [];
  for (const row of res.rows) {
    const path = workspaceRelative(row.path);
    if (path === undefined) continue;
    if (row.same === true) return path;
    if (!paths.includes(path) && paths.length < PATHS_MAX) paths.push(path);
  }
  if (paths.length === 0) return undefined;
  const hashes = new Set([sha256(content), sha256(trimmed), sha256(`${trimmed}\n`)]);
  const entries = await currentEntries(tx, owner, paths);
  const found = entries.find((e) => !e.deleted && e.sha256 !== undefined && hashes.has(e.sha256));
  return found?.path;
}
