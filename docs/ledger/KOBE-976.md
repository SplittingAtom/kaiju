# KOBE-976: MCP app tool calls: one transcript line when the app opens in the side column

- **Status:** merged (PR #933)
- **Branch / worktree:** `kobe-976` in `../Kaiju-wt976`

## Plan

- `LiveApp` (`apps/web/components/apps/tool-card-app.tsx`) renders nothing while its app's tab is
  open (Expand or a site admin's placement): no "Opened in the side column" placeholder, no Expand
  row. Instead it tells its host through `onSide` and passes a `show()` that brings the tab forward.
- The hosts turn their own header into that one line (`app-side-line.tsx` `SideLine`): the tool
  call's header (`tool-call.tsx`, through a new `header` slot on `Disclosure`, which keeps the
  body mounted but hidden) and a launched app card's "You opened ..." header (`app-card.tsx`).
  There is a small `PanelRightOpen` icon at the end of the line, and an sr-only
  ", open in the side column" after its text.
- The click runs Expand's path (`panel.openApp`): the column shows if hidden, the tab activates,
  and it reopens from the open tab's spec if it closed meanwhile. Closing the tab gives the card
  its inline behaviour back. Slot accounting (MAX_LIVE_FRAMES, LOW-4) is unchanged.

## Decisions

- The line brings the tab forward. A small "Details" chevron at its start (the `Disclosure`'s
  toggle, `aria-expanded`) still shows the tool call's input and output under it (review
  2026-12-12). No second row unless expanded.
- Review 2026-12-12: Expand hands the focus to the line that replaces it. The line has no `title`
  (its name already says it).
- Rebased onto KOBE-975 (#934), which merges first: the e2e card locator is #934's
  `section:has([data-kaiju-app-card])` with this PR's one-line assertions.
- Split view: each pane's tool cards use the same component, so the behaviour is the same.

## Evidence (acceptance criteria → test or command output)

- `components/apps/tool-card-app.test.tsx`: one line after Expand (no placeholder, no Expand, a
  single button that is the header), and after a site admin's placement. A click brings the tab
  forward, and closing the tab restores the frame, Expand and the disclosure header.
- `components/apps/app-placement.test.tsx`: the launched and placed cards are one line. Close
  restores the card.
- e2e: `app-placement.spec.ts` and `gate-apps/explorer.spec.ts` assertions switched to the line
  (CI or gate1 run).
- Guide: `connectors-and-apps.md` (Apps in answers). Release note
  `2026-12-12-1619-app-side-column-one-line.yaml`.
