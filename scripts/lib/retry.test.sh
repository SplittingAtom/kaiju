#!/usr/bin/env bash
# Self-test of scripts/lib/retry.sh (KOBE-980). Run: scripts/lib/retry.test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=retry.sh
source scripts/lib/retry.sh

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
errors=0
check() { # name expected actual
  if [[ "$2" == "$3" ]]; then echo "  pass $1"; else echo "  FAIL $1: expected [$2], got [$3]"; errors=$((errors + 1)); fi
}
RETRY_SLEEP="record_sleep"
record_sleep() { echo "$1" >>"$T/sleeps"; }
# flaky <file> <failures>: fails <failures> times, then succeeds; counts calls in <file>.
flaky() {
  local calls
  calls=$(($(cat "$1" 2>/dev/null || echo 0) + 1))
  echo "$calls" >"$1"
  ((calls > $2))
}

retry 3 10 flaky "$T/a" 2 2>/dev/null && rc=0 || rc=$?
check "succeeds on the third try" "0" "$rc"
check "three calls" "3" "$(cat "$T/a")"
check "waits double" "10 20" "$(tr '\n' ' ' <"$T/sleeps" | sed 's/ $//')"

rm -f "$T/sleeps"
retry 3 1 flaky "$T/b" 5 2>"$T/err" && rc=0 || rc=$?
check "gives up after three tries" "1" "$rc"
check "no fourth call" "3" "$(cat "$T/b")"
check "says so" "1" "$(grep -c '^error: failed 3 times' "$T/err")"

retry 3 1 true && rc=0 || rc=$?
check "no retry when the first try works" "0" "$rc"

if ((errors)); then
  echo "retry self-test: $errors FAILED"
  exit 1
fi
echo "retry self-test: all passed"
