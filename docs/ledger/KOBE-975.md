# KOBE-975: Composer + menu: remove Apps and Browse apps

- **Status:** merged (PR #934)
- **Branch / worktree:** `kobe-975` in `../Kaiju-wt975`

## Plan (decision AP-1 as changed by Chris 2026-12-12, ticket notes)

- Remove `AppsSubmenu` and `BrowseAppsItem` (and their helpers) from `components/chat/plus-menu.tsx`;
  delete the now-unused `components/apps/use-app-launch.ts`.
- The rail's Apps tab stays pickers-only. Card apps get no manual launcher: they open when the
  agent calls their tool. The `browse-apps` command (palette) and Mod+Shift+X keep selecting the
  Apps tab (`workspace-rail.tsx`, unchanged).
- Guide: `chat/composer.md`, `connectors-and-apps.md`, `getting-started/layout.md`.
  `reference/keyboard-shortcuts.md` already describes Mod+Shift+X without the + menu, so it is
  unchanged. Release note added.

## Decisions

- Tests: the + menu's Apps, Browse apps and connector-off (LOW-5) tests are gone. A new test checks
  the menu offers neither, even to a member with apps. `app-cards.test.tsx` lost its three
  queued-launch tests, which drove a launch through the + menu; there is no web launcher left.
  `app-placement.test.tsx` lost "a + menu launch opens its tab" (placed cards opening is still
  covered for reopened threads and for live tool calls).
- e2e: `support/plus-apps.ts` is replaced by `support/agent-apps.ts` (`openByAgent`: a turn that
  calls the app's opening tool). `app-item-chips.spec.ts` and `app-placement.spec.ts` use it. In
  `gate-apps/explorer.spec.ts` the three launch tests (no run, new-thread agent KOBE-458, queued
  during a run) are removed. The server launch (`POST …/app-cards`) is still checked by
  e2e/gate-apps.sh's API steps (`rail`, `queue`). "No credential" now opens the app with `OPEN`.
  `docs/gates/gate-apps.md` is updated to match.

## Review round (Chris 2026-12-12)

- Removed the web parts nothing can reach any more: `QueuedAppCards` and `DroppedAppNotice`
  (`components/apps/queued-app-cards.tsx`, the steering panel and the thread view),
  `launchAppCard`, `LaunchResult`, `removeQueuedAppCard`, `AppCardSignal` (`lib/apps/app-cards.ts`),
  `session.appCards`, `launchDraft`, `launchDraftTaken` and `AppLaunchDraft` (`lib/chat/session.ts`).
  In `thread-apps.tsx`: `queued`, `reload`, `dropped`, `forget`, `dismissDropped` and the
  waiting-card re-reads. Also the fake's `deferCardInsertion`, `dropWaitingCards` and
  `insertWaitingCards`. Waiting cards are still left out of `byEntry` (an API client may queue one).
  New test: a waiting card shows nothing (`app-cards.test.tsx`).
- Kept the server launch API, its server tests and `e2e/gate-apps.sh`.
- `gate-apps.md` (rows 9 and 10, heading) and `gate-apps-runbook.md` no longer describe browser
  launches.

## Open questions (for Chris or the coordinator)

- A member whose only apps are card apps (no picker) still gets an empty Apps tab (except
  "Add your key" hints), as before this change.
- Merge order: this PR first, then #933 rebased onto it (coordinator).

## Evidence

- `components/chat/plus-menu.test.tsx`: menu items are Attach files, Connectors, Memory, Skills,
  also with apps.
- web lint, typecheck, `components/{apps,chat,shell}` + `lib/shell` tests (1741 passed).
- e2e typecheck and eslint. The specs themselves run in CI or gate1.
