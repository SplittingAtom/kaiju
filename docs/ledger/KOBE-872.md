# KOBE-872: publish.yml Trivy HIGH gate fails on every service image since 2026-11-26

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (PR #787)
- **Branch / worktree:** `kobe-872-publish-gate` in `../Kaiju-wt872`
- **Depends on:** none

## Root cause (ac-1): confirmed, a stale cached `apt-get upgrade` layer

- Publish run 47288577833 (2026-12-04, main 9d78c823): in all six image jobs the runtime stage's
  `RUN apt-get update && apt-get upgrade ...` step logs `#14 CACHED` (web `stage-1 2/10`, services
  `stage-1 2/5`; sandbox `stage-3 2/23` too). The gate then finds libpam 1.5.2-6+deb12u2, zlib1g
  1:1.2.13.dfsg-1 and libzstd1 1.5.4+dfsg2-5, the versions of the pinned base `node:24-slim@dc26ae92`.
- `gh cache list`: the ~48–53 MiB buildkit blobs those jobs restore were created 2026-11-20 and last
  used 2026-12-04, i.e. the upgrade layer dates from before Debian's fixes (last green publish:
  2026-11-26 06:03Z).
- Why: the cache key of that RUN is its text plus its parent (the digest-pinned base), and neither
  changed; BuildKit never re-ran apt. `cache-to` is only on the push step, which the red gate
  skips, so nothing newer was written either.
- The current `node:24-slim` (`f3690d9d`, Node 24.23.0, Debian 12.15) still ships the vulnerable
  versions, so a digest bump alone would not fix it: the upgrade must actually run.
- A fresh build of the same Dockerfiles on compute3 (no cache for that layer) installs the fixed
  versions and passes the gate (Evidence below), which refutes any other cause.

## Fix

- `ARG KAIJU_APT_REFRESH=""` immediately before the runtime stage's apt RUN in `services/Dockerfile`,
  `apps/web/Dockerfile`, `images/sandbox/Dockerfile` and `images/orbit-eval/Dockerfile`: a changed
  value misses the cache for that RUN and later layers only; the build stage (pnpm fetch, turbo build)
  stays cached (ac-2).
- `scripts/apt-refresh-date.sh` writes `date=<YYYY-MM-DD>`: the UTC day the workflow run was
  **created** (Actions API, curl + jq since the self-hosted runner image has no gh), so a re-run of
  one run gets the same arg and reuses its layers, like build-info's commit date. Falls back to
  today's UTC date (with a warning) if the API can't be read. No `date -d` (BSD date on the Macs).
- `publish.yml` (both the scan build and the push build) and `e2e.yml` (image job, which reads
  publish's cache scopes) pass `KAIJU_APT_REFRESH=${{ steps.apt-refresh.outputs.date }}`; both jobs
  get `actions: read` for the run lookup.
- `ws` `^8.22.0` → `^8.23.0` in server and sandbox-agent (gate finding above), lockfile and
  `THIRD_PARTY_LICENSES.md` regenerated.
- `NODE_IMAGE` refreshed to `node:24-slim@sha256:f3690d9da7fc…` (Node 24.22.3 → 24.23.0) in both
  Dockerfiles (ac-3).

## Decisions

- Daily, not per run: per-run would rebuild the upgrade layer and everything after it on every push
  and PR; daily bounds staleness to one day, which is what the gate needs.
- Run creation day, not commit date: a `workflow_dispatch` or a later re-run on an old commit should
  still get today's packages; commit date would pin them to the merge day.
- ac-5: sandbox (publish, gha cache, CRITICAL gate) and orbit-eval (e2e, gha cache-from) had the same
  cached `apt-get upgrade` and get the arg. skill-scan has no `apt-get upgrade` and is built only with
  plain `docker build` on fresh hosted runners (no persistent layer cache), as are
  `sandbox-image.yml` and `orbit-eval-image.yml`: not affected, unchanged. ci.yml builds no images.
- ac-6: no `.trivyignore`, gate severities unchanged.
- Docs: operator/CI only. Members, admins and in-sandbox agents see nothing new, so `docs/guide`
  needs no change; image behavior is unchanged (newer Debian patch levels and Node 24.23.0 only), so
  no `docs/install.md` upgrade note.

## Open questions (for Chris or the coordinator)

- The gate1 deploy script (`~/.kobe-coord/deploy-gate1.sh`, outside the repo) builds with plain
  `docker build` on compute2/3, whose local layer cache can hold a stale upgrade layer the same way.
  Pass `--build-arg KAIJU_APT_REFRESH=$(date -u +%F)` there.

## Evidence (acceptance criteria → test or command output)

- ac-1: above (run 47288577833 log, `CACHED` lines; cache blob dates; local rebuild).
- ac-2, ac-3, ac-5 (workflow/Dockerfile wiring): `apps/web/lib/build/apt-refresh-images.test.ts`
  (arg declared once, immediately before the runtime apt RUN, in the four Dockerfiles; node:24-slim
  digest moved; publish passes it to both builds, e2e to its build; the script's date output).
- ac-4 (local): compute3, Docker 29 BuildKit, `--build-arg KAIJU_APT_REFRESH=2026-12-04`, Trivy
  0.70.0 (`image --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1`):
  server, mcp-proxy, egress-proxy, model-gateway, web: **0 fixable HIGH/CRITICAL, gate passes**
  (exit 0); each has libpam 1.5.2-6+deb12u3, zlib1g 1:1.2.13.dfsg-1+deb12u1, libzstd1
  1.5.4+dfsg2-5+deb12u1. The first pass also found `ws` 8.22.0 in server (CVE-2026-140009, HIGH,
  fixed 8.23.0, new in the Trivy DB since the 07:24Z publish run): bumped to `^8.23.0` (8.23.1) in
  `services/server` and `services/sandbox-agent`; happy-dom (dev only, not in any image) keeps its
  own pin. One web build failed once in `pnpm install`/turbo with no change; the rebuild passed.
  Test images and build cache removed from compute3 afterwards.
- ac-4 (real): only the first `publish` run on main after merge proves the gate and the ghcr push;
  publish does not run on pull requests.
