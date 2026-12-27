# KOBE-822: Two Dependabot bumps dropped from KOBE-821: jose 6.2.18 and @assistant-ui/react 0.15.37

- **Status:** merged (PR #768)
- **Branch / worktree:** `group-170-kobe-822-bumps` in `../Kobe-g170`
- **Depends on:** KOBE-821 (the wave that dropped them); replaces Dependabot PRs #660 and #658
- **Migrations / endpoints:** none.

## Acceptance criteria

- **ac-1 jose bump applied, deactivated-account refusal still tested.** The passkey sign-in of a
  deactivated account answers **403 ACCOUNT_DEACTIVATED** again, with no session (unchanged
  assertions in `account-lifecycle.db.test.ts`), plus a new guard test. See Decisions.
- **ac-2 @assistant-ui/react bump applied, web suite green.** See Decisions; browser-suite checks
  listed under Open questions.

## Decisions

### jose 6.2.12 -> 6.2.18 (#660)

- **Cause: not jose's behaviour, a duplicated `@better-auth/core`.** Dependabot moved only the
  server's own `jose` dev dependency. `@better-auth/core` takes `jose` as a peer, so pnpm resolved
  two copies of core: better-auth itself kept `jose@6.2.12` (its own `^6.2.3` dependency, not
  deduped), while `@better-auth/passkey`, a direct dependency of the server, got its core peer
  with the server's `jose@6.2.18`. Kaiju's `session.create.before` hook (`src/auth/auth.ts`)
  throws `APIError("FORBIDDEN", ACCOUNT_DEACTIVATED)` from `better-auth/api`, which is core copy
  A. The passkey plugin's `verify-authentication` re-throws only errors that are
  `instanceof APIError` (its own, from core copy B) and turns anything else into
  `400 AUTHENTICATION_FAILED`, so the `instanceof` failed and the 403 became 400. Password and
  TOTP sign-ins run inside better-auth (copy A) and kept their 403.
- **Security: the refusal itself was never bypassed.** The hook still ran and threw before the
  session row was inserted (and the `sessions` trigger backs it up), so no session was created; only
  the reason shown to the user was lost.
- **Fix: one copy of core.** `pnpm update -r --depth 100 jose` moves every `jose` in the lockfile
  to 6.2.18 (the lockfile diff only touches jose lines), so better-auth and the passkey plugin share
  `@better-auth/core` and the 403 is back. No test assertion was loosened. `pnpm dedupe` was not
  used: it would also move unrelated @smithy and @types/node entries.
- **Guard:** `services/server/src/auth/better-auth-single-core.test.ts` (unit, runs in
  `pnpm verify`) asserts that `@better-auth/core/error` resolves to the same file from
  `better-auth` and from `@better-auth/passkey`. It fails on the lockfile Dependabot produced and
  passes on this one, so the next partial bump of a core peer (jose, kysely, better-call,
  nanostores, ...) fails fast in unit tests instead of in a DB test. A comment at the passkey
  assertion in `account-lifecycle.db.test.ts` points to it.
- **One jose from now on (review L2):** `pnpm-workspace.yaml` overrides `jose: "6.2.18"` for the
  whole graph, so a Dependabot bump of the server's (test-only) jose alone cannot split core again;
  jose is bumped by editing the override. The guard test stays.
- `THIRD_PARTY_LICENSES.md` regenerated (jose row 6.2.12 -> 6.2.18, MIT).

### @assistant-ui/react 0.15.26 -> 0.15.37 (#658)

The same packages as Dependabot's lockfile for #658, but pnpm resolved the newest patches in range
at bump time, so core, store, tap and assistant-stream are one patch newer than #658's (0.3.37,
0.3.24, 0.9.26, 0.3.58): here core 0.3.38, store 0.3.25, tap 0.9.27, assistant-stream 0.3.59; also
assistant-cloud 0.2.13,
safe-content-frame 0.0.34, secure-json-parse 4.1.1, zustand 5.1.0; all MIT/BSD, inventory
regenerated). Causes, from the package sources of both versions:

- **The composer textarea no longer gets `aria-expanded` (user-visible, code fixed).**
  `useTriggerPopoverAriaProps` now sets only `aria-controls`, `aria-haspopup="listbox"` and
  `aria-activedescendant` while a trigger popover is open (a textarea does not support
  `aria-expanded`; their tests assert it is absent). Kaiju read `aria-expanded="true"` to know
  that the `@` picker or `/` menu owns the keys, in `composer-handlers.ts` (Up arrow edits the
  last message, Escape drops Continue, Enter with a refused Pi word, Enter queues while a run is
  on) and `slash-menu.tsx` (Enter on a bare `/` picks nothing). With the bump those checks were
  always "closed": Enter while a run held the thread queued the text instead of picking the file
  (mention-picker test 2), and the bare-`/` guard was off (slash-menu tests). New
  `components/chat/trigger-popover-open.ts` (`triggerPopoverOpen`: `aria-haspopup="listbox"` plus
  `aria-controls`, unit-tested) replaces all five reads. Not re-adding `aria-expanded` ourselves:
  the library dropped it on purpose. Tests now assert `aria-haspopup` instead (mention-picker
  test 1, slash-menu).
