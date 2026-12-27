# KOBE-918: Split conversations SC-C: collapse

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #867)
- **Branch / worktree:** `kobe-918-split-c` in `../Kaiju-wt918`
- **Depends on:** KOBE-917 (layout, #862), KOBE-913 (collapsible columns)

## Plan

Spec `docs/specs/split-conversations.md` §4.2 (SC-4, SC-5). Rules in `lib/shell/columns.ts`
(pure), state in `components/shell/column-state.tsx` (`ColumnsApi.panes`, `collapsePane`,
`paneBlocker`, `showSecond`, `forgetPane`), strip and button in `components/chat/pane-strip.tsx`
(`PaneBody` inside `PaneFrame`, `CollapsePaneButton`, `HeaderCollapseButton`), layout in
`split-layout.tsx` (`paneStyle`, `data-kaiju-split-collapsed`).

## Decisions

- Stored in `collapsed_columns` (as the spec says: "extending collapsed_columns"): with two panes
  `conversation: true` means both collapsed (the column collapsed, so the grid, the 48 px column
  and the artifact column's full width are KOBE-913's own), and a new optional
  `pane: "primary" | "secondary"` is the one pane collapsed while the other is open
  (`packages/protocol/src/ui-preferences.ts`, `SPLIT_PANE_IDS`).
- One pane collapsed needs no artifact column (spec table: "any"); the second needs one (else
  nothing to read): its collapse button is absent, `ONE_PANE_OPEN` is the blocker.
- One collapsed: its strip sits at the right of the open pane in both arrangements (row layout,
  48 px, `order: 1`); the divider goes until it opens. Both collapsed: two strips stacked, sharing
  the collapsed column's height.
- Collapsing the artifact column while both are collapsed opens the focused pane (`withCollapsed`
  takes the focused pane when split); collapsing the last open pane while the artifact column is
  collapsed expands the artifact column (KOBE-913's rule, unchanged). One pane collapsed and the
  artifact column collapsed may coexist.
- The column-level **Collapse the conversation** (Mod+Shift+.) collapses both; expanding the column
  opens both (clears `pane`). Opening in split (and New conversation in split) shows the second
  pane, also from a collapsed column (the first stays a strip), and otherwise clears `pane`.
- Review fix: a split that goes away by any path (the ×, the address, a Workspace switch) clears
  `pane` (`ColumnsProvider` effect on the split closing), so the next split never opens with a
  pane collapsed unasked; a reload with `thread2` still restores it.
- Pane strip: the KOBE-913 `ConversationStrip` (new props `title`, `expandLabel`, `shortcut`):
  accessible name "<title> collapsed[: <state>]", description "Open this conversation",
  `aria-controls` the pane body (`kaiju-pane-body`, `-2`); idle it shows the title vertically
  (cut with an ellipsis). `stripStatus()` takes the name's start as a parameter. Same flash
  (`useFlash`: 2 Hz for 3 s, steady with reduced motion) and the same glow CSS.
- New command `collapse-pane` ("Collapse this conversation", thread scope, no shortcut: pane
  shortcuts are SC-D).

## Docs

- `docs/guide/getting-started/layout.md`: "Two conversations at once" gains the collapse
  paragraph; "Collapsing the columns" links to it. `whats-new.md` entry and summary extended.
  No "For agents" change: layout is member UI only.

## Open questions (for Chris or the coordinator)

- Spec §4.4 "a collapsed pane does not count as seen": not done here (KOBE-913 never did it for
  the collapsed column either); `setOnScreen` still gets both threads. Suggest SC-D (activity
  markers) decides it for column and panes together.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/chat/split-collapse.test.tsx` "one pane collapsed (ac-1)" (strip at
  the right, other pane full, saved, stored pane applied, running glow and name);
  `lib/shell/columns.test.ts` `panesCollapsed`, `withPaneCollapsed`.
- ac-2: same file "both panes collapsed (ac-2)" (column collapsed, two stacked strips with open
  buttons, opening one leaves the other; needs an artifact column).
- ac-3: same file "with the artifact column's collapse, and accessibility (ac-3)" (artifact
  collapse opens the focused pane; one pane + artifact collapsed; last pane expands the artifact
  column; close; a split closed by the address forgets its pane; failed strip red and steady with reduced motion, names);
  `columns.test.ts` "the artifact column and the panes"; protocol `ui-preferences.test.ts`.
- e2e: `e2e/browser/tests/split-conversations.spec.ts` "a pane collapses to a strip and opens
  again" (no model tokens; not run against gate1 here).
