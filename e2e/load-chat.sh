#!/usr/bin/env bash
# Chat load test (KOBE-966): N members in two Workspaces each run M chat sessions at once for a
# fixed time against an installed Kaiju, on the real path (server, sandboxes, Pi, model gateway,
# Bifrost) with a stub model that streams canned answers, so no model tokens are spent and the
# database, not the model, is what is loaded. Reports p50/p95/p99 of the API and streaming
# latencies, errors, and Postgres' peak connections, lock waits and transaction rate (sampled every
# second). docs/install.md "Postgres sizing" records what the default tier was measured at.
#
#   KAIJU_LOAD_NS=<release namespace> KAIJU_LOAD_RELEASE=<release> \
#   KAIJU_LOAD_OWNER_EMAIL=... KAIJU_LOAD_OWNER_PASSWORD=... e2e/load-chat.sh
#
# Steps (KAIJU_LOAD_STEPS, default "stub fixtures load"):
#   stub      the stub model: pod `llm` in namespace kaiju-load-llm (the install's model-gateway
#             image, dist/testing/fake-llm-main.js), a keyless OpenAI-compatible Site provider
#             `load-stub` and catalog alias `load-stub`. Bifrost must be allowed to reach it:
#               bifrost.networkPolicy.extraEgress: [{to: [{namespaceSelector: {matchLabels:
#                 {kubernetes.io/metadata.name: kaiju-load-llm}}}], ports: [{protocol: TCP, port: 8080}]}]
#   fixtures  members load-<a|b><n>@load.test, Workspaces load-a and load-b (KAIJU_LOAD_WORKSPACES), the stub model as
#             their default (re-runnable: existing ones are reused, deactivated ones reactivated)
#   load      the measured run (a warm-up turn per member first wakes the sandboxes, unmeasured).
#             Every answer must be the stub's canned text: a warm-up that is not aborts the run,
#             and a measured one stops every session, so a real (paid) model is never loaded.
#   cleanup   deactivates the members, removes the stub alias and provider, asks for the deletion
#             of Workspaces load-a and load-b (a second Site admin approves it in the Site console;
#             their sandboxes and volumes go with them), and removes the stub's namespace. Remove
#             the Bifrost egress rule from the Helm values yourself.
#
# The members' password: KAIJU_LOAD_PASSWORD, else one generated on the first run and kept in
# KAIJU_LOAD_STATE_DIR (default ~/.kaiju-load, mode 600), never printed.
#
# Knobs: KAIJU_LOAD_MEMBERS (10), KAIJU_LOAD_SESSIONS per member (3), KAIJU_LOAD_DURATION_S (300),
# KAIJU_LOAD_LINES per answer (40, one every 60 ms), KAIJU_LOAD_THINK_MS between turns (3000),
# KAIJU_LOAD_RAMP_S (20), KAIJU_LOAD_P95_TURN_MS (30000: the turn p95 budget asserted),
# KAIJU_LOAD_CONN_SHARE (0.8: peak connections must stay below this share of max_connections),
# KAIJU_LOAD_OUT (a file for the result JSON). KUBECTL may be a remote wrapper (e.g. ssh + kubectl);
# the client goes over stdin and its config as one base64 argument, so no quoting is needed.
#
# Refuses anything but a k3d context unless KAIJU_LOAD_CONTEXT names the context explicitly: it
# creates members and Workspaces (each with a sandbox and a workspace volume) on the install.
set -euo pipefail
cd "$(dirname "$0")/.."

KUBECTL="${KUBECTL:-kubectl}"
NS="${KAIJU_LOAD_NS:-kaiju-dev}"
RELEASE="${KAIJU_LOAD_RELEASE:-kaiju}"
STEPS=" ${KAIJU_LOAD_STEPS:-stub fixtures load} "
MEMBERS="${KAIJU_LOAD_MEMBERS:-10}"
SESSIONS="${KAIJU_LOAD_SESSIONS:-3}"
DURATION_S="${KAIJU_LOAD_DURATION_S:-300}"
LINES="${KAIJU_LOAD_LINES:-40}"
THINK_MS="${KAIJU_LOAD_THINK_MS:-3000}"
RAMP_S="${KAIJU_LOAD_RAMP_S:-20}"
P95_TURN_MS="${KAIJU_LOAD_P95_TURN_MS:-30000}"
CONN_SHARE="${KAIJU_LOAD_CONN_SHARE:-0.8}"
LLM_NS=kaiju-load-llm
PROVIDER=load-stub
ALIAS=load-stub
SERVER="deploy/$RELEASE-server"
BASE="http://$RELEASE-server.$NS.svc.cluster.local"
failed=0

