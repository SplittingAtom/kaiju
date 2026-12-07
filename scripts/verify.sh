#!/usr/bin/env bash
# `pnpm verify` (KOBE-927): the checks for what this branch changed against origin/main, plus
# every repo-wide guard. `pnpm verify:full` runs everything (the coordinator, gates, and anything
# the plan cannot scope); this script falls back to it whenever the plan says FULL.
#
# Affected only: prettier on the changed files; lint, typecheck and test for the affected
# packages and their dependants (scripts/affected/plan.mjs) plus @kaiju/db (its tests are the
# repo-wide guards, KOBE-823); test:db for the affected packages with Postgres suites plus
# @kaiju/db (catalog check, cross-team probe suite) when KAIJU_TEST_DATABASE_URL is set; then the
# guards that scan the whole tree, always.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

scripts/check-test-db-env.sh

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
node scripts/affected/plan.mjs --shell --files-out "$tmp/files" > "$tmp/plan"
# shellcheck disable=SC1091
. "$tmp/plan"

if [ "$KAIJU_PLAN_FULL" = true ]; then
  exec pnpm run verify:full
fi

filters() { for p in "$@"; do printf -- '--filter=%s\n' "$p"; done; }

# Formatting is per file: the changed files are all that can need it (a prettier config change is
# outside every package, so the plan is FULL then).
if [ -s "$tmp/files" ]; then
  xargs -0 pnpm exec prettier --write --ignore-unknown --log-level warn < "$tmp/files"
fi

# The guards that scan the whole tree, first: they are quick.
scripts/check-public-hygiene.sh
scripts/check-site-wording.mjs
node scripts/rename/guard.mjs
node --test scripts/rename/rename.test.mjs scripts/affected/plan.test.mjs

# shellcheck disable=SC2046,SC2086
pnpm exec turbo run lint typecheck test $(filters $KAIJU_PLAN_TEST)
if [ -n "${KAIJU_TEST_DATABASE_URL:-}" ]; then
  # shellcheck disable=SC2046,SC2086
  pnpm exec turbo run test:db $(filters $KAIJU_PLAN_TEST_DB)
fi
pnpm license:check
