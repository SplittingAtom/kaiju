# KOBE-933: Switching Workspace shows "No thread with that id"

- **Status:** in review (PR #855)
- **Branch / worktree:** `kobe-933-workspace-switch-thread` in `../Kaiju-wt933`
- **Depends on:** none

## Cause

`switchTo` (apps/web/app/team-switcher.tsx) set the active team, forgot the per-tab last thread
and called `window.location.reload()`: the address kept `?thread=<id>` of the Workspace left, so
the reloaded chat read it under the new team and got 404 `thread_not_found`, shown as the list's
error.

## Decisions

- **No server change.** "Most recently active" = the newer of `GET /v1/threads?limit=1` (own,
  unpinned, unarchived, every folder) and `GET /v1/threads/pinned?limit=1`, by `lastActivityAt`,
  sent with the new team's header after `PUT /v1/me/teams/active`. Server-side, so any tab or
  device. Archived, Trash and others' shared threads are not "the member's last conversation".
- `lib/shell/workspace-switch.ts` `openWorkspace()`: finds it (a failed read opens a new
  conversation), records it as this tab's last thread of the new team (panels and the consoles'
  way back use it), then `location.replace` the address without the old thread (with the new
  one on `/`); a console with no thread in its address just reloads. `replace`, so Back does not
  return to the old Workspace's thread.
- Switch paths: the rail switcher and the console switcher both go through `useMyTeams().switchTo`.
  First-load activation (no active team yet) switches away from nothing and does not navigate:
  a `?thread=` there may be a real link into the activated Workspace; when it is not, the
  not-found fallback below applies.
- Not-found fallback: only 404 `thread_not_found` from the thread read. The adapter no longer
  reports it as the list's error; `useOpeningThread` drops the thread from the address
  (`replaceState`) and shows `ThreadNotFoundNotice` ("That conversation is not in this
  Workspace: …") until dismissed or another thread opens. 403, 5xx and network failures keep the
  thread and the KOBE-866 Try again, so a thread the member can open is never hidden.
- `useThreadUrl`'s setter takes `"replace"` as an optional second argument.

## Open questions (for Chris or the coordinator)

- None blocking. Option for later: the notice could offer the Workspace the thread lives in;
  the server has no cross-Workspace lookup for it today.

## Evidence (acceptance criteria → test or command output)

- ac-1, ac-2: `apps/web/lib/shell/workspace-switch.test.ts` (newest of both lists under the new
  team's header; address drops the old thread; new conversation when none or the read fails;
  console reload; way back remembered).
- ac-3: `apps/web/components/chat/composer-opening-thread.test.tsx` (notice, address cleared,
  error not shown, dismiss; a 503 keeps the thread and Try again),
  `apps/web/lib/chat/thread-list-adapter.test.ts` (not-found is not the list's error).
- ac-4: unit tests above; browser spec `e2e/browser/tests/workspace-switch.spec.ts` (needs a
  member of two working Workspaces; for the coordinator to run on gate1).
- ac-5: `docs/guide/getting-started/layout.md` (The rail), `docs/guide/reference/troubleshooting.md`,
  `docs/guide/whats-new.md`.
