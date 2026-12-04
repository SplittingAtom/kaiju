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
  metadata read open tabs use) compared with `source.sha256`. A read-only viewer (shared thread)
  sees the source line but no check, since the path is in the owner's workspace, not theirs.
- **Share the current version** sends a message ("Share the current version of /workspace/<path>
  with share_file.") so the agent calls `share_file` through the normal policy check and approval.
  No new server route, no bypass.
- **content_required**: empty/whitespace, or one token of at most 40 characters that is a word,
  perhaps in brackets/quotes (`PLACEHOLDER`, `<content>`, `{{body}}`), or only dots; numbers and
  anything with markup such as `<p>x</p>` or `print(1)` pass. Checked before replay and DB.
- **use_file**: html/markdown `create_artifact` only (spec says create; `update_artifact` of an
  existing artifact is not checked). Matches (trimmed) the content of the run's `write` tool.call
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
