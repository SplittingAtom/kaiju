# shellcheck shell=bash disable=SC2034 # `failed` and `xfailed` belong to the sourcing harness
# Helpers shared by the gate harnesses (e2e/gate1.sh, gate2.sh, gate3.sh); sourced, not run.
# Expects: KUBECTL, NS, RELEASE, SERVER, CLIENT_JS (the harness client's source), `failed` and PODS.
ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; failed=1; }
# The evidence a failed check prints: the lines of the key its regex anchors on (`^key=...`), else
# the output's last three lines. A long line keeps its start and its end (an agent prompt or a
# skills list sits at the end of the system prompt the model echoes).
got() { # regex actual-output
  local key="" line lines=""
  [[ "$1" =~ ^\^([A-Za-z0-9_][A-Za-z0-9_\ .-]*)= ]] && key=${BASH_REMATCH[1]}
  if [[ -n "$key" ]]; then
    while IFS= read -r line; do [[ "$line" == "$key="* ]] && lines+="$line"$'\n'; done <<<"$2"
  fi
  [[ -n "$lines" ]] || lines=$(tail -3 <<<"$2")
  awk '{ if (length($0) > 1600) print substr($0, 1, 400) " …[" length($0) - 1600 " chars]… " substr($0, length($0) - 1199); else print }' <<<"${lines%$'\n'}"
}
# Here-strings, not pipes: `grep -q` and `head` stop reading at the first match, and with pipefail
# the writer's SIGPIPE ("printf: write error: Broken pipe") turned a passing check into a FAIL.
contains() { # name, regex, actual output: passes when some line matches regex
  if grep -Eq "$2" <<<"$3"; then ok "$1"; else fail "$1: got [$(got "$2" "$3")]"; fi
}
# The run's last line is its verdict, and its exit status agrees (KOBE-232): `verdict` prints the
# verdict line; a harness that stops before it (set -e, an unbound variable, an early `exit`)
# prints "<label>: FAILED (stopped early ...)" from its EXIT trap through `verdict_on_exit`.
GATE_VERDICT_DONE=0
GATE_ERR_AT=""
# The last command that failed where set -e applies (its source text, unexpanded): where it stopped.
trap 'GATE_ERR_AT="line $LINENO: ${BASH_COMMAND:0:200}"' ERR
verdict() { # line → printed as the run's verdict
  echo "$1"
  GATE_VERDICT_DONE=1
}
verdict_on_exit() { # exit-status label: the FAILED verdict for a run that ended without one
  if [[ "$1" != 0 && "$GATE_VERDICT_DONE" != 1 ]]; then
    echo "$2: FAILED (stopped early, exit $1${GATE_ERR_AT:+, at $GATE_ERR_AT})"
  fi
}
field() { sed -n "s/^$1=//p" <<<"$2" | sed -n 1p; } # key, output → value
# An expected failure (KOBE-231): a check of a criterion the product does not meet yet, filed as a
# product failure. It stays and runs. While the product fails it, it prints XFAIL with the reason
# and does not fail the run (CI stays green), except under KAIJU_GATE_STRICT=1 (a sign-off run),
# where it is an ordinary FAIL. Once it passes it prints XPASS and fails, so the marker goes.
xfailed=0
xcontains() { # name, regex, actual output, reason (the filed failure)
  if grep -Eq "$2" <<<"$3"; then
    echo "XPASS $1: passes now, remove its expected-fail marker ($4)"
    failed=1
  elif [[ "${KAIJU_GATE_STRICT:-0}" == 1 ]]; then
    fail "$1: got [$(got "$2" "$3")] ($4)"
  else
    echo "XFAIL $1: got [$(got "$2" "$3")] ($4)"
    xfailed=$((xfailed + 1))
  fi
}
until_ok() { # seconds command... → succeeds as soon as the command does, fails after `seconds`
  local deadline=$((SECONDS + $1))
  shift
  until "$@"; do
    ((SECONDS >= deadline)) && return 1
    sleep 2
  done
}

# The fake model upstream e2e/run.sh deployed (and removed on exit): the catalog's providers point
# at llm.kaiju-e2e-llm.svc, so recreate it from the installed model-gateway image when it is gone.
ensure_fake_llm() {
  local ns=kaiju-e2e-llm image phase
  # e2e/run.sh deletes the namespace on exit (`--wait=false`): it may still be terminating here,
  # with its Service listed but its pod on the way out. Wait for it to go, then recreate.
  phase=$($KUBECTL get namespace "$ns" -o jsonpath='{.status.phase}' 2>/dev/null || true)
  if [[ "$phase" == Terminating ]]; then
    $KUBECTL wait --for=delete "namespace/$ns" --timeout=240s >/dev/null 2>&1 || true
    phase=""
  fi
  if [[ "$phase" == Active && "$($KUBECTL -n "$ns" get pod llm -o jsonpath='{.status.phase}' 2>/dev/null)" == Running ]]; then
    return
  fi
  image=$($KUBECTL -n "$NS" get "$SERVER" -o jsonpath='{.spec.template.spec.containers[?(@.name=="server")].image}' | sed 's/kaiju-server/kaiju-model-gateway/')
  $KUBECTL delete pod llm -n "$ns" --ignore-not-found --wait=true >/dev/null 2>&1 || true
  $KUBECTL create namespace "$ns" --dry-run=client -o yaml | $KUBECTL apply -f - >/dev/null
  $KUBECTL -n "$ns" run llm --restart=Never --image="$image" --image-pull-policy=IfNotPresent --labels=app=llm \
    --command -- node dist/testing/fake-llm-main.js >/dev/null
  $KUBECTL -n "$ns" get svc llm -o name >/dev/null 2>&1 \
    || $KUBECTL -n "$ns" expose pod llm --port=80 --target-port=8080 --name=llm >/dev/null
  $KUBECTL -n "$ns" wait --for=condition=Ready pod/llm --timeout=180s >/dev/null 2>&1 || true
  PODS+=("-n $ns llm")
}
# What the model-gateway shim refused lately (status, error type, run): printed when a chat failed.
shim_refusals() {
  $KUBECTL -n "$NS" logs -l app.kubernetes.io/component=model-gateway --tail=-1 --since=15m 2>/dev/null \
    | grep -E '"status":(4|5)[0-9][0-9]' | sed -E 's/.*"call":(\{[^}]*\}).*/     shim: \1/' | tail -12
}
client() { # json config → the harness step's output (inside a server pod, through the Service)
  # The script goes over stdin: as an argument (node -e) it outgrew Linux's 128 KiB limit for one
  # argument (MAX_ARG_STRLEN) once gate7 concatenated four clients.
  printf '%s' "$CLIENT_JS" |
    $KUBECTL -n "$NS" exec -i "$SERVER" -c server -- node --input-type=module - "$1" 2>&1 || true
}

