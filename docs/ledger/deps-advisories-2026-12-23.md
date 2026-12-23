# Dependency advisory fixes (2026-12-23)

Chris 2026-12-23 (KOBE-1050 Q2, Q7): fix the flagged advisories in one PR now, and swap busboy.

- **pnpm 12.8.1 → 12.30.1** (GHSA-jg5c-8mvg-5wph, global-virtual-store escape, critical):
  `packageManager`, `ARG PNPM_VERSION` in services/, apps/web and images/sandbox Dockerfiles,
  README/CLAUDE.md `npx pnpm@…` hints, inventory row. Lockfile re-written by the new pnpm (same
  resolution apart from the packages below).
- **better-auth + @better-auth/passkey 1.7.14 → 1.7.31** (GHSA-q747-mqgr-4gh7; the phone-number
  plugin, unused by Kaiju). better-auth-single-core.test.ts still green (one core).
- **hono ^4.13.16 → ^4.13.28** (GHSA-fchq-xxfc-3c5m; the AWS Lambda adapter, unused).
- **es-toolkit ≥1.53.1** via a workspace override (GHSA-mc5p-3gj7-h877, through mermaid 12).
- **busboy 1.6.0 → @fastify/busboy 3.2.7** (busboy unmaintained since 2022; MIT fork by the
  Fastify organisation). `services/server/src/uploads/parse.ts` uses the fork's 0.x event shape
  (positional `field`/`file` arguments, `finish` instead of `close`, `defCharset`); new
  `parse.test.ts` (6 tests: one file, UTF-8 name, extra file, repeated field, no file, not
  multipart). `@types/busboy` dropped (the fork ships types).

Tests: telemetry 123, mcp-proxy 353, server 5551 (unit) + auth/sso and uploads/workspace DB
suites, web 5716; licence check passes.

release-note: none: dependency security updates, no change members see.

**pnpm 12.30 lockfile verification:** the image builds' frozen install refused
`mermaid@12.4.0` because its snapshot linked (`link:`) to `tools/elkjs-stub` on the host
(ERR_PNPM_LOCAL_SUBDEP_NOT_ALLOWED: the new pnpm's own security check). The KOBE-861 override is
now `elkjs: "file:./tools/elkjs-stub"`: the stub is copied into the store, mermaid still resolves
it (mermaid.test.ts pins that, path check widened), no elkjs from the registry.
