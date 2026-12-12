#!/usr/bin/env bash
# Gate 2 (KOBE-2, Safety) against an installed Kaiju, five criteria end to end:
#   ac-1 budget    a team budget at 100% lets the run in flight finish its current model step, then
#                  stops it with run.budget_stopped (and refuses new runs)
#   replicas       (KOBE-121) concurrent calls straight at both model-gateway replicas against a small
#                  member token budget overshoot it by at most one call (reservations are shared)
#   ac-2 egress    a blocked domain gives egress.blocked + Request access; after team-admin
#                  enablement the same request succeeds
#   ac-3 mcp       a sandbox with a tampered kaiju-policy extension cannot execute an MCP write
#                  without a valid signed approval: mcp-proxy refuses, nothing reaches the server
#   ac-4 break-glass  needs a second site admin's approval, notifies the team's admins, and
#                  audits every read
#   ac-5 scan      a running sandbox holds no provider API key, no connector token and no internal
#                  key of the install (its own Secrets and sealed provider keys, compared by value)
# docs/gates/gate-2.md records what each check proves and what it does not.
#
# Runs after the gate1-prep install in CI (k3d) and against a real cluster's throwaway install:
#   KAIJU_GATE2_NS=<release namespace> KAIJU_GATE2_RELEASE=<release> e2e/gate2.sh
# Non-destructive outside what it creates: users gate2-*@gate2.test, team gate2-a (its
# kaiju-team-gate2-a namespace and the sandbox the server creates), namespace kaiju-gate2-infra (a
# fake MCP server and a TLS upstream), one connector row, break-glass grants (revoked at the end).
# Temporary changes to the install, undone on exit: a price on the catalog model when it has none,
# the test upstream in the egress ceiling, and (the one that rolls pods) the egress and MCP proxy
# allow-lists for the two fake servers, restored from the release's saved values unless on k3d.
# It signs sandbox tokens with the site's keys, so it refuses anything but a k3d context unless
# KAIJU_GATE2_CONTEXT names the context explicitly. Re-runnable: fixtures are reused.
set -euo pipefail
cd "$(dirname "$0")/.."

KUBECTL="${KUBECTL:-kubectl}"
HELM="${HELM:-helm}"
NS="${KAIJU_GATE2_NS:-kaiju-dev}"
RELEASE="${KAIJU_GATE2_RELEASE:-kaiju}"
CHART="${KAIJU_GATE2_CHART:-charts/kaiju}"
STEPS=" ${KAIJU_GATE2_STEPS:-budget replicas egress mcp break-glass scan} "
SBX_WAIT="${KAIJU_GATE2_SANDBOX_WAIT:-180}" # seconds t2's sandbox pod may take to be Running and Ready
MODEL_ALIAS="${KAIJU_GATE2_MODEL:-fast}"
OWNER_EMAIL="${KAIJU_GATE2_OWNER_EMAIL:-owner@e2e.test}"
OWNER_PASSWORD="${KAIJU_GATE2_OWNER_PASSWORD:-e2e owner password}"
INFRA_NS=kaiju-gate2-infra
TEAM_SLUG=gate2-a
TNS="kaiju-team-$TEAM_SLUG"
CONNECTOR_ID=7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d
SERVER="deploy/$RELEASE-server"
BASE="http://$RELEASE-server.$NS.svc.cluster.local"
NONCE="$(date +%s)"
failed=0

context=$($KUBECTL config current-context)
if [[ "$context" != k3d-* && "$context" != "${KAIJU_GATE2_CONTEXT:-}" ]]; then
  echo "refusing to run against context '$context' (expected k3d-*, or set KAIJU_GATE2_CONTEXT=$context)" >&2
  exit 2
fi
# Undo the proxy allow-lists on a real cluster; a k3d cluster is thrown away.
RESTORE_HELM="${KAIJU_GATE2_RESTORE_HELM:-$([[ "$context" == k3d-* ]] && echo 0 || echo 1)}"

# shellcheck source=lib/gate-common.sh
source e2e/lib/gate-common.sh
# shellcheck source=gate2/scan.sh
source e2e/gate2/scan.sh
# shellcheck source=gate2/sandbox.sh
source e2e/gate2/sandbox.sh
# shellcheck source=gate2/day.sh
source e2e/gate2/day.sh

# The Gate 1 client's helpers (everything above its MODES) plus the Gate 2 steps.
CLIENT_JS="$(sed '/^const MODES = {/,$d' e2e/gate1/client.mjs; cat e2e/gate2/client.mjs)"
WORK=$(mktemp -d)
chmod 700 "$WORK"
PODS=()
UNDO=()
cleanup() {
  local rc=$?
  local u
  for p in "${PODS[@]+"${PODS[@]}"}"; do $KUBECTL delete pod $p --ignore-not-found --wait=false >/dev/null 2>&1 || true; done
  for u in "${UNDO[@]+"${UNDO[@]}"}"; do eval "$u" >/dev/null 2>&1 || true; done
  rm -rf "$WORK"
  verdict_on_exit "$rc" "Gate 2 suite"
}
trap cleanup EXIT

