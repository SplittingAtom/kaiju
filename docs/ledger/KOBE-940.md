# KOBE-940: Split conversations follow-ups from the KOBE-917 review

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PRs #885, #897)
- **Branch / worktree:** `kobe-940-split-followups` in `../Kaiju-wt940`
- **Depends on:** KOBE-917 (#862), KOBE-916, KOBE-947

## Plan

1. Drop band (`components/chat/split-layout.tsx`, `SplitDropBand`): measured again during the
   drag, kept to the panel's margin, never outliving the drag.
2. `closeFirst` with a new conversation in the second pane: hand its draft to the first pane.
3. Focus tests: one pane, and the Threads panel closing (Close, Escape, Back) in each pane.

## Decisions

- **Band geometry** (`bandBox`): the band is the strip between the Threads panel's edge and the
  column's lower edge (right edge side by side), at least 40 px deep (under 820 px the panel is a
  full-screen sheet and leaves no margin). Before, a fixed 64 px band at z-index 47 reached over
  the panel's bottom rows (and, under it, the first pane's composer), so a drop near the lower
  edge always opened split.
- **Measured again mid-drag** (`useDragRects`): on every window `resize` and document `dragover`
  (at most once a frame, state only set when a rect changed), so opening the artifact column or
  crossing 1,280 px during a drag moves the band with the column; the arrangement comes from the
  split state at render.
- **Never outlives the drag**: ends on `dragend`, `drop` and also the next `pointerdown` (a lost
  `dragend` when the dragged row unmounts would otherwise leave the band over the column).
- **Draft handover** (`lib/chat/draft-handover.ts`, `ComposerTexts` on the session,
  `use-composer-handover.ts` in the composer): the close action (chat-workspace) moves the
  second pane's new-conversation draft key (`new-2`) into the first's (`new`): files (uploads in
  flight too, review item 3: `AttachmentStore.move(..., { uploading: true })`, and an upload's
  progress and result follow its file to whichever draft holds it; a failed send still moves
  only settled files), file chips, skill pick, app
  items and page picks, and the text, which replaces the first pane's (the closed pane's draft
  goes with it). The composer takes a handed text when it shows that draft, so it works whether
  the first pane switches from a thread to a new conversation or was one already. App context
  chips are not moved (they belong to an app in a conversation; a new one has none).
- **Docs**: `docs/guide/getting-started/layout.md` says where to drop while the Threads panel
  covers the column (the band in its margin) and that closing the first pane keeps the second's
  unsent new conversation.

- **Close without the Navigation API** (review item 2, found while writing the focus tests):
  `closePanel` falls back to `lastThreadHref` when it cannot step Back (Firefox and Safari
  without the API, a panel opened by a link). The workspace now records the chat's whole address
  with the remembered thread (`rememberLastThread(team, thread, search)`, on every change of
  either pane's thread while on the chat), and `lastThreadHref` returns it while it names that
  thread, so Close (and the consoles' way back) keeps `thread2`. No guide change: the guide
  already says Close returns to the conversation.

## Open questions (for Chris or the coordinator)

- none

## Evidence (acceptance criteria → test or command output)

- ac-1: `components/chat/split-band.test.tsx` (margin only, 40 px minimum, side by side, follows
  a resize and a drag move, gone after a lost dragend); browser spec
  `e2e/browser/tests/split-conversations.spec.ts` "the drop band keeps to the panel's margin…"
  (band below the panel, follows 1,200 → 1,000 px mid-drag).
- ac-2: `components/chat/split-layout.test.tsx` "closing the first pane keeps a second-pane
  draft" (from a thread, and replacing the first pane's own new text);
  `lib/chat/draft-handover.test.ts`; the same browser spec.
- Review items: `lib/shell/last-thread.test.ts`, composer-focus "Close on the Threads panel keeps
  both conversations without the Navigation API"; `lib/chat/attachments.test.ts`.
- ac-3: `components/chat/composer-focus.test.tsx` "one pane, and the Threads panel closing"
  (one message box at load; Close and Escape in one pane; the panel closed over a split gives
  the focus back to the first or the second pane's box and the other does not take it).
