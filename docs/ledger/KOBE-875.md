# KOBE-875: HTML iteration P2: one document per page (HI1–HI3)

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-875-one-document` in `../Kaiju-wt875`
- **Depends on:** KOBE-873/874 (P1, merged)

## Plan

- HI1: tool descriptions (`create_artifact`, `update_artifact`, `share_file`, `open_file`) and the
  gallery agent Kaiju's prompt (generation 7) say a page the user may revise is one workspace file.
- HI2: `putArtifact` refuses `create_artifact` with `content_required` / `use_file`.
- HI3: `file.shared` records its `source`; the download card shows it and the staleness note.

## Decisions

- **No migration for HI3.** The source is recorded on the `file.shared` event payload
  (`source: {path, rev, sha256, shared_at}`, `run_events.payload`, the durable record the card
  already renders from), taken from the manifest entry the server verified before copying
  (`frame.workspace`, never from model input). The `files` row is unchanged: nothing server-side
  reads the source; the card is the only consumer. Older events have no `source` and show as before.
- **Staleness is computed in the web, owner only**: `fileVersion` (parent folder listing, the same
  metadata read open tabs use) compared with `source.sha256`. Owner = `summary.readOnly === false`
  (review LOW): the chat page has no viewer id, and the server computes `read_only` as
  `owner_user_id !== viewer`; unknown counts as not the owner. A reader sees the source line only.
  The web fake now always sends `read_only` (false by default), as the server's detail does.
- **Share the current version** sends a message ("Share the current version of /workspace/<path>
  with share_file.") so the agent calls `share_file` through the normal policy check and approval.
  No new server route, no bypass.
- **content_required** (review MEDIUM): empty/whitespace, only dots, or at most three words all
  from `PLACEHOLDER_WORDS` (placeholder, todo, tbd, tba, lorem, ipsum, xxx, test, dummy, sample,
  content, wip), after stripping brackets/quotes/end punctuation and splitting on space, `_`, `-`
  (`[placeholder]`, `PLACEHOLDER_CONTENT`, `lorem ipsum`). Any other word passes ("OK", "Done").
  Checked before replay and DB.
- **`update_artifact` is not checked on purpose**: HI2 targets the create path (no placeholder or
  duplicate artifact is ever created); updates of an existing artifact keep working as before.
- **use_file**: html/markdown `create_artifact` only. Matches (trimmed) the content of the run's `write` tool.call
  events, or the synced workspace copy of any path the run wrote/edited (sha256 of the content,
  trimmed, or trimmed + newline). Limits: 200 newest write/edit calls, 50 paths. Not audited (not
  an authorization refusal). A write over the 64 KiB event input cap is omitted from the event, so
  only the synced-copy check can catch that case (files are synced at run end, or on share_file).
- Kaiju gallery prompt: the KOBE-131 Markdown preview artifact is replaced by "draft in a Markdown
  file and show it with open_file" (spec decision 1, file only). Generation 6 → 7.

## Open questions (for Chris or the coordinator)

- none

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/sandbox-agent/src/kaiju-tools/tools.test.ts` ("one document per page"),
  `services/server/src/gallery/definitions.test.ts`; guide `for-agents/working-in-a-sandbox.md`
  (A file, a proposal or an artifact; Shared copies).
- ac-2: `services/server/src/artifacts/content-checks.test.ts`, `artifacts.db.test.ts`
  ("create_artifact refuses placeholders and copies of files").
- ac-3: `services/server/src/files/file-share.db.test.ts` (event `source`),
  `packages/protocol/src/files.test.ts`, `apps/web/components/chat/file-card.test.tsx`,
  `apps/web/lib/files/shared-copy.test.ts`.
- ac-4: guide `files/file-editor.md` (Pages the agent writes for you, Shared copies),
  `getting-started/layout.md`, `for-agents/working-in-a-sandbox.md`, `whats-new.md`.