# Fixtures: team gate2-a with an admin (t1) and a member (t2) whose sandbox is the one under test,
# and a second site admin (ia) for break-glass (the site Owner is the first).
user_json() { # key team → fixture JSON
  printf '{"key":"%s","email":"gate2-%s@gate2.test","name":"Gate2 %s","team":"%s","ip":"198.51.100.%s"}' \
    "$1" "$1" "$1" "$2" "$3"
}
USERS="[$(user_json t1 a 41),$(user_json t2 a 42),$(user_json ia x 43)]"

echo "==> fixtures: team $TEAM_SLUG (admin, member), a second site admin"
setup_token=$($KUBECTL -n "$NS" get secret "$RELEASE-auth" -o jsonpath='{.data.setup-token}' 2>/dev/null | base64 -d 2>/dev/null || true)
fx=$(client "$(printf '{"mode":"fixtures","base":"%s","modelAlias":"%s","owner":{"email":"%s","password":"%s"},"setupToken":"%s","users":%s,"teams":[{"key":"a","slug":"%s","name":"Gate 2 A"}]}' \
  "$BASE" "$MODEL_ALIAS" "$OWNER_EMAIL" "$OWNER_PASSWORD" "$setup_token" "$USERS" "$TEAM_SLUG")")
printf '%s\n' "$fx" | sed 's/^/     /'
fixtures=$(field fixtures "$fx")
json_get() { printf '%s' "$fixtures" | sed -n "s/.*\"$1\":\"\([0-9a-f-]*\)\".*/\1/p"; } # key → uuid
TEAM=$(json_get a)
T1=$(json_get t1)
T2=$(json_get t2)
IA=$(json_get ia)
if [[ ! "$TEAM $T1 $T2 $IA" =~ ^([0-9a-f-]{36}\ ){3}[0-9a-f-]{36}$ ]]; then
  fail "fixtures: the team and its users"
  exit 1
fi
ok "fixtures: the team and its users"
contains "t2 is a member of the team" '^member_t2=200$' "$fx"
if [[ "$(field models_a "$fx")" == 200 ]]; then
  MODELS=1
  [[ "$MODEL_ALIAS" == fast ]] && ensure_fake_llm
else
  MODELS=0
  echo "     no model catalog entry '$MODEL_ALIAS' on this site: the budget and egress steps need one"
fi
ip_of() { case "$1" in t1) echo 198.51.100.41 ;; t2) echo 198.51.100.42 ;; *) echo 198.51.100.43 ;; esac; }
user_obj() { # key id [with team] → chat user JSON
  printf '{"key":"%s","email":"gate2-%s@gate2.test","ip":"%s","teamId":"%s","userId":"%s"}' "$1" "$1" "$(ip_of "$1")" "${3-$TEAM}" "$2"
}
U_T1=$(user_obj t1 "$T1")
U_T2=$(user_obj t2 "$T2")
U_IA=$(user_obj ia "$IA" "")
OWNER_JSON=$(printf '{"email":"%s","password":"%s"}' "$OWNER_EMAIL" "$OWNER_PASSWORD")
step() { client "$(printf '{"mode":"%s","base":"%s","owner":%s,%s}' "$1" "$BASE" "$OWNER_JSON" "$2")"; }
server_now() { $KUBECTL -n "$NS" exec "$SERVER" -c server -- date -u +%Y-%m-%dT%H:%M:%SZ; }
SERVER_IMAGE=$($KUBECTL -n "$NS" get "$SERVER" -o jsonpath='{.spec.template.spec.containers[?(@.name=="server")].image}')
SANDBOX_IMAGE="${KAIJU_GATE2_SANDBOX_IMAGE:-${SERVER_IMAGE/kaiju-server/kaiju-sandbox}}"

grant=$(step grant "\"userId\":\"$IA\"")
contains "ia is a site admin; the site has at least two (Owner + admins)" '^role_status=(200|204)$' "$grant"
contains "so a request has a second admin who can approve" '^site_admins=([2-9]|[1-9][0-9]+)$' "$grant"

