# KOBE-961: SKB-1 Skill draft revisions, Undo and live changes

- **Status:** merged (PRs #903, #904); earlier: in review (migration PR first, feature PR stacked on it)
- **Branch / worktree:** `kobe-961-skill-draft-revisions-migration` (migration),
  `kobe-961-skill-builder` (feature) in `../Kaiju-wt961`
- **Depends on:** spec `docs/specs/skill-builder.md` (KOBE-925), sections 5 (SB-8..SB-10, SB-D4), 6.1-6.2

## Plan

1. Migration (own PR): `skill_draft_revisions` (one row per content change: author member or
   agent + run, time, one-line summary, the file set after it by hash, `restored_from`,
   `squashed`), `skill_draft_blobs` (content by SHA-256, once per draft), `skill_draft_queued_edits`
   (builder edits held during an agent turn, one per path), `skill_drafts.agent_run_id`,
   `agent_told_rev` and `agent_files` (the file set the agent's last save pushed: the merge base of
   its next save). Team tables with canonical RLS + break-glass read, probe fixtures, tenancy
   (`agents.ts`), deletion plan (cascade with the draft).
2. Feature: revisions on every content change, Undo/restore, `skill_draft.changed` stream, queued
   edits (SB-10), no more "edited/shared draft makes a new draft" path.

## Decisions

- Revisions keep the whole file set by hash (not diffs), so any kept revision restores in one
  step; content is stored once per draft and swept when no revision or queued edit names it.
  Keep the last 100 (SB-D4); older ones are squashed into the oldest kept (its `squashed` count).
- No legal-hold triggers on the new tables: they are working copies of `skill_draft_files`
  content, whose 0144 triggers already keep what an edit overwrites or deletes under a hold.
- Break-glass read like `skill_draft_files` (team grants; user grants by the draft's author or the
  row's author). Revisions are immutable but for a squash (trigger); content rows are immutable.
- `skill_draft_queued_edits.sha256` references its blob (NO ACTION), so a sweep can never drop the
  content of a waiting edit; both cascade with the draft (listed in `SAME_STATEMENT_EDGES`).

- Feature (`services/server/src/skills/drafts/`): `revisions.ts` (record, squash, content sweep,
  `sd:<draft>` NOTIFY), `queued-edits.ts` (hold, apply on top per author, release), `restore.ts`
  (Undo walks back through `restored_from`; restore any kept revision; refused during a turn),
  `merge.ts` + `replace.ts` (an agent save merges per file against `agent_files`: a file only the
  member changed keeps the member's content, a file both changed keeps the member's and the summary
  says so; the shared/edited "new draft" path and `detach` are gone), `change-stream.ts` +
  route `GET /:id/changes` (protocol `skill-draft-changes.ts`, hub `subscribeSkillDraft`, the
  workspace streams' pump), `turn-end.ts` (run transition listener job `skill-draft-turns`; every
  read/write also releases an ended turn lazily).
- A turn holds the draft from the agent's first save in it (`agent_run_id`) until the run is no
  longer `running`/`waiting_approval`. Held writes answer 202 `queued: true` without a revision
  check (they land on top by SB-10); Undo/restore answer 409 `agent_turn` meanwhile. A held edit
  that no longer fits the draft's limits when applied is dropped and logged.
- Sharing changes `rev` but is not a content revision (no row); Undo is about files.
- Web: the Workbench editor follows the stream (`use-draft-live.ts`) and re-reads a newer revision
  in its own write queue when it has no unsaved edits; a held write shows "Saved. The agent is
  working on this draft…". Undo/History UI is SKB-3's (builder tab).
- Not audited: revisions, Undo and restore are file writes, which are not audited either.
- #903 review (LOW): partial index `skill_drafts_agent_run_idx`; the file-set cap is one
  constant; the 0287 header says unapplied queued edits go with a deleted draft. Not done:
  SELECT/INSERT/DELETE-only grants on `skill_draft_blobs`: the tenancy model grants every team
  table the same `TEAM_TABLE_PRIVILEGES` (no per-table override, the catalog test checks it), and
  immutable team tables (`team_skill_versions`, `run_usage`) rely on triggers, as the blobs do.

- #904 review: M1 an agent save's merged result is checked against the draft's limits and path
  rules before writing (`too_many_files`, `draft_too_large`, `file_too_large`, `invalid_path`
  instead of a CHECK 500). L2 a member's Save to Workbench during an agent turn is refused
  (`agent_turn`), not held: held edits land file by file on top of the turn, and a held whole-folder
  replace would delete the agent's new files of that turn. L3 Undo/restore audit
  `skill.draft.restored` (`draftRevision`, `restoredFrom`, `undo`). L4 a held edit that replaces an earlier
  held edit of the same path answers `replacedHeld: {authorUserId, queuedAt}`.
- **For SKB-3:** tell the member when their held edit was replaced (`replacedHeld` on the 202,
  and `GET /:id/revisions` lists who holds each path); the change stream's signature does not
  change on a replace (same count), so read it from the write answer or the revisions list.

## Open questions (for Chris or the coordinator)

- "The agent is told what changed on its next turn" (SB-10): the server keeps what to tell
  (member revisions after `agent_told_rev`/`synced_rev`, `agent_told_rev` column ready), but
  delivering it to the model needs a `run.start` field + sandbox-agent capability (protocol PR)
  like KOBE-492's sync conflicts. Left to SKB-2, which changes the agent's draft interface
  (`read_skill_draft` returns the same). Say if it should land here instead.

## Docs

`agents/skills.md` (new "The agent and you on one draft"), `for-agents/working-in-a-sandbox.md`
(`save_skill_draft` merges into the same draft), `whats-new.md`. Undo/History wording waits for
SKB-3, which adds the buttons.

## Evidence (acceptance criteria → test or command output)

- Migration: `packages/db/src/skill-draft-revisions.db.test.ts`; catalog, probe and deletion-plan
  suites green with the new tables.
- ac-1: `services/server/src/skills/drafts/skill-draft-revisions.db.test.ts` (revisions with
  author and summary, Undo walks back, restore, 100 kept + squash, baseline for old drafts).
- ac-2: same file, `GET /:id/changes` (real NOTIFY; gone on delete/unshare; 404/409 for others);
  web `draft-editor-live.test.tsx`, `lib/skills/draft-changes.test.ts`.
- ac-3: same file (held edits, 202, applied after the turn, lazy release) and
  `skill-draft-tool.db.test.ts` (sharing or editing never makes a second draft; merge keeps the
  member's file); `merge.test.ts`.
