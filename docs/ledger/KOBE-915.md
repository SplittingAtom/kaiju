# KOBE-915: Threads panel: show which thread has the new activity behind the Threads button red dot

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #847)
- **Branch / worktree:** `kobe-915-threads-activity-dots` in `../Kaiju-wt915`
- **Depends on:** none

## Plan

1. One per-thread signal (`threadSignals` in `apps/web/lib/chat/thread-activity.ts`): the Threads
   button (`useOverallActivity` = `overallOf(signals)`), the rows and the folders all read it.
2. Rows: unread gets the button's red dot (`NewActivityDot`, `var(--admin-danger)` as
   `icon-action.module.css .dot`); running stays green pulsing, approval amber.
3. Folders: `nodeActivity()` in `lib/chat/folder-tree.ts` counts threads with a signal per node
   (own + below); `treeRows` puts `activity` on each row (own, plus below while folded). Tree:
   red dot + aria-label `"<name>, N with new activity"`; dropdown option `"<name> (n) ● N new"`.
4. Next new activity (item 3, cheap): `nextWithActivity()` after the thread on screen, opens it
   with `switchToThread`; the panel closes onto it (existing effect in `chat-workspace.tsx`).

## Decisions

- **Threads in folders not chosen are not in the client's thread list** (the list loads Current,
  pinned, shared, archived, Trash and the chosen folder only). To place them, `GET
/v1/threads/activity` now also returns `folder_id` and `archived` per running thread (additive,
  server-side schema in `services/server/src/threads/schemas.ts`, not `packages/protocol`). The
  store remembers each polled thread's place (`snapshot.places`) after it stops, so an unread
  thread's folder still shows. Place lookup: list first, then the activity read, then a held
  thread's summary.
- A folded folder (and a folded Current, for Archived) shows its descendants' activity; open, each
  node shows only its own.
- Deleted never shows the dot.
- "On screen" stays in one place: `ThreadActivityStore` (`setOnScreen` / new `onScreen()`); split
  conversations (KOBE-916..919) can make it a set there.
- Row accessible text: kept as the row button's description ("New activity", "Running", "Waiting
  for your approval"), so the name stays the title (existing tests and KOBE-301 rule).

## Open questions (for Chris or the coordinator)

- gate1 browser check (ac-3) is the coordinator's after deploy: open the Threads panel while a
  filed thread runs elsewhere; its folder and, opened, its row show the red dot.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/shell/threads-activity.test.tsx` (row red dot, clears on open);
  `components/chat/thread-activity.test.tsx` (unread row dot is the red one, named "New activity").
- ac-2: `threads-activity.test.tsx` (tree: folded Top, then Sub; phone dropdown option text);
  `lib/chat/folder-tree.test.ts` (`nodeActivity`, `treeRows` activity).
- ac-3: accessible names asserted in the tests above; guide `docs/guide/chat/threads-panel.md`
  ("Where the new activity is") and `docs/guide/whats-new.md`.
- Server: `services/server/src/threads/thread-activity.db.test.ts` (folder_id, archived).
- Store/signals: `lib/chat/thread-activity.test.ts`.