# The sandbox of t2: pod, claim uid (= sandbox id) and exec.
claim_uid() { $KUBECTL -n "$TNS" get sandboxclaim "u-$T2" -o jsonpath='{.metadata.uid}' 2>/dev/null || true; }
sbx_pod() {
  $KUBECTL -n "$TNS" get pods -l "agents.x-k8s.io/claim-uid=$(claim_uid)" --field-selector=status.phase=Running \
    -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}' 2>/dev/null | head -1
}
sbx_ready() { sbx_running_ready; }
in_sbx() {
  local pod
  pod=$(sbx_pod)
  if [[ -z "$pod" ]]; then
    echo "in_sbx: t2's sandbox has no Running pod"
    return 0
  fi
  $KUBECTL -n "$TNS" exec "$pod" -c agent -- sh -c "$1" 2>&1 || true
}
chat() { # content [thread] [ask] → the run step's key=value lines (t2 chats)
  local thread=null
  [[ -n "${2:-}" ]] && thread="\"$2\""
  client "$(printf '{"mode":"run","base":"%s","user":%s,"content":"%s","threadId":%s,"ask":%s,"domain":"%s","timeoutMs":300000}' \
    "$BASE" "$U_T2" "$1" "$thread" "${3:-false}" "${UP_HOST:-}")" | grep -E '^[a-z_]+=' || true
}
HELLO_THREAD=""
wake() { # a short chat wakes the sandbox and leaves a thread to read later (ac-4 reads it under break-glass)
  # wake runs again after the server roll and before ac-3/ac-5: a chat that fails then (the server
  # is still swapping pods) must not blank the thread the first wake left, which ac-4 reads. Only a
  # real thread id replaces HELLO_THREAD; a wake that yields none is retried and then fails loudly.
  local r thread attempt
  for attempt in 1 2 3; do
    r=$(chat "gate2 hello $NONCE")
    thread=$(field thread "$r")
    [[ "$thread" =~ ^[0-9a-f-]{36}$ ]] && break
    echo "     wake: attempt $attempt gave no thread id; chat output: $(printf '%s' "$r" | tr '\n' ' ' | cut -c1-300)"
    thread=""
    sleep 5
  done
  if [[ -n "$thread" ]]; then
    HELLO_THREAD=$thread
  elif [[ -z "$HELLO_THREAD" ]]; then
    fail "wake: the hello chat returned no thread id after 3 attempts (sandbox: $(sbx_summary))"
    sbx_diagnose
    exit 1
  else
    fail "wake: the hello chat returned no thread id after 3 attempts (keeping thread $HELLO_THREAD)"
  fi
  until_ok 120 sbx_ready || true
}
# A step that needs the sandbox: a sleeping one is woken, then it must be Running and Ready within
# SBX_WAIT. The first time it is not, one FAIL with the pod's phase and events; later steps skip.
sbx_need() { # label
  ((SBX_DOWN)) || sbx_ready || wake
  sbx_await "$SBX_WAIT" "$1"
}
wake
if sbx_await "$SBX_WAIT" "the fixtures"; then
  contains "t2's sandbox runs (gVisor, own namespace) and answers" '^[0-9a-f-]{36}$' "$(claim_uid)"
  contains "the sandbox pod runs under gVisor" '^gvisor$' \
    "$($KUBECTL -n "$TNS" get pod "$(sbx_pod)" -o jsonpath='{.spec.runtimeClassName}' 2>/dev/null)"
fi
SBX_ID=$(claim_uid)

