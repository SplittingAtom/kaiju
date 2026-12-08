# KOBE-939: Flaky test: server.db.test.ts listen EADDRINUSE (freePort race)

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-939-server-test-port-race` in `../Kaiju-wt939`
- **Depends on:** none

## Plan

Merge-queue run 48043711010 failed db-server (2/2) on an uncaught `listen EADDRINUSE` from the
sandbox listener: `freePort()` in `services/server/src/startup/server.db.test.ts` opened a port,
closed it and handed the number to the config (sandbox `targetPort`, `KAIJU_INTERNAL_PORT`); a
parallel test file could bind it before `startServer` did. Remove the race instead of retrying:
the listeners bind port 0 in the test.

## Decisions

- `freePort()` is gone. The test holds one port open for the whole file (`busy`) and points the
  configured sandbox `targetPort` and `KAIJU_INTERNAL_PORT` at it, so any listener that still
  bound its configured port fails loudly with EADDRINUSE (this is the regression check).
- Internal listener: the test sets `internalPort: 0` on the loaded `Config` (as it already did for
  `port`); no production change.
- Sandbox listener: **minimal production change.** Its port comes from the validated sandbox
  settings (`targetPort`, 1..65535, also rendered into NetworkPolicies), so 0 cannot go there.
  Added an optional `StartServerOptions.sandboxListenPort` (passed through
  `ListenersInput.sandboxListenPort`) that overrides `targetPort` for the listener only; unset in
  production, so behaviour there is unchanged. Tests pass 0.
- No test reads the sandbox/internal ports back (none connects to them), so the bound ports are
  not exposed on `RunningServer`.
- Other `services/server` tests: no other pick-then-release port helper (grep for
  `freePort`/`address().port` after `close`); the remaining `listen(0)` helpers keep their
  servers open. Nothing left over.
- User-facing docs: none. Test-only fix plus a test-only startup option; nothing a member, admin
  or in-sandbox agent sees changes.

## Open questions (for Chris or the coordinator)

- None. (Side note, not changed: the sandbox and internal listeners have no `error` handler, so a
  real port clash in production surfaces as an uncaught exception rather than a startup failure.)

## Evidence (acceptance criteria → test or command output)

- **Race reproduced (RED):** with the configured ports held busy and no override, the file ran
  6/6 tests but Vitest reported 4 unhandled `listen EADDRINUSE :::<busy port>` errors, the same
  failure as run 48043711010.
- **ac-1:** `server.db.test.ts` no longer pre-picks ports: main, internal and sandbox listeners
  bind port 0 (`port: 0, internalPort: 0`, `sandboxListenPort: 0`); with the busy port held, the
  file passes with no unhandled errors.
- **ac-2:** 30 consecutive runs of
  `vitest run -c vitest.db.config.ts src/startup/server.db.test.ts`: 30/30 passed, no unhandled errors (2026-12-08). The full db-server shard runs in CI.
- `pnpm verify` (2026-12-08): lint/typecheck/unit green; its db stage stopped on 2 failures in
  `services/model-gateway/src/two-replicas-site.db.test.ts` (site-wide budget timing, untouched
  package); that file passed 4/4 on its own right after. The other db suites were cut off by
  turbo, so the full db shards rely on CI.
