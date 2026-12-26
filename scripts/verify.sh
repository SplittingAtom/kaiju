#!/usr/bin/env bash
# `pnpm verify` (KOBE-927): the checks for what this branch changed against origin/main, plus
# every repo-wide guard. `pnpm verify:full` runs everything (the coordinator, gates, and anything
# the plan cannot scope); this script falls back to it whenever the plan says FULL.
#
# Affected only: prettier on the changed files; lint, typecheck and test for the affected
# packages and their dependants (scripts/affected/plan.mjs) plus @kaiju/db (its tests are the
# repo-wide guards, KOBE-823); with KAIJU_TEST_DATABASE_URL set, test:db for the affected packages
# with Postgres suites, and @kaiju/db's catalog check, cross-team probe suite and team-deleting
# guards always; then the guards that scan the whole tree, always.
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
node --test scripts/rename/rename.test.mjs scripts/affected/plan.test.mjs scripts/check-release-note.test.mjs scripts/deps/parse.test.mjs scripts/eslint/no-test-sleep.test.mjs scripts/web-routes.test.mjs
# KOBE-1000: a guide change comes with a release note (or `release-note: none` in its ledger).
node scripts/check-release-note.mjs

# shellcheck disable=SC2046,SC2086
pnpm exec turbo run lint typecheck test $(filters $KAIJU_PLAN_TEST)
if [ -n "${KAIJU_TEST_DATABASE_URL:-}" ]; then
  if [ -n "$KAIJU_PLAN_TEST_DB" ]; then
    # shellcheck disable=SC2046,SC2086
    pnpm exec turbo run test:db $(filters $KAIJU_PLAN_TEST_DB)
  fi
  case " $KAIJU_PLAN_TEST_DB " in
    *" @kaiju/db "*) ;; # its whole test:db ran above
    *)
      # The RLS catalog check, cross-team probe suite and team-deleting guards, always
      # (lib.mjs DB_GUARD_FILES; the rest of @kaiju/db's test:db needs a change in its graph).
      pnpm exec turbo run build --filter='@kaiju/db^...' --output-logs=errors-only
      # shellcheck disable=SC2086
      (cd packages/db && pnpm exec vitest run -c vitest.db.config.ts $KAIJU_PLAN_DB_GUARD_FILES)
      ;;
  esac
fi
pnpm license:check
