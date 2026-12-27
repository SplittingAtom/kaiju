# KOBE-947: Split conversations: the artifact column follows the panes on screen

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #875)
- **Branch / worktree:** `kobe-947-split-artifacts` in `../Kaiju-wt947`
- **Depends on:** KOBE-916..919 (merged)

## Cause

`ArtifactPanelProvider` was keyed on the first pane's thread only and the second pane read the
same context, so:

- every open from the second pane (its answers, its badge row) went into the first pane's tab set
  (remembered under the first thread's key, or adopted by the first pane's draft on its first
  send: `useArtifactTabs`' "a new conversation that just became a thread keeps its tabs");
- the viewed file (`ViewingStore`, session-wide) was the column's active file tab whatever pane it
  came from, so a new conversation's first message in the other pane sent `viewing: {path}` and
  the server tagged the new thread with that file (thread-file map, context);
- the second pane's badge row showed the first thread's artifacts and files.

## Fix

- `components/chat/use-pane-artifacts.ts`: one pane's share (tabs remembered per thread, its live
  run's auto-opens, its thread's artifacts and files), read inside that pane's runtime. The first
  pane's runs in the provider; the second pane's in `SecondPaneArtifacts` inside the pane, handed
  up with a layout effect.
- `lib/chat/column-tabs.ts` (pure): `artifactPanes` (which panes the column lists), `columnTabs`
  (the union), `panesHolding`, `lastMoved` (whose active tab is the column's).
- `ArtifactPanelProvider` lists the union of the shown panes; `PaneArtifactScope` (in `PaneScope`)
  gives each pane an API whose opens go to its own thread and whose `artifacts`/`files` are its
  own; outside the panes (rail Files panel, palette, the column itself) opens go to the focused
  pane (or the first shown one). `ArtifactColumnPanes` (beside `OnScreenThreads`) reports the
  shown panes.
- `ViewingStore.show(path, owners)`: owners are the shown panes' thread ids (or new-draft keys)
  holding the tab; `body(owner)` / `current(owner)` answer only for them (send, queue, edit, the
  chip).

## Decisions

- **Which panes the column lists:** one conversation: it. Two: both (union, first pane's tabs
  first, deduplicated); one collapsed: the other; below 820 px: the one the switcher shows. Both
  collapsed (the column takes the width) and the collapsed conversation column count as both, so
  the column never empties itself.
- **Closing a tab both panes show:** closes it in every pane on screen holding it (untagged from
  both threads). A collapsed or switched-away pane's thread keeps its tab (not on screen, the
  member did not close it there). A file found gone is dropped from both panes' tabs.
- **Activating a tab:** activates it in each shown pane holding it; the column's active tab is the
  pane last moved in (open, activate, agent auto-open).
- **Marking which pane a tab belongs to:** none (kept minimal). Order shows it loosely (the first
  pane's first); the Viewing chip shows in the owning pane's composer only.
- **Opens from outside the panes** (Files panel, palette, Show or hide the artifact column with
  nothing open → newest artifact): the focused pane; the newest artifact opens in the pane whose
  thread lists it.
- The sheet (< 820 px) is now reset by a change of the threads on screen and closes when tabs go
  away, not when they are not there yet (the second pane's tab reaches the column a render after
  its open).
- **Review (coordinator) fixes:** an open artifact's content reloads on artifact events of every
  pane's live run (`PaneArtifacts.events`, `api.artifactEvents(id)`; was the first pane's only).
  Removing the Viewing chip holds per pane (`ViewingStore` keeps removals per owner). An open
  aimed at the second pane before its share registers (just after a reload with `thread2`) waits
  in `PendingOpens` and applies once it does (dropped only if the pane closes first).

## Docs

- `getting-started/layout.md`: new paragraph in "Two conversations at once" (tabs per
  conversation, union, collapse/switch, where opens go, new conversation starts empty, close,
  Viewing chip) and "The artifact column" (tabs remembered per conversation, 20 per conversation).
- `whats-new.md`: one sentence in the Two conversations entry. No "For agents" change: the agent
  only sees the viewed file, which now comes from its own conversation.

## Open questions (for Chris or the coordinator)

- None blocking. A per-tab pane mark (1/2) could follow if the union proves confusing.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/chat/split-artifacts.test.tsx` "a new conversation in split":
  New conversation in split (no chip, first send has no `viewing`, nothing remembered for the new
  thread, the first pane still sends its file) and a new draft in the first pane beside a thread
  with tabs. Failed before the fix (chip in the second pane; first pane's column lacked the
  second's tab), pass after.
- ac-2: same file "the column follows the panes on screen" (union, collapse, expand, close);
  `lib/chat/column-tabs.test.ts` (switcher, both collapsed, conversation collapsed).
- ac-3: same file "opening and closing tags the pane's own thread" (open from the second pane's
  badge row → only its thread remembers it; the Viewing chip only in the owning pane; close
  untags); `lib/chat/viewing.test.ts` owners; e2e
  `e2e/browser/tests/split-conversations.spec.ts` "the artifact column follows the conversations
  on screen" (no model tokens; gate1 run by the coordinator).
- Review: `split-artifacts.test.tsx` "the second pane's run" (pane 2's `artifact.updated`
  reloads the open tab) and "the Viewing chip per pane"; `viewing.test.ts` per-pane removal;
  `lib/chat/pending-opens.test.ts`. The first two failed before the fixes.
