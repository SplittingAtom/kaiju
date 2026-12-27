# KOBE-971: Conversation panel: thinner focused-pane ring and 1px running composer border

- **Status:** merged (PR #932)
- **Branch / worktree:** `kobe-971` in `../Kaiju-wt971`

## Plan

- TL-1: the focused pane's ring (`apps/web/app/chat-global.css`) from a 2px to a 1px inset shadow;
  forced colours keep the 2px `Highlight` outline.
- TL-2: the running composer (`apps/web/components/chat/composer.module.css`) shows a 1px line in
  both states. Unfocused it was already the panel's 1px border in the running colour; focused, the
  2px running outline sat outside that border (a 3px line). The focused outline is now 1px at
  offset -1px, laid exactly over the border. The halo (2px to 7px pulse) is unchanged. Outlines
  take no layout space, so nothing moves when a run starts or ends.

## Decisions

- The pane ring now uses `--kaiju-brand-focus` instead of `--ring`. On every preset but `default`
  the two are the same value (`presets.ts` sets `--ring` to the focus colour), so only `default`
  changes: its grey `--ring` (`oklch(0.708 0 0)`, about 2.6:1 on a white page) is exempt from the
  3:1 rule in `presets.test.ts` and would fail it at 1px; the brand focus (`#2449c7` light,
  `#8fa8ff` dark) is held at 3:1 on every page and panel of all six presets in both schemes.
  The running colour (`--kaiju-status-running`) is held at 4.5:1 there already (rule 5).
- release-note: none — a 1px line-width change with no new behaviour; no guide page describes these line widths.

## Open questions (for Chris or the coordinator)

- Default's ring turning brand blue: approved by Chris 2026-12-12 (review of #932).

- Visual check on gate1 after the next deploy (split view ring, running composer).

## Evidence (acceptance criteria → test or command output)

- `apps/web/app/pane-focus-ring.test.ts` (new): 1px inset in the brand focus colour, no layout
  space, forced colours 2px `Highlight`.
- `apps/web/components/chat/composer-outline.test.tsx`: 1px running line focused or not, halo
  unchanged; review: the base 2px focus outline cannot come back while running (specificity,
  order, no later width).
- `apps/web/app/__snapshots__/chat-global.own.css.snap` updated for the ring rule.