- **Archive focus (user-visible, code fixed).** `followRow` in `use-organize-menu.ts` took the
  first frame where the focus had fallen to the page as "the row moved" and focused the row's old
  button, which then left the list (focus on `<body>`). Since the bump the menu closes before the
  re-read list moves the row. It now waits while the row is still the one the menu opened from (up
  to its 60 frames). thread-organize test unchanged.
- **The thread list moved to assistant-ui's new "client" RemoteThreadList** (any adapter without
  the deprecated `unstable_Provider`, which is Kaiju's case), so the opening thread's history
  renders a little later relative to the composer. Timing only: measured in the tests, the
  composer sat on the new-conversation draft about as long before the bump (~240 ms vs ~275 ms in
  jsdom), but messages now show after the Viewing chip. Tests adapted to wait for the open thread:
  `file-editor.test.tsx` (`findAllByRole` for Edit/Regenerate), `model-picker.test.tsx` (the
  existing `openPicker()`, the open thread's picker), `composer-lakehouse-drop.test.tsx`
  (`openWork()` waits for the thread's heading before dropping).
- **`RemoteThreadListAdapter.unarchive` is optional in the type** (Restore turns off without
  it). Kaiju's adapter defines it; `thread-list-adapter.test.ts` calls it through `must()` for
  the typecheck.

## User guide

No change to `docs/guide`: nothing a member, admin or agent sees or can do changes. jose is a
server dev dependency and a transitive auth dependency; the deactivated-account message is the same
as before the bump. The assistant-ui fixes keep the composer's keys, the `/` and `@` menus and the
archive focus as the guide already describes them.

## Open questions (for the coordinator)

- **Browser suite on the test install (ac-2), after deploy:** open a conversation by URL and check
  its messages, Edit/Regenerate and the composer belong to it (no new-conversation flash that keeps
  a draft); `@` picker and `/` menu: arrows + Enter pick, also while a run is on (Enter must not
  queue), Escape closes, Up arrow in an empty composer with a menu open moves the highlight;
  Archive from a row menu puts the focus on Archived/Current; Trash restore still works.
- **Review fixes:** the browser specs `slash-menu.spec.ts` and `file-mentions.spec.ts` now assert
  `aria-haspopup="listbox"` and `aria-controls` (= the listbox id) on the composer instead of
  `aria-expanded` (M1; no other browser spec reads it on the composer). New
  `composer-handlers.test.ts` covers the four rewired key checks with a menu open and closed (L1).
  `followRow` keeps its 60-frame wait (L3): a shorter one would give up before a slow list re-read
  and leave the focus on the page again.

## Follow-up (review M2, for a ticket)

**The composer of a thread opened by URL starts on the new-conversation draft.** Until
assistant-ui switches the runtime to the URL's thread, `threadListItem.remoteId` is undefined, so
the composer (draft key `NEW_DRAFT`), its model picker and drops all act on the new conversation.
Anything done in that window stays with the new-conversation draft and is gone from the thread
once it opens: a dropped Lakehouse or Files chip, a mention, a model chosen in the picker, typed
text. The window existed before the bump (in jsdom about 240 ms before, 275 ms after), but since
0.15.37 the composer is reachable in it, which the unit tests showed. To reproduce on gate1: open
`/?thread=<id>` of a thread with a long history on a slow connection (DevTools throttling,
Slow 4G), and as soon as the composer shows drop a file from the Files tree or change the model;
when the messages appear the chip or choice is gone, and it shows again under New conversation.
Intended: the composer is not usable (or holds input for the URL's thread) until that thread is
open; a test should pin it (a chip dropped before the thread opens is not lost silently).

## Evidence

- Before the fix (Dependabot's lockfile): `account-lifecycle.db.test.ts` 1 failed / 18 passed
  (`expected 400 to be 403`); `better-auth-single-core.test.ts` fails.
- After: `vitest.db.config.ts src/users/account-lifecycle.db.test.ts src/auth/` 60 passed;
  `vitest run src/auth` 116 passed; server typecheck clean; `pnpm license:check` passes.
- assistant-ui, before: web suite 11 failed in 6 files (composer-lakehouse-drop 3, mention-picker
  2, slash-menu 2, file-editor 2, model-picker 1, thread-organize 1) and a web typecheck error.
  After: web suite 493 files / 4563 tests passed; typecheck, lint, format, rename guard and site
  wording checks clean.