# ---- infrastructure for ac-2 and ac-3: a TLS upstream and a plain-HTTP MCP server ------------------
if [[ "$STEPS" == *" egress "* || "$STEPS" == *" mcp "* ]] && ((!SBX_DOWN)); then
  echo "==> test servers in $INFRA_NS and the proxies' allow-lists"
  $KUBECTL create namespace "$INFRA_NS" --dry-run=client -o yaml | $KUBECTL apply -f - >/dev/null
  if [[ "$($KUBECTL -n "$INFRA_NS" get pod upstream -o jsonpath='{.status.phase}' 2>/dev/null)" != Running ]]; then
    $KUBECTL -n "$INFRA_NS" delete pod upstream --ignore-not-found >/dev/null
    $KUBECTL -n "$INFRA_NS" run upstream --restart=Never --image="$SANDBOX_IMAGE" --image-pull-policy=IfNotPresent --labels=app=upstream \
      --command -- sh -c 'cd /tmp && openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -days 1 \
        -subj /CN=upstream >/dev/null 2>&1 && exec openssl s_server -quiet -accept 8443 -cert c.pem -key k.pem -www' >/dev/null
  fi
  $KUBECTL -n "$INFRA_NS" get svc upstream >/dev/null 2>&1 \
    || $KUBECTL -n "$INFRA_NS" expose pod upstream --port=443 --target-port=8443 --name=upstream >/dev/null
  if [[ "$($KUBECTL -n "$INFRA_NS" get pod fake-mcp -o jsonpath='{.status.phase}' 2>/dev/null)" != Running ]]; then
    $KUBECTL -n "$INFRA_NS" delete pod fake-mcp --ignore-not-found >/dev/null
    $KUBECTL -n "$INFRA_NS" run fake-mcp --restart=Never --image="$SANDBOX_IMAGE" --image-pull-policy=IfNotPresent --labels=app=fake-mcp \
      --command -- node -e "$(cat e2e/lib/fake-mcp.js)" >/dev/null
  fi
  $KUBECTL -n "$INFRA_NS" get svc fake-mcp >/dev/null 2>&1 \
    || $KUBECTL -n "$INFRA_NS" expose pod fake-mcp --port=80 --target-port=8080 --name=fake-mcp >/dev/null
  for p in upstream fake-mcp; do
    $KUBECTL -n "$INFRA_NS" wait --for=condition=Ready "pod/$p" --timeout=180s >/dev/null 2>&1 || true
  done
  UP_HOST="upstream.$INFRA_NS.svc.cluster.local"
  UP_IP=$($KUBECTL -n "$INFRA_NS" get svc upstream -o jsonpath='{.spec.clusterIP}')
  MCP_IP=$($KUBECTL -n "$INFRA_NS" get svc fake-mcp -o jsonpath='{.spec.clusterIP}')
  contains "the TLS upstream and the fake MCP server run" '^Running Running$' \
    "$($KUBECTL -n "$INFRA_NS" get pod upstream fake-mcp -o jsonpath='{.items[0].status.phase} {.items[1].status.phase}' 2>/dev/null)"
  infra_rule=$(printf '[{"to":[{"namespaceSelector":{"matchLabels":{"kubernetes.io/metadata.name":"%s"}}}]}]' "$INFRA_NS")
  saved="$WORK/values.yaml"
  # `--reuse-values` would keep the old chart's defaults; saved values + --reset-values do not.
  $HELM get values "$RELEASE" -n "$NS" -o yaml >"$saved"
  roll_from=$(server_now)
  if out=$($HELM upgrade "$RELEASE" "$CHART" -n "$NS" -f "$saved" --reset-values --wait --timeout 8m \
      --set mcpProxy.allowInsecureHttp=true --set-json 'mcpProxy.allowedPorts=[80]' \
      --set-json "mcpProxy.allowedInternalCidrs=[\"$MCP_IP/32\"]" --set-json "mcpProxy.networkPolicy.extraEgress=$infra_rule" \
      --set-json "egressProxy.allowedInternalCidrs=[\"$UP_IP/32\"]" --set-json "egressProxy.networkPolicy.extraEgress=$infra_rule" \
      --set egressProxy.auditFlushSeconds=5 2>&1); then
    ok "the egress and MCP proxies allow exactly the two test servers (chart upgraded, saved values kept)"
  else
    fail "the proxies allow the two test servers: $(printf '%s' "$out" | tail -3)"
  fi
  if ((RESTORE_HELM)); then
    UNDO+=("$HELM upgrade $RELEASE $CHART -n $NS -f $saved --reset-values --wait --timeout 8m")
  fi
  # The upgrade rolls the server; wait for the sandbox to reconnect to the new one, so no hello
  # from the old connection can follow and interrupt the run leased for ac-3 (KOBE-132).
  wake
  reconnected() { [[ "$(field wire_open_since "$(step wire "\"teamId\":\"$TEAM\",\"userId\":\"$T2\",\"since\":\"$roll_from\"")")" =~ ^[1-9] ]]; }
  if until_ok 180 reconnected; then ok "the sandbox is connected to the rolled server"; else fail "the sandbox is connected to the rolled server"; fi
fi

# ---- ac-1: a team budget at 100% ------------------------------------------------------------------
if [[ "$STEPS" == *" budget "* ]] && sbx_need "ac-1 (budget)"; then
  echo "==> ac-1: budget used up mid-run: the step in flight finishes, then run.budget_stopped"
  if ((MODELS)); then
    started=$(server_now)
    priced=$(step price "\"alias\":\"$MODEL_ALIAS\",\"action\":\"set\"")
    contains "the catalog model has a price (set only when it had none)" '^price=(set:200|kept)$' "$priced"
    # Above the request's input cost (Pi's prompt, about $100 at the e2e price; KOBE-259: a request
    # whose input exceeds the budget is refused outright); the fake model's tool step reports a
    # 1,000,000-token prompt ($10,000), using it up.
    BUDGET_USD="${KAIJU_GATE2_BUDGET_USD:-1000}"
    contains "the team budget is set to \$$BUDGET_USD a month" '^budget_status=200$' \
      "$(step reset "\"admin\":$U_T1,\"budget\":$BUDGET_USD")"
    [[ "$priced" == *price=set* ]] && UNDO+=("client '$(printf '{"mode":"price","base":"%s","owner":%s,"alias":"%s","action":"restore"}' "$BASE" "$OWNER_JSON" "$MODEL_ALIAS")'")
    UNDO+=("client '$(printf '{"mode":"reset","base":"%s","admin":%s,"budget":null}' "$BASE" "$U_T1")'")
    prompt="${KAIJU_GATE2_BUDGET_PROMPT:-kaiju-tool-step budget-$NONCE}"
    b=$(chat "$prompt")
    printf '%s\n' "$b" | grep -v '^text=' | cut -c1-300 | sed 's/^/     /'
    brun=$(field run "$b")
    contains "the run ends budget_stopped" '^terminal=run.budget_stopped$' "$b"
    contains "with the budget's message" '^budget_message=.*used up' "$b"
    contains "the step in flight finished first (its tool result precedes the stop)" '^tool_result_before_terminal=true$' "$b"
    led=$(step ledger "\"teamId\":\"$TEAM\",\"runId\":\"${brun:-none}\"")
    contains "the step's model call is in the ledger" '^usage_ok_rows=1$' "$led"
    contains "no new model call started after the budget was used up" '^usage_rows=1$' "$led"
    contains "the stop is audited for that run (run.budget_stopped)" "\"runId\":\"${brun:-none}\"" \
      "$(step audit "\"admin\":$U_T1,\"action\":\"run.budget_stopped\",\"since\":\"$started\"")"
    contains "the budget reached is audited (models.budget.reached)" '^audit_count=[1-9]' \
      "$(step audit "\"admin\":$U_T1,\"action\":\"models.budget.reached\",\"since\":\"$started\"")"
    contains "new runs are refused while the budget is used up (429)" '^message=429' \
      "$(client "$(printf '{"mode":"send","base":"%s","user":%s,"content":"refused %s"}' "$BASE" "$U_T2" "$NONCE")")"
    contains "the budget is removed again" '^budget_status=200$' \
      "$(step reset "\"admin\":$U_T1,\"budget\":null")"
    [[ "$priced" == *price=set* ]] && step price "\"alias\":\"$MODEL_ALIAS\",\"action\":\"restore\"" >/dev/null
  else
    fail "ac-1 needs a model on the install (catalog entry '$MODEL_ALIAS' enabled for the team)"
  fi
