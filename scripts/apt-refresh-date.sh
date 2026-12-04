#!/usr/bin/env bash
# KOBE-872: writes `date=<YYYY-MM-DD>` to $GITHUB_OUTPUT, the UTC day the current workflow run was
# created. Workflows pass it to the image builds as --build-arg KAIJU_APT_REFRESH, declared right
# before each image's `apt-get upgrade`, so that layer rebuilds at least daily instead of being
# reused from the GitHub Actions layer cache forever (its RUN text and base digest never change).
# The run's creation time, not the clock: a re-run of the same run builds the same arg and reuses
# the layers it cached. Outside a run, or if the API can't be read, today's UTC date.
#
# Env: GITHUB_OUTPUT (required); KAIJU_RUN_CREATED_AT (an ISO 8601 UTC time, wins); otherwise
# GH_TOKEN with GITHUB_API_URL, GITHUB_REPOSITORY and GITHUB_RUN_ID to read the run's created_at.
# curl + jq, not gh: the self-hosted runner image (ci/runners) has no gh CLI.
set -euo pipefail

: "${GITHUB_OUTPUT:?GITHUB_OUTPUT must be set}"

created="${KAIJU_RUN_CREATED_AT:-}"
if [ -z "${created}" ] && [ -n "${GH_TOKEN:-}" ] && [ -n "${GITHUB_RUN_ID:-}" ]; then
  created=$(curl -fsSL --retry 3 -H "Authorization: Bearer ${GH_TOKEN}" \
    -H "Accept: application/vnd.github+json" \
    "${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}" |
    jq -r '.created_at // empty') || created=""
  if [ -z "${created}" ]; then
    echo "::warning::could not read this run's created_at; using today's UTC date"
  fi
fi

# GitHub reports UTC times (`...Z`); the day is the first ten characters. No `date -d`: BSD date
# (the dev Macs) lacks it.
if [[ "${created}" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2})T[0-9:.]+Z$ ]]; then
  day="${BASH_REMATCH[1]}"
else
  [ -z "${created}" ] || echo "::warning::unexpected run created_at '${created}'; using today's UTC date"
  day=$(date -u +%F)
fi
echo "date=${day}" >> "${GITHUB_OUTPUT}"
