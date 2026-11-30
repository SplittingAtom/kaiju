# KOBE-822: Two Dependabot bumps dropped from KOBE-821: jose 6.2.18 and @assistant-ui/react 0.15.37

- **Status:** in review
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
  A. The passkey plugin's `verify-authentication` wraps its body in
  `catch (e) { if (e instanceof APIError) throw e; ... throw APIError.from("BAD_REQUEST",
AUTHENTICATION_FAILED) }` with `APIError` from core copy B, so the `instanceof` failed and the
  403 became 400. Password and TOTP sign-ins run inside better-auth (copy A) and kept their 403.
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
- `THIRD_PARTY_LICENSES.md` regenerated (jose row 6.2.12 -> 6.2.18, MIT).

## User guide

No change to `docs/guide`: nothing a member, admin or agent sees or can do changes. jose is a
server dev dependency and a transitive auth dependency; the deactivated-account message is the same
as before the bump.

## Evidence

- Before the fix (Dependabot's lockfile): `account-lifecycle.db.test.ts` 1 failed / 18 passed
  (`expected 400 to be 403`); `better-auth-single-core.test.ts` fails.
- After: `vitest.db.config.ts src/users/account-lifecycle.db.test.ts src/auth/` 60 passed;
  `vitest run src/auth` 116 passed; server typecheck clean; `pnpm license:check` passes.