context=$($KUBECTL config current-context)
if [[ "$context" != k3d-* && "$context" != "${KAIJU_LOAD_CONTEXT:-}" ]]; then
  echo "refusing to run against context '$context' (expected k3d-*, or set KAIJU_LOAD_CONTEXT=$context)" >&2
  exit 2
fi
if [[ "$STEPS" == *" stub "* || "$STEPS" == *" fixtures "* || "$STEPS" == *" load "* || "$STEPS" == *" cleanup "* ]] && [[ -z "${KAIJU_LOAD_OWNER_EMAIL:-}" || -z "${KAIJU_LOAD_OWNER_PASSWORD:-}" ]]; then
  echo "KAIJU_LOAD_OWNER_EMAIL and KAIJU_LOAD_OWNER_PASSWORD are required" >&2
  exit 2
fi

# The members' password: from the environment, else generated once per install and kept locally.
if [[ -z "${KAIJU_LOAD_PASSWORD:-}" ]]; then
  state_dir="${KAIJU_LOAD_STATE_DIR:-$HOME/.kaiju-load}"
  pw_file="$state_dir/$(printf '%s' "$context-$NS" | tr -c 'A-Za-z0-9_.-' '_').pw"
  if [[ ! -s "$pw_file" ]]; then
    (umask 077 && mkdir -p "$state_dir" && head -c 24 /dev/urandom | base64 | tr -d '/+=\n' >"$pw_file")
  fi
  KAIJU_LOAD_PASSWORD=$(cat "$pw_file")
fi
PODS=()
# shellcheck source=lib/gate-common.sh
source e2e/lib/gate-common.sh
trap 'verdict_on_exit "$?" "Chat load test"' EXIT

# The client in a server pod: this file on stdin, the config (JSON) as one base64 argument.
load_client() { # json config → the step's output
  local b64
  b64=$(printf '%s' "$1" | base64 | tr -d '\n')
  $KUBECTL -n "$NS" exec -i "$SERVER" -c server -- node --input-type=module - "$b64" <e2e/load/client.mjs 2>&1 || true
}
json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
password_json() { printf '"%s"' "$(json_escape "$KAIJU_LOAD_PASSWORD")"; }
owner_json() {
  printf '{"email":"%s","password":"%s"}' "$(json_escape "${KAIJU_LOAD_OWNER_EMAIL:-}")" "$(json_escape "${KAIJU_LOAD_OWNER_PASSWORD:-}")"
}

# Members: the first half in Workspace a, the rest in b; each with its own TEST-NET-2 address.
users_json() {
  local out="" i team n half=$(((MEMBERS + 1) / 2))
  for ((i = 1; i <= MEMBERS; i++)); do
    if ((i <= half)); then team=a n=$i; else team=b n=$((i - half)); fi
    out+="${out:+,}$(printf '{"key":"%s%d","email":"load-%s%d@load.test","name":"Load %s%d","team":"%s","ip":"198.51.100.%d"}' \
      "$team" "$n" "$team" "$n" "$team" "$n" "$team" "$((100 + i))")"
  done
  echo "[$out]"
}
USERS=$(users_json)
# KAIJU_LOAD_WORKSPACES: the two Workspaces' slugs (default "load-a load-b"); another pair lets a
# later run go ahead while an earlier pair waits for its deletion (KOBE-967).
read -r WS_A WS_B <<<"${KAIJU_LOAD_WORKSPACES:-load-a load-b}"
[[ "$WS_A" =~ ^[a-z0-9-]+$ && "$WS_B" =~ ^[a-z0-9-]+$ && "$WS_A" != "$WS_B" ]] || {
  echo "KAIJU_LOAD_WORKSPACES must name two different slugs" >&2
  exit 2
}
TEAMS=$(printf '[{"key":"a","slug":"%s","name":"Load %s"},{"key":"b","slug":"%s","name":"Load %s"}]' "$WS_A" "$WS_A" "$WS_B" "$WS_B")