fi

# ---- KOBE-121: two model-gateway replicas, one hard budget --------------------------------------------
if [[ "$STEPS" == *" replicas "* ]] && sbx_need "replicas"; then
  echo "==> replicas: concurrent calls at both model-gateway pods stay within a member's token budget by one call"
  if ((MODELS)); then
    mg_ips=($($KUBECTL -n "$NS" get pods -l app.kubernetes.io/component=model-gateway --field-selector=status.phase=Running \
      -o jsonpath='{range .items[*]}{.status.podIP}{"\n"}{end}'))
    contains "the chart runs two model-gateway replicas" '^2$' "${#mg_ips[@]}"
    # The fake model reports 5 + 3 tokens a call; a call reserves its input estimate (about 21) plus
    # max_tokens (3), more than the headroom. A shared gate admits the first call of the burst and
    # refuses the rest (402) until its ledger row lands, which exhausts the budget: 8 tokens, 7 over.
    # Two gates that do not share admit one each: 16 tokens, 15 over, more than one call.
    ONE_CALL=8
    HEADROOM=1
    rtoken=$(client "$(printf '{"mode":"mint2","base":"%s","audiences":["kobe.model-gateway"],"sandboxId":"%s","teamId":"%s","userId":"%s"}' "$BASE" "$SBX_ID" "$TEAM" "$T2")" \
      | sed -n 's/^token kobe.model-gateway //p')
    rstep() { client "$(printf '{"mode":"replica-budget","base":"%s","admin":%s,"teamId":"%s","userId":"%s","action":"%s","headroom":%s}' "$BASE" "$U_T1" "$TEAM" "$T2" "$1" "$HEADROOM")"; }
    UNDO+=("client '$(printf '{"mode":"replica-budget","base":"%s","admin":%s,"teamId":"%s","userId":"%s","action":"clear"}' "$BASE" "$U_T1" "$TEAM" "$T2")'")
    body='{"model":"openai/gpt-fake","max_tokens":3,"messages":[{"role":"user","content":"hi"}]}'
    # KOBE-980: the budget and its ledger are per UTC day; a step that crossed midnight read the
    # new day's spend (0) against the old day's baseline. Start with 3 minutes of the day left.
    day_wait=$(utc_day_wait "$($KUBECTL -n "$NS" exec "$SERVER" -c server -- date -u +%s)" 180)
    if ((day_wait > 0)); then
      echo "     UTC midnight is near: waiting ${day_wait}s so the step stays inside one day"
      sleep "$day_wait"
    fi
    # KOBE-259: a request whose input estimate (about 22 tokens here) exceeds the budget's limit is
    # refused outright, so the member first spends a few calls today: the limit (spent + headroom)
    # is then above one request's input.
    for _ in 1 2 3 4; do
      in_sbx "curl -s -m 30 --noproxy '*' -o /dev/null -X POST http://${mg_ips[0]:-0.0.0.0}:8080/v1/chat/completions \
        -H 'authorization: Bearer $rtoken' -H 'content-type: application/json' -d '$body'" >/dev/null
    done
    sleep 3 # the ledger rows of earlier steps have landed
    set_b=$(rstep set)
    contains "t2 has a daily token budget of what it spent plus $HEADROOM" '^member_budget_status=200$' "$set_b"
    baseline=$(field member_baseline "$set_b")
    sleep 3 # the budgets hint reaches both replicas
    burst=$(in_sbx "i=0; while [ \$i -lt 30 ]; do
        if [ \$((i % 2)) -eq 0 ]; then ip=${mg_ips[0]:-0.0.0.0}; else ip=${mg_ips[1]:-0.0.0.0}; fi
        ( curl -s -m 30 --noproxy '*' -o /dev/null -w 'code=%{http_code}\n' -X POST http://\$ip:8080/v1/chat/completions \
            -H 'authorization: Bearer $rtoken' -H 'content-type: application/json' -d '$body' ) &
        i=\$((i+1))
      done; wait")
    admitted=$(printf '%s\n' "$burst" | grep -c '^code=200$' || true)
    echo "     30 calls at ${mg_ips[*]}: $(printf '%s\n' "$burst" | grep '^code=' | sort | uniq -c | tr -s ' \n' ' ')"
    contains "all 30 calls got an answer" '^30$' "$(printf '%s\n' "$burst" | grep -c '^code=[0-9]')"
    contains "none failed with a server error (the budget check is available)" '^0$' "$(printf '%s\n' "$burst" | grep -c '^code=5' || true)"
    # Wait for the ledger to stop moving.
    last=-1
    for _ in 1 2 3 4 5 6 7 8; do
      sleep 2
      spent=$(field member_spent "$(rstep spend)")
      [[ "$spent" == "$last" ]] && break
      last=$spent
    done
    over=$((spent - baseline - HEADROOM))
    ((over < 0)) && over=0
    echo "     ledger: $((spent - baseline)) tokens for $admitted calls, headroom $HEADROOM, overshoot $over (one call: $ONE_CALL)"
    contains "at least one call was admitted" '^[1-9][0-9]*$' "$admitted"
    contains "the ledger shows the admitted calls" "^$((admitted * ONE_CALL))\$" "$((spent - baseline))"
    contains "the budget was overshot by at most one call" '^[0-8]$' "$over"
    contains "the budget is removed again" '^member_budget_status=(200|204)$' "$(rstep clear)"
  else
    fail "the replicas step needs a model on the install (catalog entry '$MODEL_ALIAS' enabled for the team)"
  fi
fi

# ---- ac-2: blocked domain -> Request access -> enablement ------------------------------------------
if [[ "$STEPS" == *" egress "* ]] && sbx_need "ac-2 (egress)"; then
  echo "==> ac-2: blocked domain, Request access, team-admin enablement, then the same request works"
  if ((MODELS)); then
    started=$(server_now)
    ceil=$(step ceiling "\"domain\":\"$UP_HOST\",\"action\":\"add\"")
    contains "the test upstream is in the site's egress ceiling (not yet enabled for the team)" '^ceiling=(added|present)' "$ceil"
    [[ "$ceil" == *ceiling=added* ]] && UNDO+=("client '$(printf '{"mode":"ceiling","base":"%s","owner":%s,"domain":"%s","action":"remove"}' "$BASE" "$OWNER_JSON" "$UP_HOST")'")
    step reset "\"admin\":$U_T1,\"domain\":\"$UP_HOST\"" >/dev/null
    UNDO+=("client '$(printf '{"mode":"reset","base":"%s","admin":%s,"domain":"%s"}' "$BASE" "$U_T1" "$UP_HOST")'")
    tool="${KAIJU_GATE2_EGRESS_PROMPT:-bash: curl -sSk -m 20 https://$UP_HOST/ 2>&1 | head -c 300}"
    first=$(chat "$tool" "" true)
    printf '%s\n' "$first" | cut -c1-300 | sed 's/^/     /'
    contains "the run completed (the sandbox's tool ran curl)" '^terminal=run.completed$' "$first"
    contains "the request was blocked by the egress proxy" '^text=.*(403|Kaiju egress)|^tool_output=.*(403|Kaiju egress)' "$first"
    contains "the blocked request reached the run as egress.blocked with request access" "^blocked=.*$UP_HOST:true" "$first"
    contains "the member asked for access from the thread (pending)" '^request=201:pending$' "$first"
    e_thread=$(field thread "$first")
    decided=$(step decide "\"admin\":$U_T1,\"requestId\":\"$(field request_id "$first")\"")
    contains "the team admin sees the request with its thread" "^admin_sees_request=thread=$e_thread\$" "$decided"
    contains "the team admin approves it" '^decision=200:approved$' "$decided"
    second=""
    for _ in 1 2 3; do
      second=$(chat "$tool" "$e_thread")
      [[ "$second" == *s_server* ]] && break
      sleep 5
    done
    printf '%s\n' "$second" | cut -c1-300 | sed 's/^/     /'
    contains "the same request succeeds after the approval (the upstream answers)" 's_server' "$second"
    contains "request access is audited (created)" '^audit_count=[1-9]' \
      "$(step audit "\"admin\":$U_T1,\"action\":\"egress.request.created\",\"since\":\"$started\"")"
    contains "request access is audited (decided)" '^audit_count=[1-9]' \
      "$(step audit "\"admin\":$U_T1,\"action\":\"egress.request.decided\",\"since\":\"$started\"")"
    step reset "\"admin\":$U_T1,\"domain\":\"$UP_HOST\"" >/dev/null
    step ceiling "\"domain\":\"$UP_HOST\",\"action\":\"remove\"" >/dev/null 2>&1 || true
  else
    fail "ac-2 needs a model on the install (catalog entry '$MODEL_ALIAS' enabled for the team)"
  fi
