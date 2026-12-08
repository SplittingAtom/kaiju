# KOBE-917: Split conversations SC-B: layout

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (PR #862)
- **Branch / worktree:** `kobe-917-split-layout` in `../Kaiju-wt917`
- **Depends on:** KOBE-916 (pane foundation, #861), KOBE-913 (collapsible columns)

## Plan

Spec `docs/specs/split-conversations.md` SC-1..SC-9. Layout in `components/chat/split-layout.tsx`
(panes, divider, drop on the column, drop band over the Threads panel), state and preference in
`split-state.tsx` + `lib/chat/split-layout.ts`, menu and close/switch buttons in
`split-controls.tsx`, `split_panes` in `packages/protocol/src/ui-preferences.ts`.

## Decisions

- Member-visible now (coordinator): the `kaiju.splitConversations` localStorage flag
  (`lib/chat/split-flag.ts`) is gone.
- `split_panes` is stored per column band (`wide` >= 1100 px, `medium` 820–1100), like
  `collapsed_columns`: the member's arrangement (only where both are possible) and the first
  pane's share per arrangement, clamped to 0.2–0.8. Absent arrangement follows SC-3/SC-6
  (side by side at >= 1280 px with the artifact column closed or collapsed, else stacked).
- Drop on the column: the second half opens in split, the first half in the first pane. While the
  Threads panel covers the column, a band at the column's lower (stacked) or right (side by side)
  edge takes the drop. The band renders beside the panel (no `createPortal`: only the shell's slots
  portal, `popup-portals.test.ts`); `data-kaiju-portal` keeps it out of the panel's inert sweep.
- Open in split and New conversation in split put the cursor in the second pane's composer
  (`SplitApi.secondFocus`, a counter keyed into `useComposerAutoFocus`); otherwise the second pane
  still leaves the focus alone (SC-A). Supporting changes: the Split menu's items are
  `movesFocus` (the menu does not hand the focus back to its button in the first pane; submenu
  choices now honour `movesFocus` in `action-menu.tsx`); a composer only auto-focuses when its pane
  is the split's focus target (`SplitApi.focusTarget`, a ref set with the focused pane); and
  `focusVerdict` lets the second pane's requested focus (`overOtherPane`), or one from a closed
  layer, take the focus from the other pane's message box, where the Threads panel's focus return
  puts it (`composer-focus.test.tsx`). From the Threads panel the request is made once the panel
  has closed: made while it was open, it expired after `LAYER_CLOSE_WAIT_MS` on slow CI runners.
- Row menu order: **Open in split** sits before **Delete**.

## Docs

- `docs/guide/getting-started/layout.md` → new section "Two conversations at once";
  `chat/threads-panel.md` row menu lists Open in split; `whats-new.md` entry.

## Open questions (for Chris or the coordinator)

- None.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/chat/split-layout.test.tsx` "arrangement (ac-1)" (stacked below
  1280, side by side at 1400, stored band values applied, divider keys saved);
  `apps/web/lib/chat/split-layout.test.ts`; `packages/protocol/src/ui-preferences.test.ts`.
- ac-2: `split-layout.test.tsx` "opening and closing (ac-2)" (row menu, palette, drop, New
  conversation in split, close either pane); `thread-menu.test.tsx` row order.
- ac-3: `split-layout.test.tsx` "below 820 px (ac-3)"; e2e
  `e2e/browser/tests/split-conversations.spec.ts` (no model tokens; not run against gate1 here).
- CI: PR #862.
