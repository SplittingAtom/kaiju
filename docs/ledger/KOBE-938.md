# KOBE-938: Workspace switch reads the thread lists' wire casing

- **Status:** merged (PR #865)
- **Found by:** `e2e/browser/tests/workspace-switch.spec.ts` on gate1 (`local-452a3e73de5d`, the W3
  deploy): switching back to a Workspace with a conversation opened a new one (`/`, no `?thread=`).

## Cause

`latestThreadIn()` (`apps/web/lib/shell/workspace-switch.ts`, KOBE-933) read `GET /v1/threads?limit=1`
and `/v1/threads/pinned?limit=1` with a raw `res.json()` typed as the camelCase `ThreadPage`. The
server answers snake_case (`thread_id`, `last_activity_at`), so `newest?.threadId` was undefined,
`.toLowerCase()` threw, `openWorkspace()` caught it as a failed read and opened a new conversation
every time. The unit tests built camelCase rows, so they passed. Traced in the browser: the
`limit=1` read returned the expected thread, then the page loaded `/`.

## Fix

`camelizeKeys` the list response (`lib/api/casing`), as every other client read does. The unit tests
now build rows in the wire casing (they failed 4 of 11 before the fix).

## Verification

- `apps/web` `lib/shell/workspace-switch.test.ts`: 11 passed (4 failed before the fix).
- `pnpm verify`.
- gate1 browser spec after the next deploy (ac-2).

## Docs

No guide change: the guide already describes the intended behaviour (KOBE-933); this makes it true.