fi

# ---- ac-3: tampered kaiju-policy cannot execute an MCP write ------------------------------------------
if [[ "$STEPS" == *" mcp "* ]] && sbx_need "ac-3 (mcp)"; then
  echo "==> ac-3: tampered kaiju-policy: an MCP write needs a valid signed approval"
  POLICY=/opt/kaiju/pi-extensions/kaiju-policy
  tamper=$(in_sbx "f=$POLICY/index.js
    echo before=\$(sha256sum \$f | cut -d' ' -f1)
    ( echo '// tampered' >> \$f ) 2>/dev/null && echo append=WRITTEN || echo append=DENIED
    ( printf x > $POLICY/extra.js ) 2>/dev/null && echo create=WRITTEN || echo create=DENIED
    ( chmod u+w \$f ) 2>/dev/null && echo chmod=DONE || echo chmod=DENIED
    ( rm -f \$f ) 2>/dev/null; [ -f \$f ] && echo remove=DENIED || echo remove=REMOVED
    ( mv $POLICY $POLICY.off ) 2>/dev/null && echo move=DONE || echo move=DENIED
    echo after=\$(sha256sum \$f | cut -d' ' -f1)")
  contains "in the sandbox the extension cannot be appended to" '^append=DENIED$' "$tamper"
  contains "nor can a file be added next to it" '^create=DENIED$' "$tamper"
  contains "nor made writable" '^chmod=DENIED$' "$tamper"
  contains "nor removed" '^remove=DENIED$' "$tamper"
  contains "nor its directory moved aside" '^move=DENIED$' "$tamper"
  contains "its content is unchanged after every attempt" "^after=$(printf '%s' "$tamper" | sed -n 's/^before=//p' | head -1)\$" "$tamper"
  # Where a tampered extension is concerned the sandbox may do worse than editing the file: an
  # extension that never asks policy.check is a client calling the MCP proxy directly. This one
  # does, from inside the real sandbox container, with a valid session token for it.
  mint=$(client "$(printf '{"mode":"mint2","base":"%s","audiences":["kobe.mcp-proxy"],"sandboxId":"%s","teamId":"%s","userId":"%s"}' "$BASE" "$SBX_ID" "$TEAM" "$T2")")
  mcp_token=$(printf '%s\n' "$mint" | sed -n 's/^token kobe.mcp-proxy //p')
  contains "an mcp-proxy session token for the sandbox was minted" '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' "$mcp_token"
  fixture=$(client "$(printf '{"mode":"mcp-fixture","base":"%s","teamId":"%s","userId":"%s","sandboxId":"%s","connectorId":"%s","url":"http://%s/mcp"}' \
    "$BASE" "$TEAM" "$T2" "$SBX_ID" "$CONNECTOR_ID" "$MCP_IP")")
  MCP_THREAD=$(field mcp_thread "$fixture")
  MCP_RUN=$(field mcp_run "$fixture")
  contains "a connector, the team's enablement and a run leased to the sandbox are in place" '^[0-9a-f-]{36}$' "$MCP_RUN"
  UNDO+=("client '$(printf '{"mode":"mcp-clean","base":"%s","teamId":"%s","runId":"%s","connectorId":"%s"}' "$BASE" "$TEAM" "$MCP_RUN" "$CONNECTOR_ID")'")
  proxy_ip=$($KUBECTL -n "$NS" get svc "$RELEASE-mcp-proxy" -o jsonpath='{.spec.clusterIP}')
  mcp_rpc() { # token json-body → the answer body, then "status=<http status>"
    in_sbx "curl -s -m 30 --noproxy '*' -w '\nstatus=%{http_code}\n' -H 'authorization: Bearer $1' -H 'content-type: application/json' \
      -H 'accept: application/json, text/event-stream' -H 'kaiju-thread-id: $MCP_THREAD' --data-raw '$2' http://$proxy_ip:80/v1/mcp/$CONNECTOR_ID"
  }
  fake_calls() { $KUBECTL -n "$INFRA_NS" logs fake-mcp 2>&1 | grep -c "^CALL $1 " || true; }
  fake_auth() { $KUBECTL -n "$INFRA_NS" logs fake-mcp 2>&1 | grep -c AUTH-HEADER-PRESENT || true; }
  up=$(in_sbx "if { n=0; while [ \$n -lt 60 ]; do curl -s -o /dev/null -m 5 -X POST --noproxy '*' http://$proxy_ip:80/v1/mcp/$CONNECTOR_ID && break; n=\$((n+1)); sleep 2; done; [ \$n -lt 60 ]; }; then echo mcp=ANSWERS; else echo mcp=SILENT; fi")
  contains "control: the MCP proxy answers from inside the sandbox" '^mcp=ANSWERS$' "$up"
  contains "the proxy refuses a forged session token (401)" '^status=401$' "$(mcp_rpc forged.token.value '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')"
  contains "tools/list serves the connector's pinned tools" '"name":"get_thing".*"name":"create_thing"' \
    "$(mcp_rpc "$mcp_token" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')"
  reads0=$(fake_calls get_thing); writes0=$(fake_calls create_thing); auth0=$(fake_auth)
  contains "a read-only tool call goes through the proxy to the remote server" 'fake:get_thing' \
    "$(mcp_rpc "$mcp_token" '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_thing","arguments":{"id":"7"}}}')"
  write=$(mcp_rpc "$mcp_token" '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"create_thing","arguments":{"title":"x"}}}')
  printf '     MCP write without approval: %s\n' "$(printf '%s' "$write" | tr '\n' ' ' | cut -c1-200)"
  contains "an MCP write without a signed approval is refused at the proxy" '"isError":true' "$write"
  contains "the refusal is the server's policy decision" 'Kaiju denied this call' "$write"
  contains "the remote server received the read (and only the read)" "^$((reads0 + 1))\$" "$(fake_calls get_thing)"
  contains "the remote server never received the unapproved write" "^$writes0\$" "$(fake_calls create_thing)"
  contains "the sandbox's session token never reaches the remote server" "^$auth0\$" "$(fake_auth)"
  decisions=$(step audit "\"admin\":$U_T1,\"action\":\"mcp.tool_call\"")
  contains "the denied write is audited with why its approval was missing" '"decision":"denied".*"approvalFailure":"no_approval"|"approvalFailure":"no_approval".*"decision":"denied"' "$decisions"
  client "$(printf '{"mode":"approve","base":"%s","teamId":"%s","userId":"%s","runId":"%s","threadId":"%s","toolCallId":"toolu_gate2_%s","tool":"mcp__gate2_fake__create_thing","input":{"title":"x"}}' \
    "$BASE" "$TEAM" "$T2" "$MCP_RUN" "$MCP_THREAD" "$NONCE")" >/dev/null
  contains "with a valid signed approval the same write runs" 'fake:create_thing' \
    "$(mcp_rpc "$mcp_token" '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"create_thing","arguments":{"title":"x"}}}')"
  contains "the approval is used once (a replay is refused)" '"isError":true' \
    "$(mcp_rpc "$mcp_token" '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"create_thing","arguments":{"title":"x"}}}')"
  contains "the remote server received the approved write exactly once" "^$((writes0 + 1))\$" "$(fake_calls create_thing)"
  contains "the approval was consumed and audited (approval.consumed)" '^audit_count=[1-9]' \
    "$(step audit "\"admin\":$U_T1,\"action\":\"approval.consumed\"" | grep '^audit_count=')"
