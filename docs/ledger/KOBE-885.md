# KOBE-885: Override cross-spawn to >= 7.1.0 inside the sandbox Pi install

- **Status:** merged (PR #791)
- **Branch / worktree:** `kobe-885-cross-spawn` in `../Kaiju-wt885`

## Plan

Trivy fails the sandbox image on `cross-spawn` 7.0.6 (CVE-2026-137199 CRITICAL, CVE-2026-137198
HIGH; fixed in 7.1.0) from `images/sandbox/pi/package-lock.json`. Same fix as KOBE-519 (undici):
an npm `overrides` pin in `images/sandbox/pi/package.json`, lock regenerated with npm 12.2.2 (the
Dockerfile's `NPM_VERSION`), `npm install --package-lock-only --ignore-scripts`.

## Decisions

- Pinned exactly to `7.1.2`, the latest 7.x patch (7.1.0 carries the fix; 7.1.1/7.1.2 are patches
  with the same dependencies). 8.0.0 is a major and not taken.
- Lockfile diff: only the `node_modules/cross-spawn` entry (version, resolved, integrity).
- `test-image.sh` gains a check that Pi's cross-spawn is >= 7.1.0, so a Pi bump cannot bring the
  old version back.
- Licence unchanged (MIT); `third-party-licenses.json` and `THIRD_PARTY_LICENSES.md` refreshed
  (one version line each).
- **Docs:** no guide change. Members, admins and in-sandbox agents see and can do nothing
  different; only a transitive npm package version inside the image changes.

## Open questions

- None.

## Evidence

- **ac-1:** `images/sandbox/pi/package.json` overrides `cross-spawn: 7.1.2`; the lock (npm 12.2.2,
  `--package-lock-only --ignore-scripts`) changes only that entry.
- **ac-3:** image built on the remote amd64 host; `test-image.sh` 91/91 ok, including the new
  cross-spawn check. `collect-licenses.sh` + `image-report` refreshed the report: cross-spawn
  7.0.6 -> 7.1.2, and a stale `ws` row (KOBE-872 moved kaiju-sandbox-agent to ws 8.23.1 without
  refreshing this report; Pi keeps 8.22.0). `pnpm licenses:update`; `pnpm license:check` passes.
- **ac-2 (local):** Trivy (`--scanners vuln --ignore-unfixed`) on the built image: CRITICAL 0
  (gate exit 0), cross-spawn no longer listed; 21 fixable HIGH remain (report-only step, outside
  this ticket). CI on the PR: see the PR.
