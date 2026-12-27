# KOBE-937: Flaky "a replacement that does not come up fails the command `sandbox_failed`"

- **Status:** merged (PR #863)
- **Branch / worktree:** `kobe-937-sandbox-lifecycle-flake` in `../Kaiju-wt937`

## Root cause (test timing, not a product ordering bug)

The two KOBE-636 tests in `services/server/src/sandbox-lifecycle/sandbox-lifecycle.db.test.ts`
simulate an evicted pod with `sb.close(); await sb.waitClosed()`. That resolves when the _client_
sees the close; the server marks the `sandbox_connections` row closed (`registry.unregister`) a
little later. Under shard load the command was enqueued in between: `enqueueCommand` found the
connection still live, so the router never woke the sandbox, the stalled-wake path never ran, and
the command hit its 8 s deadline (`timeout`). The CI log confirms it: no wake, no "pod had ended"
and no "sandbox not ready" line for that test's team. The `SandboxClaim timed out` lines near it
belong to the earlier transient-retry tests (FakeProvider's `transientFailures`).

Reproduced deterministically by delaying `unregister` by 300 ms: both KOBE-636 tests fail exactly
as in CI (`timeout` after ~8.3 s; the first test's `sandbox.waking` poll times out).

The lifecycle (`lifecycle.ts`) and router order is correct: once the wake runs, a definite
`pod_failed` stall fails the command `sandbox_failed` at once. A command routed to a connection
that dies before answering times out like any unanswered command; that is existing behaviour, not
in this ticket's scope.

## Fix

Test only: helper `evicted(sb, w)` closes the socket and then polls until the server has marked
the connection row closed, before the command is sent. Passes with the 300 ms delay injected.

## Verification

- File passes 30 runs in a row (bounded loop), and with the injected unregister delay.
- `pnpm verify`; `pnpm --filter @kaiju/server test:db` for this file.

## Docs

No guide change: test-only fix, nothing a member, admin or agent sees changes.
