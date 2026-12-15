#!/usr/bin/env bash
# Whether a pull request or merge-queue entry changes any input of an image workflow
# (sandbox-image.yml and its siblings). The workflows run a small `changes` job that reads the
# workflow's own `on.push.paths` list (one list, so pull requests, the queue and main never drift;
# GitHub ignores `paths` on merge_group) and matches the changed files against it. Prints
# `run=true|false` (for $GITHUB_OUTPUT). When in doubt it says run=true: the file list could not
# be fetched, or it may be truncated (the compare API lists at most 300 files, a pull request's
# files at most 3000).
#   ci-image-paths.sh <workflow.yml> --patterns              print the patterns
#   ci-image-paths.sh <workflow.yml> --files <file>          match a list of changed files
#   ci-image-paths.sh <workflow.yml> --pr <number>           a pull request's files (gh api)
#   ci-image-paths.sh <workflow.yml> --compare <base> <head> a merge-queue entry's files (gh api)
set -euo pipefail

usage="usage: ci-image-paths.sh <workflow.yml> --patterns | --files <file> | --pr <n> | --compare <base> <head>"
workflow="${1:?$usage}"
mode="${2:?$usage}"

# The `paths:` list right under `on: push:` (two-space YAML indentation, as in every workflow here).
mapfile -t patterns < <(awk '
  /^on:/ { on = 1; next }
  on && /^[^ #]/ { on = 0 }
  on && /^  push:/ { push = 1; next }
  push && /^  [^ ]/ { push = 0 }
  push && /^    paths:/ { paths = 1; next }
  paths && /^    [^ ]/ { paths = 0 }
  paths && /^      - / { sub(/^      - /, ""); gsub(/["\047]/, ""); print }
' "$workflow")
[ "${#patterns[@]}" -gt 0 ] || { echo "no on.push.paths in ${workflow}" >&2; exit 1; }

run() { echo "run=$1 ($2)" >&2; echo "run=$1"; exit 0; }

files="$(mktemp)"
trap 'rm -f "$files"' EXIT
case "$mode" in
  --patterns) printf '%s\n' "${patterns[@]}"; exit 0 ;;
  --files) cp "${3:?$usage}" "$files"; limit="" ;;
  --pr)
    limit=3000
    gh api --paginate "repos/${GITHUB_REPOSITORY:?}/pulls/${3:?$usage}/files?per_page=100" \
      --jq '.[].filename' >"$files" || run true "could not list the pull request's files"
    ;;
  --compare)
    limit=300
    gh api "repos/${GITHUB_REPOSITORY:?}/compare/${3:?$usage}...${4:?$usage}" \
      --jq '.files[].filename' >"$files" || run true "could not compare ${3}...${4}"
    ;;
  *) echo "$usage" >&2; exit 2 ;;
esac

count="$(grep -c . "$files" || true)"
[ "$count" -gt 0 ] || run true "no changed files listed"
if [ -n "$limit" ] && [ "$count" -ge "$limit" ]; then run true "${count} files: the list may be truncated"; fi

# In [[ == ]] a `*` also matches `/`, so `images/sandbox/**` matches every file below it.
while IFS= read -r f; do
  [ -n "$f" ] || continue
  for p in "${patterns[@]}"; do
    # shellcheck disable=SC2053 # the pattern is meant to glob
    if [[ "$f" == $p ]]; then run true "${f} matches ${p}"; fi
  done
done <"$files"
run false "no changed file matches the workflow's paths"
