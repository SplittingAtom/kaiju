#!/usr/bin/env bash
# Whether a merge-queue entry changes any input of an image workflow (sandbox-image.yml and its
# siblings). GitHub ignores `paths` on merge_group, so these workflows run a small `changes` job
# that reads the workflow's own `on.push.paths` list and matches the entry's changed files against
# it; every other event runs the image job. Prints `run=true|false` (for $GITHUB_OUTPUT).
#   ci-image-paths.sh <workflow.yml> <changed-files-file>
#   ci-image-paths.sh <workflow.yml> --patterns     (print the patterns; for checks)
set -euo pipefail

workflow="${1:?usage: ci-image-paths.sh <workflow.yml> <changed-files-file>|--patterns}"
files="${2:?usage: ci-image-paths.sh <workflow.yml> <changed-files-file>|--patterns}"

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

if [ "$files" = --patterns ]; then printf '%s\n' "${patterns[@]}"; exit 0; fi

# In [[ == ]] a `*` also matches `/`, so `images/sandbox/**` matches every file below it.
while IFS= read -r f; do
  [ -n "$f" ] || continue
  for p in "${patterns[@]}"; do
    # shellcheck disable=SC2053 # the pattern is meant to glob
    if [[ "$f" == $p ]]; then echo "run=true (${f} matches ${p})" >&2; echo "run=true"; exit 0; fi
  done
done <"$files"
echo "run=false (no changed file matches the workflow's paths)" >&2
echo "run=false"
