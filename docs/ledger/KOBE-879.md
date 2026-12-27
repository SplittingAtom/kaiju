# KOBE-879: HTML iteration P5a: propose_file_edit accepts an edit list (HI11)

- **Status:** merged (PR #814)
- **Branch / worktree:** `kobe-879-edit-list-proposals` in `../Kaiju-wt879`
- **Depends on:** KOBE-878 (chained proposals), merged

## Decisions

- Exactly one of `content` and `edits` (`[{old, new}]`, `old` non-empty, no NUL). Bounds: 1 to
  `FILE_EDIT_EDITS_MAX` = 100 edits; all `old` + `new` together at most
  `FILE_EDIT_CONTENT_MAX_BYTES` (128 KiB); the result too (`too_large`). The base is read up to
  1 MiB (as the proposal frame), checked against its SHA-256, UTF-8 without NUL.
- Edits apply in order, each to the text the edits before it left (as Pi's own edit lists); a
  second occurrence counts even when it overlaps the first. Replacement is literal (no `$`
  patterns).
- The base edits apply to is the text the review compares against: the pending proposal the new
  one builds on (HI10) when there is one, else the file at `base_sha256` (synced copy, or the
  project's object for a project file). A new file needs `content` (`not_found`).
- A failed match is the new error code `edit_failed` (open code set on the wire), its message
  naming `edits[i]` with a 60-character excerpt of `old`; nothing is recorded. Edits that leave
  the text unchanged are refused (`not_allowed`).
- The base lookup of `GET /v1/workspace/proposal-frame` and `/proposal-base` moved unchanged to
  `services/server/src/workspace-files/proposal-base.ts`; the wire reads through a
  `FileEditBases` bound to the workspace store at startup like `notebookFiles`.
- Policy: the call's canonical input (with the edits) is what is allowed and hash-checked; the
  risk class is unchanged.

## Docs

- `for-agents/working-in-a-sandbox.md` (tool table, viewed-file rule, new "Edits instead of
  content" rule), `for-agents/concepts.md` (Proposal), `whats-new.md` (new section). The
  member's review is unchanged, so `files/file-editor.md` needs no change.

## Evidence

- ac-1: `services/server/src/files/file-edit-propose.db.test.ts` "records the same proposal as
  the whole edited content", chained case; `project-proposals.db.test.ts` edit list on a project
  file.
- ac-2: same file "fails a missing or repeated match naming the edit, recording nothing";
  `sandbox-wire/file-edit-apply.test.ts`.
- ac-3: `services/sandbox-agent/src/kaiju-tools/file-edit-tool.test.ts` (schema, description,
  guideline), guide pages above.
