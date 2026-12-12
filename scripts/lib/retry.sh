# shellcheck shell=bash
# Bounded retry for flaky infrastructure commands (KOBE-980: `docker restart` of a k3d node failed
# once with "tried to kill container, but did not receive an exit event"). Bash 3.2 compatible.

# retry <attempts> <first delay, s> <command...>: runs the command until it succeeds, at most
# <attempts> times, doubling the delay between tries; fails with the last try.
# RETRY_SLEEP replaces `sleep` (tests).
retry() {
  local attempts=$1 delay=$2 n=1
  shift 2
  until "$@"; do
    if ((n >= attempts)); then
      echo "error: failed ${attempts} times: $*" >&2
      return 1
    fi
    echo "warning: try ${n} of ${attempts} failed: $*; again in ${delay}s" >&2
    ${RETRY_SLEEP:-sleep} "$delay"
    n=$((n + 1))
    delay=$((delay * 2))
  done
}
