# KOBE-945 + KOBE-944: two flaky tests

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #870)
- **Branch / worktree:** `kobe-945-944-flakes` in `../Kaiju-wt945`
- **Depends on:** none

## KOBE-945: cancel-notice.db.test.ts L1, `[2, 2]` vs `[2, 1]`

Seen in merge-queue run 48066821527 (db-server 2/2).

**Cause (test, not product).** The cancel route starts two independent background tasks: the
members' cancel emails (`mailCancelNotices`, started before `applyCancelEffects`) and the admins'
cancel email (`mailDeletionAdmins`, started after). Both send through the same `MemoryMailer`.
The test armed the mailer's global `failNext` to make member2's email fail. Usually the members'
task reaches `send` first, but under load the admins' task can get there first and take the
failure, so member2's email goes through: `[2, 2]`. No notice or email is duplicated; each
member still gets exactly one bell notice and one email per cancel.

**Reproduced deterministically:** a 300 ms delay at the top of `mailCancelNotices` (temporary,
not committed) fails the test every time with exactly `expected [ 2, 2 ] to deeply equal [ 2, 1 ]`.
With the fix, the test passes with that delay still in place.

**Fix.** `MemoryMailer.failNextTo(address, error)` (`services/server/src/testing/mailer.ts`): the
next send to that address fails, and sends to other addresses are unaffected. The L1 test aims
the failure at `member2@cn.test` and also checks `pendingTargetedFailures === 0` (member2's send
was tried and refused, and member's email still went out). `failNext` stays as it was for its
other users.

## KOBE-944: mention-picker.test.tsx:49 `aria-haspopup` null under load

**Cause.** assistant-ui's trigger popover sets the textarea's combobox attributes
(`aria-haspopup`, `aria-controls`, `aria-activedescendant`) in a render after the listbox
appears. The test read them once, as soon as `findByRole("listbox")` resolved. Under load the
attributes could arrive a tick later.

**Fix.** The haspopup/controls pair, the first option's `aria-selected`, and the
`aria-activedescendant` read after ArrowDown are now inside `waitFor`. The rest of the file
already waits (`findByRole`, `waitFor` on values) or reads DOM that the same render produced.

## Docs

No guide change: only tests and a test helper changed. Nothing a member, admin or agent sees is
different.

## Evidence

- KOBE-945 ac-1: 30/30 runs of `cancel-notice.db.test.ts` together with
  `workspace-deletion.db.test.ts` and `dialog.db.test.ts` (2 workers, dev Postgres).
- KOBE-944 ac-1: 30/30 runs of `mention-picker.test.tsx` together with `conversation.test.tsx`
  and `approvals.test.tsx` (2 workers), run at the same time as the db loop for load.
- `pnpm verify` (with `KAIJU_TEST_DATABASE_URL`): green, including `@kaiju/server` `test:db`
  (359 files, 4083 tests). The first attempt failed in an unrelated model-gateway test,
  `two-replicas-site.db.test.ts` (site-wide budget holds, most likely another agent's run on
  the shared dev Postgres). That file passed alone, and the second verify was green.
