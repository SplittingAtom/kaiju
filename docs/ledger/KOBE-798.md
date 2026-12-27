# KOBE-798: DW-11: Browser spec for the full deletion flow

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #767); earlier: in review (branch committed, not pushed); the spec still has to run on the test install (coordinator)
- **Branch / worktree:** `group-169-dw11-browser-spec` in `../Kobe-g169`, on main (DW-1..DW-10
  merged)
- **Spec:** `docs/specs/delete-workspace.md` §5.3-§5.5, §5.11, §5.14, §5.15, §8 items 1, 2, 10

## Decisions

- **One spec, `e2e/browser/tests/workspace-deletion-full.spec.ts`**, one test; no model tokens.
  It deletes only a Workspace it created in the run (`e2e-del-<base36 time>`), with
  `KAIJU_USER` (the Site owner) as its team admin.
- **Safety gates before any write:** skips when the deletion view of `KAIJU_USER`'s active
  Workspace reports a grace outside 2-5 minutes (review M1/M2; so it never deletes on a full-grace site, CI's
  k3d included), and when the approval rule would not let `KAIJU_USER` approve their own request
  (Site owner under `owner_only`; the only active Site admin under `two_admins`). The UI's
  Approve button is still required after the request.
- **Use without a model:** a project with an uploaded file, a titled thread in that project and a
  workspace upload, made from a second password session of `KAIJU_USER` switched to the
  throwaway Workspace (the main session's active team never changes; the second session is put
  back on the home Workspace, so the user's "last team" is unchanged). The dialog summary must
  count them (threads, projects, files >= 2). No message: every send starts a run.
- **ac-1:** request and approval through the Site console dialogs (reason, slug, no
  deactivation checkbox); member2 joins as a plain member and sees the banner, Export my data,
  no composer, and `POST /v1/threads` → 409 `workspace_pending_deletion`; the owner's session
  sees the banner, reads a project (200) and gets 409 on project and workspace uploads.
  `approval.selfApproved` is checked against the rule.
- **ac-2:** polls the deletion GET every 5 s for up to grace + 12 minutes (job every minute,
  `WORKSPACE_DELETION_MS`), failing at once on `progress.halted`. Since `deleting` can pass
  between two polls, the proof it ran is the audit trail (`requested`, `approved`, `started`,
  `step_completed`, `governance.workspace.deleted`, no `halted`) plus the tombstone
  (`deletedAt`, counts threads/projects >= 1, `rowsTotal` > 0), the slug `deleted-<20 hex>` and
  an empty roster. The states seen are recorded as an annotation.
- **ac-3:** `KAIJU_USER`'s active Workspace (read only): state, member ids, thread and project
  counts are equal before and after; member2 stays in it. Assumes nothing else writes there
  during the run (the coordinator runs the spec alone).
- **ac-4:** the old slug creates a new Workspace (201), which is then requested and approved
  through the API with no wait: the grace is short in this run, so the job removes it within
  minutes; leaving it would add a Workspace per run (its slug is unique, so it cannot be a
  reusable probe).
- **ac-5 limitation:** Kaiju has no sign-up and the invitation link only goes by email (Mailpit
  is not reachable from the browser container), so the spec cannot make a person who can sign
  in. Optional `KAIJU_LONE_USER` / `KAIJU_LONE_PW`: a password account in no Workspace, made
  once by the operator. It joins the throwaway Workspace, must appear in the dialog's "people
  left with no workspace" (else the check is skipped with an annotation), stays active, and
  after the deletion signs in to "You are not in any team yet. Ask an admin to add you to one."
  (`apps/web/components/chat/chat-app.tsx`) with no non-Registry team in `/v1/me/teams`.
  Without it ac-5 is not covered (annotation `ac-5-not-covered`, review M4).
- **Clean-up:** after a failure before the approval the request is withdrawn (or denied) and
  member2/the lone user removed; the throwaway stays active (annotation `leftover`). After the
  approval nothing is undone: the deletion finishes on its own. Clean-up never throws, so the
  real failure is reported.
- **README:** new section and the two env vars; the DW-4 command is now
  `npx playwright test workspace-deletion.spec` (plain `workspace-deletion` matches both files).

## Review g169 (fixed, additive commit)

- **M1:** the spec runs only with a grace of 2-5 minutes (skips otherwise, before any write);
  every wait is grace + 12 minutes and the test timeout follows (10 min + two waits).
- **M2:** member2 signs in before the request; after the approval only the switch and the quick
  checks remain; the spec then asserts the Workspace is still `pending_deletion` ("the grace
  ended mid-check"); under 2 minutes it skips.
- **M3:** ac-3 now watches a neighbour Workspace the spec owns, slug `<slug>a` (sorts right after,
  §8 item 2), used the same way with member2 in it: state, listed slug/state, members, threads,
  projects, files equal before and after. KAIJU_USER's Workspace only for "member2 still in it".
- **M4:** without `KAIJU_LONE_USER`, or when it is in another Workspace, the annotation is
  `ac-5-not-covered`: "No one was left without a workspace; ac-5 not verified". ac-5 counts only
  from a run with that account (the coordinator makes it once: Site invite, Mailpit link).
- **M5:** the reused-slug Workspace and the neighbour are deleted through the API and both
  followed to `deleted` (halts fail the run).
- **L1/L4:** every Workspace made is cleaned up in `finally` and named in a `leftover` annotation
  (active: withdrawn, guests removed; pending: deletes itself; deleting: step, halt, last error).
- **L2:** the timeout message carries the job's last error. **L3:** README says
  `KAIJU_RETENTION_PAUSED` means a timeout. **L5:** status checked on every read; the poll
  tolerates 2 failed reads in a row. **L6/L7:** session team falls back to the stored team, then
  the first non-Registry team; member2's and the owner's restore never land on a throwaway.
- Helpers moved to `e2e/browser/tests/support/deletion.ts` (spec 320 lines).
- ac-2's objects, namespace and Bifrost checks (§8.1) rest on the server's verify step: `deleted`
  is written only after it passes, and its `step_completed` and `governance.workspace.deleted`
  rows are asserted.

## Coordinator: before running on gate1

```sql
ALTER DATABASE <db> SET kaiju.workspace_deletion_grace = '3 minutes';
-- right after the run (first step)
ALTER DATABASE <db> RESET kaiju.workspace_deletion_grace;
```

Read at request and approval (pg_db_role_setting), so no restart. Env: `KAIJU_BASE_URL`,
`KAIJU_USER`/`KAIJU_PW` (Site owner), `KAIJU_USER2`/`KAIJU_PW2` (member2), optionally
`KAIJU_LONE_USER`/`KAIJU_LONE_PW`; `npx playwright test workspace-deletion-full`.

## Docs

No guide change: a test-only change (browser spec and its README); nothing a member, admin or
in-sandbox agent sees or can do changes.

## Evidence (acceptance criteria → test or command output)

- `cd e2e/browser && npx tsc --noEmit -p .`: clean
- `pnpm exec eslint e2e/browser/tests/workspace-deletion-full.spec.ts`: clean; prettier clean
- `node scripts/rename/guard.mjs`: ok; `node scripts/check-site-wording.mjs`: ok
- ac-1..ac-5 on gate1: pending the coordinator's run
