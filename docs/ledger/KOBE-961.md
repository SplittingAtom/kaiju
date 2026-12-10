# KOBE-961: SKB-1 Skill draft revisions, Undo and live changes

- **Status:** in progress (migration PR first, feature PR stacked on it)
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

- #903 review (LOW): partial index `skill_drafts_agent_run_idx`; the file-set cap is one
  constant; the 0287 header says unapplied queued edits go with a deleted draft. Not done:
  SELECT/INSERT/DELETE-only grants on `skill_draft_blobs`: the tenancy model grants every team
  table the same `TEAM_TABLE_PRIVILEGES` (no per-table override, the catalog test checks it), and
  immutable team tables (`team_skill_versions`, `run_usage`) rely on triggers, as the blobs do.

## Open questions (for Chris or the coordinator)

## Evidence (acceptance criteria → test or command output)

- Migration: `packages/db/src/skill-draft-revisions.db.test.ts`; catalog, probe and deletion-plan
  suites green with the new tables.
