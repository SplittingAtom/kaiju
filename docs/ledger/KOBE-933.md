# KOBE-933: Switching workspace shows "No thread with that id"

- **Status:** in review (PR #855)
- **Branch / worktree:** `kobe-933-workspace-switch-thread` in `../Kaiju-wt933`
- **Depends on:** none

## Plan

1. Switch (`useMyTeams().switchTo`, used by the rail switcher and the consoles' switcher): after
   `PUT /v1/me/teams/active`, find the member's latest conversation in the new Workspace and load
   the page again on an address without the old `?thread=` (`lib/shell/workspace-switch.ts`).
2. Not-found fallback: a `?thread=` answered 404 `thread_not_found` opens a new conversation with
   a short notice and leaves the address (history replaced), instead of the list's bare error.
3. Guide: getting-started/layout (The rail), troubleshooting, whats-new.

## Decisions

- **No server change.** "Most recently active" = newest of `GET /v1/threads?limit=1` (own,
  unpinned, unarchived, every folder) and `GET /v1/threads/pinned?limit=1` (own pinned, every
  folder), by `lastActivityAt`, under the new team's header. Archived, Trash and others' shared
  threads are not "the member's last conversation". Both lists exist; no RLS or route change.
- A failed list read after the switch opens a new conversation (the switch itself succeeded).
- The latest thread is also stored as this tab's last thread of the new team
  (`rememberLastThread`), replacing `forgetLastThread()`: a switch under a panel or on a console
  reloads in place, and the panel's workspace / the consoles' "Kaiju" link return to it.
- Navigation uses `location.replace` (Back does not lead to the old Workspace's thread); a reload
  when the address does not change (consoles).
- **First-load activation** (no active team in the session) switches away from nothing, so it
  does not navigate: an address's `?thread=` may be a genuine link into the activated Workspace;
  one that is not there gets the not-found fallback. Sign-in landing is unchanged.
- **The fallback hides nothing openable:** only 404 with code `thread_not_found` triggers it (the
  thread read answers that only when the member cannot read the thread in the active team). 403,
  5xx and network failures keep the KOBE-866 behaviour (error, Try again, address kept). A 404
  thread read is no longer pushed to the list's error (`isThreadNotFound`), others still are.
- Notice text: "That conversation is not in this Workspace: it was deleted, or it belongs to
  another Workspace. This is a new conversation." (dismissable, `role="status"`; cleared when
  another thread opens).

## Open questions (for Chris or the coordinator)

- None blocking. A cross-Workspace link still cannot tell which Workspace holds the thread (no
  endpoint looks a thread up across teams); the notice says to switch Workspace.

## Evidence (acceptance criteria → test or command output)

- ac-1, ac-2: `apps/web/lib/shell/workspace-switch.test.ts` (latest of both lists under the new
  team header, old thread dropped, new conversation when none / lists fail, consoles reload in
  place, last thread remembered); browser spec `e2e/browser/tests/workspace-switch.spec.ts`.
- ac-3: `apps/web/components/chat/composer-opening-thread.test.tsx` (notice, address cleared,
  no "No thread with that id."; a 503 keeps the thread and Try again),
  `apps/web/lib/chat/thread-list-adapter.test.ts` (404 not reported as the list's error).
- ac-4: the unit tests above; browser spec for gate1 (coordinator runs it; needs a member of two
  working Workspaces, skips otherwise).
- ac-5: `docs/guide/getting-started/layout.md` (The rail), `docs/guide/reference/troubleshooting.md`,
  `docs/guide/whats-new.md`.
