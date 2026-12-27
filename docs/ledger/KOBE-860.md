# KOBE-860: Dependency major bump: happy-dom 20 -> 21 (web test environment) (Dependabot #419)

- **Status:** merged (PR #769)
- **Branch / worktree:** `group-174-kobe-860-happydom21` in `../Kobe-g174`
- **Depends on:** KOBE-822 (lane order); Dependabot PR #419 (20.14.5 -> 21.0.4)
- **Migrations / endpoints:** none.

## Acceptance criteria

- **ac-1 Breaking changes listed with what Kaiju changed.** See Breaking changes below.
- **ac-2 Bump applied, suites green.** The bump was already on main: KOBE-691 (commit
  `7c879ce63`, security refresh, 2026-11-20) moved `apps/web` to `happy-dom ^21.0.4`, and the
  lockfile resolves 21.0.4 (the current `latest`). `apps/web` is the only workspace package that
  uses happy-dom. Run on this branch (main `9fd429729`) with 21.0.4 installed:
  - `apps/web` vitest: 494 files, 4571 tests passed.
  - `@kaiju/web` typecheck and lint: clean.
  - `pnpm licenses:update`: inventory up to date (`THIRD_PARTY_LICENSES.md` already lists
    happy-dom 21.0.4, MIT, dev-only); `pnpm license:check`: passes (only the known multidict
    6.9.1 pending-gate-review warnings from KOBE-691).
  - No image changes (happy-dom is a dev dependency, not shipped in the web image).
- **ac-3 User guide evaluated: no change.** happy-dom is a dev-only test environment for the web
  unit tests. Nothing a member, admin or in-sandbox agent sees or can do changes, and it is not a
  sandbox package, so the agents' Python environment pages are unaffected.
- **ac-4 Dependabot PR #419:** left to the coordinator to close (its change is already on main).

## Breaking changes

Upstream release notes v21.0.0 to v21.0.4 (21.0.1 to 21.0.4 are patch/security fixes).

1. **CSS file and iframe page loading are off by default (v21.0.0, SSRF fix).**
   `<link rel="stylesheet">` and `<iframe src>` no longer fetch anything unless the window is
   created with `enableCSSFileLoading` / `enableIframePageLoading`; `disableCSSFileLoading` is
   deprecated.
   - **Kaiju change: none.** Kaiju never set `disableCSSFileLoading` (the only happy-dom option
     is `width`/`height` in `apps/web/vitest.config.ts`), and no web test depends on a loaded
     iframe document or external stylesheet: the app-frame, artifact, notebook and connector
     template tests assert on the iframe element (src, sandbox, postMessage bridge), whose
     `src` points at `http://localhost:3000/...`, where nothing listens in tests anyway. The
     new default is the better one for us (no test reaches the network through an iframe), so
     the old behaviour was deliberately not re-enabled.
   - **Visible effect:** happy-dom now logs a `NotSupportedError` ("Failed to load iframe page
     ... Iframe page loading is disabled") to stderr each time a test mounts a frame (141 lines
     in a full run). It is log noise only; no test fails on it.
2. **Patch-level security fixes (21.0.2 to 21.0.4):** server-renderer proxy SSRF, no
   `Authorization` header forwarded across redirects, ESM compiler code injection, opaque-origin
   `data:` iframes isolated from their parent. **Kaiju change: none** (Kaiju does not use the
   server renderer, the ESM compiler, or `data:` frames that reach their parent in tests).

## Notes

- The `ECONNREFUSED 127.0.0.1:3000` / `::1:3000` errors in the web run's stderr come from
  `components/me/my-agents.test.tsx` (and a few admin/skills tests) and are not caused by the
  bump: the same file gives the same 40 lines on happy-dom 20.14.6 (checked by temporarily
  installing it). Tests pass; noted as a possible clean-up, not part of this ticket.