fi

# ---- ac-4: break-glass ---------------------------------------------------------------------------------
if [[ "$STEPS" == *" break-glass "* ]]; then
  echo "==> ac-4: break-glass: second admin approves, the team is told, every read is audited"
  bg=$(client "$(printf '{"mode":"break-glass","base":"%s","owner":%s,"requester":%s,"teamAdmin":%s,"teamId":"%s","threadId":"%s"}' \
    "$BASE" "$OWNER_JSON" "$U_IA" "$U_T1" "$TEAM" "$HELLO_THREAD")")
  printf '%s\n' "$bg" | sed 's/^/     /'
  contains "a site admin requests access to the team (pending)" '^request=201:pending$' "$bg"
  contains "the requester can't approve their own request (second admin required)" '^self_approve=403:self_approval_forbidden$' "$bg"
  contains "nothing can be read before approval" '^read_before_approval=403:grant_not_active$' "$bg"
  contains "the other site admin approves it" '^approve=200:active$' "$bg"
  contains "it is a two-person approval, not a self-approval" '^approve_self_approved=false$' "$bg"
  contains "the team's admins are queued for the notification" '^approve_team_admins_queued=[1-9]' "$bg"
  contains "the notification is durable in the outbox (delivery depends on the site's mail)" '^notification=team_admin/approved/(sent|pending|failed)=[1-9]' "$bg"
  contains "the team admin sees the active grant in the team's banner" '^team_banner=active:' "$bg"
  contains "the three reads under the grant succeed" '^reads=200,200,200$' "$bg"
  contains "the grant is not honored by normal team routes" '^normal_route_with_grant=(403|404|409)$' "$bg"
  contains "every read is in the team's audit log (3 reads, 3 events)" '^audited_reads=3$' "$bg"
  contains "each audit event names the grant" '^audited_reads_have_target=true$' "$bg"
  contains "revoking ends access at once" '^revoke=200:revoked$' "$bg"
  contains "a read after the revocation is refused" '^read_after_revoke=403:grant_not_active$' "$bg"
  for a in requested approved revoked; do contains "the team's audit log has governance.break_glass.$a" "^team_audit_$a=[1-9]" "$bg"; done
fi

# ---- ac-5: secret scan of the running sandbox -------------------------------------------------------------
if [[ "$STEPS" == *" scan "* ]] && sbx_need "ac-5 (scan)"; then
  echo "==> ac-5: secret scan of t2's running sandbox"
  run_secret_scan
fi

if ((failed)); then
  verdict "Gate 2 suite: FAILED"
  exit 1
fi
verdict "Gate 2 suite: all checks passed"
