# KOBE-963: SKB-3 Skill builder tab in the artifact column

- **Status:** merged (PRs #907, #908); earlier: in review (migration PR #907, feature PR stacked on it)
- **Branch / worktree:** `kobe-963-thread-told-migration` (migration), `kobe-963-skill-builder-panel`
  (feature) in `../Kaiju-wt963`
- **Depends on:** KOBE-961 (revisions, Undo/restore, change stream, held edits), KOBE-962 (agent
  draft tools, eval card); spec `docs/specs/skill-builder.md` §5 (SB-12, SB-15, SB-D1, SB-D3), §6.3

## Plan

1. Migration (own PR #907): `skill_draft_thread_told` (per draft and conversation), KOBE-962 L5.
2. Server: SB-10 "told" reads/writes the new table (`agent-tools/changes.ts`, read/edit tools,
   run-start delivery carries the thread).
3. Web: tab kind `skill:<draftId>`; builder with Overview, Files, Test, Evals, History reusing the
   Workbench editors; agent-change notice with diff + Undo; History with Undo/Restore and held
   edits; entry points; auto-open; held/replaced/agent_turn messages; guide.

## Decisions

- **Tab kind** `skill:<draftId>` (`lib/skills/skill-tabs.ts`), remembered with the thread like file
  tabs (SB-D1), never pruned by the artifact list; split conversations follow KOBE-947 unchanged
  (the tab is a pane's tab). Escape inside a builder field never closes the tab.
- **Reuse, not copies:** the builder runs the Workbench's own `useDraftEditor` (autosave, queue,
  live stream), `FileTree`/`FilePane`/`NewFileEditor`/`DraftManifest`, `SkillTestPane`, `EvalTab`,
  `SaveVersionDialog`, `DraftSettings` (exported, `onDeleted` closes the tab). It loads the
  member's team access itself (`fetchTeamAccess`) so those components' `useTeamAccess` and today's
  rights (SB-15) apply unchanged; console dialogs mount at the document top (`ensureConsolePortal`).
- **Live agent edits:** `useDraftLive` now also exposes the stream's newest revision and held-edit
  count; one EventSource per open draft (no second stream: per-user slot limit). The notice shows
  for an agent-authored head revision (summary, Show changes = red/green diff of that revision vs
  the one before, Undo, History, Dismiss). Undo/restore run in the editor's write queue
  (`putBack`: pending edits written first, `If-Match` at the queue's rev, then files re-read).
- **Diff** reuses `lib/files/line-diff.ts`; revision content via `GET …/revisions/:rev/files/*`.
- **Auto-open (962 ac-3):** `skill.draft_saved` with `created: true` on the live run is kept on the
  `LiveRun` (`skillDraftsCreated`); `usePaneArtifacts` auto-opens `skill:<id>` once (focus stays),
  never for a reader of a shared conversation. `/skill` gets the builder through this (the agent's
  first save); the composer notice already said so (KOBE-962).
- **Entry points:** Skill draft card **Open beside chat**; Skills page Workbench tab **Open beside
  chat**; skill list **Edit beside chat** (fork latest version, SB-D3); Workbench page header
  **Open beside chat** and builder **Open in Workbench** (same draft). Panel pages reach the
  column through a window event (`requestOpenSkill`, like `requestShowFiles`) and close the panel.
- **Messages:** held status (existing text); `replacedHeld` → "Your held edit of X replaced your
  earlier one / a co-editor's held edit (held at …)" (shared `DraftNotices`, also on the Workbench
  page); whole-folder Save to Workbench `agent_turn` → explained (`saveRefusedText`).
- **Evals:** `EvalRun` now sends `estimated {rev, executions}` and on `estimate_stale` shows the new
  estimate with "Review the new estimate and click Run evals again" (Workbench and builder).
- **Told per conversation:** new rows replace `skill_drafts.agent_told_rev` (no longer read or
  written; column left for a later cleanup migration). No backfill: a conversation without a row
  falls back to its agent's own newest revision there (KOBE-962's fallback).
- Promote stays on the Skills page (saved versions); Overview says so (no new rights, SB-15).
- #908 review: H1 Undo/Restore take the draft revision the member saw (`putBack(to, at)`: notice
  = the stream's rev, History = the list's rev), never flush pending edits first, wait while edits
  save; a moved-on draft answers a notice, not a conflict. M4 a live change that leaves the files
  being edited alone is rebased under pending edits (kept revisions' file hashes), so autosave
  goes on; a change to the same file still ends in the conflict notice. M2/L5-L7 try/finally,
  persistent live region, errors by the failing button (focused), diff keyed on its pair. M3
  label-in-name ("Open beside chat: <name>"). L8 guide wording.
- Not done here (SKB-4): trigger test, test exchange → case, improve from failures, select and ask.

## Open questions (for Chris or the coordinator)

- Drop `skill_drafts.agent_told_rev` in a later migration (unused now)?
- KOBE-962 noted the draft card shows under every `edit_skill_draft` call; unchanged here (the
  builder now carries the live view, so the card may be trimmed to the first save later).

## Docs

`agents/skills.md` (new "The skill builder beside the chat", held/replaced/agent_turn, Undo and
Restore), `getting-started/layout.md` (skill drafts as column tabs), `for-agents/working-in-a-sandbox.md`
(builder shows the agent's changes; note per conversation), `whats-new.md`.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/skills/builder/skill-builder-tab.test.tsx` (five sections, rights for
  a member without them and a shared draft, gone draft), `components/chat/skill-builder-column.test.tsx`
  (auto-open, Open beside chat), `components/skills/open-beside-chat.test.tsx`,
  `components/chat/skill-draft-card.test.tsx`, `lib/chat/artifact-tabs.test.ts`, `lib/skills/skill-tabs.test.ts`.
- ac-2: `skill-builder-tab.test.tsx` (live agent revision → diff rows, Undo with If-Match and re-read,
  Undo waits in a turn, replacedHeld notice, History Restore), `lib/chat/live.test.ts`,
  `components/skills/eval-run.test.tsx` (estimate_stale).
- ac-3: axe (WCAG 2.1 A/AA) in `skill-builder-tab.test.tsx`.
- Server: `services/server/src/skills/drafts/agent-tools/agent-tools.db.test.ts` ("tells each
  conversation on the same draft on its own"); migration: `pnpm --filter @kaiju/db test:db` green.