if [[ "$STEPS" == *" stub "* ]]; then
  echo "==> stub model: pod llm in $LLM_NS, Site provider $PROVIDER, catalog alias $ALIAS"
  image=$($KUBECTL -n "$NS" get "$SERVER" -o jsonpath='{.spec.template.spec.containers[?(@.name=="server")].image}' | sed 's/-server:/-model-gateway:/')
  $KUBECTL create namespace "$LLM_NS" --dry-run=client -o yaml | $KUBECTL apply -f - >/dev/null
  if [[ "$($KUBECTL -n "$LLM_NS" get pod llm -o jsonpath='{.status.phase}' 2>/dev/null || true)" != Running ]]; then
    $KUBECTL -n "$LLM_NS" delete pod llm --ignore-not-found --wait=true >/dev/null 2>&1 || true
    $KUBECTL -n "$LLM_NS" run llm --restart=Never --image="$image" --image-pull-policy=IfNotPresent \
      --labels=app=llm --command -- node dist/testing/fake-llm-main.js >/dev/null
  fi
  $KUBECTL -n "$LLM_NS" get svc llm -o name >/dev/null 2>&1 \
    || $KUBECTL -n "$LLM_NS" expose pod llm --port=80 --target-port=8080 --name=llm >/dev/null
  if $KUBECTL -n "$LLM_NS" wait --for=condition=Ready pod/llm --timeout=180s >/dev/null 2>&1; then
    ok "stub model pod ready ($image)"
  else fail "stub model pod ready"; fi
  st=$(load_client "$(printf '{"mode":"stub","base":"%s","owner":%s,"providerId":"%s","modelAlias":"%s","stubUrl":"http://llm.%s.svc.cluster.local"}' \
    "$BASE" "$(owner_json)" "$PROVIDER" "$ALIAS" "$LLM_NS")")
  printf '%s\n' "$st" | sed 's/^/     /'
  contains "stub provider added (or already there)" '^provider=(201|409)$' "$st"
  contains "stub catalog alias added (or already there)" '^catalog=(201|409)$' "$st"
  # A 409 passes only if what is there is the stub (keyless, at the stub's URL): never a paid model.
  contains "provider $PROVIDER is the keyless stub at its in-cluster URL" '^stub_provider=ok$' "$st"
  contains "alias $ALIAS uses the stub provider's stub model" '^stub_alias=ok$' "$st"
  if ((failed)); then verdict "Chat load test: FAILED (the stub model is not in place; nothing was loaded)"; exit 1; fi
fi

if [[ "$STEPS" == *" fixtures "* ]]; then
  echo "==> fixtures: $MEMBERS members in Workspaces $WS_A and $WS_B"
  fx=$(load_client "$(printf '{"mode":"fixtures","base":"%s","owner":%s,"password":%s,"modelAlias":"%s","users":%s,"teams":%s}' \
    "$BASE" "$(owner_json)" "$(password_json)" "$ALIAS" "$USERS" "$TEAMS")")
  printf '%s\n' "$fx" | sed 's/^/     /'
  contains "Workspace $WS_A uses the stub model by default" '^models_a=200$' "$fx"
  contains "Workspace $WS_B uses the stub model by default" '^models_b=200$' "$fx"
  contains "every member is in their Workspace" "^member_b$((MEMBERS / 2))=200$" "$fx"
  TEAM_IDS=$(field fixtures "$fx" | sed -n 's/.*"teams":\({[^}]*}\).*/\1/p')
fi

