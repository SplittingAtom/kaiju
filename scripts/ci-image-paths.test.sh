#!/usr/bin/env bash
# Checks scripts/ci-image-paths.sh against the image workflows, with a fake `gh` (no network).
set -euo pipefail
cd "$(dirname "$0")/.."
script=scripts/ci-image-paths.sh
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fails=0
expect() { # <want> <args...>
  local want="$1" got
  shift
  got="$(PATH="$tmp/bin:$PATH" GITHUB_REPOSITORY=o/r "$script" "$@" 2>/dev/null)"
  if [ "$got" = "run=$want" ]; then echo "ok   run=$want: $*"; else echo "FAIL want run=$want, got '$got': $*"; fails=1; fi
}
fake_gh() { # <exit code> <file listing on stdout>
  mkdir -p "$tmp/bin"
  printf '#!/usr/bin/env bash\ncat %q\nexit %s\n' "$2" "$1" >"$tmp/bin/gh"
  chmod +x "$tmp/bin/gh"
}

printf 'docs/x.md\nREADME.md\n' >"$tmp/docs"
printf 'docs/x.md\nimages/sandbox/Dockerfile\n' >"$tmp/sandbox"
printf 'pnpm-lock.yaml\n' >"$tmp/lock"
: >"$tmp/empty"
seq -f 'docs/f%g.md' 300 >"$tmp/many"
seq -f 'docs/f%g.md' 299 >"$tmp/fewer"

for w in sandbox-image orbit-eval-image skill-scan-image; do
  wf=".github/workflows/${w}.yml"
  [ "$("$script" "$wf" --patterns | grep -c .)" -gt 3 ] || { echo "FAIL no paths in $wf"; fails=1; }
  "$script" "$wf" --patterns | grep -qx ".github/workflows/${w}.yml" || { echo "FAIL $wf does not list itself"; fails=1; }
  expect false "$wf" --files "$tmp/docs"
  expect true "$wf" --files "$tmp/empty"
done
wf=.github/workflows/sandbox-image.yml
expect true "$wf" --files "$tmp/sandbox"
expect true "$wf" --files "$tmp/lock"
expect false .github/workflows/skill-scan-image.yml --files "$tmp/lock"
fake_gh 0 "$tmp/docs";   expect false "$wf" --compare b h;  expect false "$wf" --pr 1
fake_gh 0 "$tmp/sandbox"; expect true "$wf" --compare b h;  expect true "$wf" --pr 1
fake_gh 1 "$tmp/docs";   expect true "$wf" --compare b h;   expect true "$wf" --pr 1
fake_gh 0 "$tmp/many";   expect true "$wf" --compare b h
fake_gh 0 "$tmp/fewer";  expect false "$wf" --compare b h;  expect false "$wf" --pr 1
fake_gh 0 "$tmp/empty";  expect true "$wf" --compare b h
exit "$fails"