if [[ "$STEPS" == *" load "* ]]; then
  if [[ -z "${TEAM_IDS:-}" ]]; then
    fx=$(load_client "$(printf '{"mode":"fixtures","base":"%s","owner":%s,"password":%s,"modelAlias":"%s","users":%s,"teams":%s}' \
      "$BASE" "$(owner_json)" "$(password_json)" "$ALIAS" "$USERS" "$TEAMS")")
    if ! grep -q '^models_a=200$' <<<"$fx" || ! grep -q '^models_b=200$' <<<"$fx"; then
      fail "both Workspaces use the stub model by default"
      verdict "Chat load test: FAILED (nothing was loaded)"
      exit 1
    fi
    TEAM_IDS=$(field fixtures "$fx" | sed -n 's/.*"teams":\({[^}]*}\).*/\1/p')
  fi
  echo "==> load: $MEMBERS members x $SESSIONS sessions for ${DURATION_S}s ($LINES-line answers, ~${THINK_MS} ms between turns)"
  res=$(load_client "$(printf '{"mode":"load","base":"%s","password":%s,"users":%s,"teamIds":%s,"sessions":%d,"durationS":%d,"lines":%d,"thinkMs":%d,"rampS":%d}' \
    "$BASE" "$(password_json)" "$USERS" "$TEAM_IDS" "$SESSIONS" "$DURATION_S" "$LINES" "$THINK_MS" "$RAMP_S")")
  printf '%s\n' "$res" | grep -v '^result=' | sed 's/^/     /'
  [[ -n "${KAIJU_LOAD_OUT:-}" ]] && field result "$res" >"$KAIJU_LOAD_OUT"
  contains "every member's warm-up turn was answered by the stub model" "^warm_ok=$MEMBERS$" "$res"
  contains "every answer was the stub's canned text (no other model answered)" '^not_stub=0$' "$res"
  contains "no errors (API, streams, runs)" '^errors=0$' "$res"
  turns=$(field turns "$res")
  contains "every turn completed" "^completed=${turns:-x}$" "$res"
  max=$(field max_connections "$res")
  peak=$(field peak_connections "$res")
  if [[ -n "$max" && -n "$peak" ]] && awk -v p="$peak" -v m="$max" -v s="$CONN_SHARE" 'BEGIN { exit !(p < m * s) }'; then
    ok "peak connections $peak below $CONN_SHARE of max_connections $max"
  else fail "peak connections ${peak:-?} below $CONN_SHARE of max_connections ${max:-?}"; fi
  contains "no deadlocks" '^deadlocks=0$' "$res"
  p95=$(field p95_turn_ms "$res")
  if [[ -n "$p95" ]] && ((p95 <= P95_TURN_MS)); then ok "turn p95 ${p95} ms within ${P95_TURN_MS} ms"
  else fail "turn p95 ${p95:-?} ms within ${P95_TURN_MS} ms"; fi
fi

if [[ "$STEPS" == *" cleanup "* ]]; then
  echo "==> cleanup: members, stub alias and provider, Workspace deletion, stub namespace"
  cl=$(load_client "$(printf '{"mode":"cleanup","base":"%s","owner":%s,"providerId":"%s","modelAlias":"%s","users":%s,"teams":%s}' \
    "$BASE" "$(owner_json)" "$PROVIDER" "$ALIAS" "$USERS" "$TEAMS")")
  printf '%s\n' "$cl" | sed 's/^/     /'
  contains "no load member left active" '^deactivated=[0-9]+$' "$cl"
  if grep -q '^deactivate_failed_' <<<"$cl"; then fail "every load member deactivated"; fi
  contains "stub alias removed" '^alias_deleted=(204|404)$' "$cl"
  contains "stub provider removed" '^provider_deleted=(204|404)$' "$cl"
  contains "deletion of Workspace $WS_A requested (approve it in the Site console)" "^deletion_a=(201|409|absent)$" "$cl"
  contains "deletion of Workspace $WS_B requested (approve it in the Site console)" "^deletion_b=(201|409|absent)$" "$cl"
  $KUBECTL delete namespace "$LLM_NS" --ignore-not-found --wait=false >/dev/null 2>&1 || true
  ok "stub model namespace removed"
  echo "     remove the Bifrost extraEgress rule to $LLM_NS from the Helm values (helm upgrade --reset-values -f)"
fi

if ((failed)); then verdict "Chat load test: FAILED"; exit 1; fi
verdict "Chat load test: PASSED"
