# shellcheck shell=bash
# Sourced by e2e/run.sh; not run on its own.
# KOBE-795 (DW-8, spec delete-workspace §5.9): the server may delete namespaces, but only labelled
# team namespaces under its prefix (admission policy, proven by dry runs as the server's
# ServiceAccount), and the workspace-deletion job deletes a used Workspace's namespace, its PVCs
# with it, through its real Kubernetes step. The Workspace gets its `teams` row first (the team
# reconcile and the provider act only on active Workspaces, KOBE-789), then is moved straight to
# the job's Kubernetes step (the earlier steps have their own DB tests, KOBE-793).
echo "==> workspace namespace teardown (KOBE-795)"
dw8_until() { # seconds command... → succeeds as soon as the command does, fails after `seconds`
  local deadline=$((SECONDS + $1))
  shift
  until "$@"; do
    ((SECONDS >= deadline)) && return 1
    sleep 2
  done
}
server_sa="system:serviceaccount:$NS:kaiju-server"
contains "the server's ServiceAccount cannot delete a namespace outside the team prefix (dry run)" \
  'only manage [a-z-]+\* namespaces' \
  "$($KUBECTL delete namespace "$NS" --as="$server_sa" --dry-run=server 2>&1 || true)"
# Review M2: only the server (which runs the deletion job) may delete namespaces; the scheduler
# has its own ServiceAccount without the verb.
contains "the server's ServiceAccount may delete namespaces" '^yes$' \
  "$($KUBECTL auth can-i delete namespaces --as="$server_sa" 2>&1 || true)"
contains "the scheduler's ServiceAccount may not delete namespaces" '^no' \
  "$($KUBECTL auth can-i delete namespaces --as="system:serviceaccount:$NS:kaiju-scheduler" 2>&1 || true)"
DW8_BARE_NS="${TEAM_NS%e2e}e2e-dw8-unlabelled"
$KUBECTL create namespace "$DW8_BARE_NS" --dry-run=client -o yaml | $KUBECTL apply -f - >/dev/null
contains "the server's ServiceAccount cannot delete an unlabelled namespace under the prefix (dry run)" \
  'only delete namespaces labelled as team namespaces' \
  "$($KUBECTL delete namespace "$DW8_BARE_NS" --as="$server_sa" --dry-run=server 2>&1 || true)"
$KUBECTL delete namespace "$DW8_BARE_NS" --wait=false >/dev/null 2>&1 || true

DW8_TEAM_ID=5d8e2f4a-7b1c-4e3d-9a6f-0c2b4d6e8f10
DW8_SLUG=e2e-dw8
DW8_NS="${TEAM_NS%e2e}$DW8_SLUG"
psql_kaiju "INSERT INTO teams (id, slug, name) VALUES ('$DW8_TEAM_ID', '$DW8_SLUG', 'E2E DW-8') ON CONFLICT DO NOTHING;" >/dev/null
dw8_ensure=$(ensure_sandbox "$DW8_TEAM_ID" "$DW8_SLUG" "$E2E_USER_ID" || true)
contains "a sandbox is created in the Workspace to delete" '"sandboxId":"[0-9a-f-]{36}"' "$dw8_ensure"
dw8_pvcs() { $KUBECTL -n "$DW8_NS" get pvc -o name 2>/dev/null; }
dw8_has_pvc() { [[ -n "$(dw8_pvcs)" ]]; }
if dw8_until 240 dw8_has_pvc; then ok "the used Workspace's namespace has its PVCs"; else fail "the used Workspace's namespace has its PVCs"; fi
contains "its namespace carries its team id" "^${DW8_TEAM_ID}$" \
  "$($KUBECTL get namespace "$DW8_NS" -o jsonpath='{.metadata.labels.kobe\.splittingatom\.io/team-id}' 2>&1)"
e2e_ns_uid_before=$($KUBECTL get namespace "$TEAM_NS" -o jsonpath='{.metadata.uid}' 2>/dev/null)
# Straight to the job's Kubernetes step (the guard trigger is bypassed for the test only).
psql_kaiju "SET session_replication_role = replica;
  UPDATE teams SET state = 'deleting', deletion_started_at = now(),
         deletion_progress = '{\"unit\":\"step:kubernetes\",\"rows\":{},\"failures\":0,\"nextAttemptAt\":null,\"lastError\":null,\"halted\":null,\"haltedAt\":null,\"waiting\":null}'::jsonb
   WHERE id = '$DW8_TEAM_ID';" >/dev/null
dw8_ns_gone() { ! $KUBECTL get namespace "$DW8_NS" >/dev/null 2>&1; }
# The job runs every minute; the namespace controller then removes everything in it.
if dw8_until 420 dw8_ns_gone; then ok "the deletion job deleted the Workspace's namespace"
else
  fail "the deletion job deleted the Workspace's namespace: $($KUBECTL get namespace "$DW8_NS" -o jsonpath='{.status.phase} {.status.conditions}' 2>&1 | head -c 600)"
fi
contains "its PVCs went with it" '^$' "$(dw8_pvcs)"
dw8_step() { psql_kaiju "SELECT deletion_progress->>'unit' FROM teams WHERE id = '$DW8_TEAM_ID'"; }
# Any later unit counts: settlement is quick, so the job may already be at verify, back at a row
# step that verify found unfinished (this test skipped them), or done (KOBE-796).
dw8_past_kubernetes() {
  local s
  s=$(dw8_step)
  [[ -n "$s" && "$s" != step:kubernetes ]] ||
    [[ "$(psql_kaiju "SELECT state FROM teams WHERE id = '$DW8_TEAM_ID'")" == deleted ]]
}
if dw8_until 180 dw8_past_kubernetes; then ok "the job saw the namespace gone and went on to the next step"
else fail "the job saw the namespace gone and went on to the next step: $(dw8_step) $(psql_kaiju "SELECT deletion_progress->'lastError' FROM teams WHERE id = '$DW8_TEAM_ID'")"; fi
contains "the job recorded the namespace it deleted" "^${DW8_NS}\$" \
  "$(psql_kaiju "SELECT deletion_progress->'kubernetes'->>'namespace' FROM teams WHERE id = '$DW8_TEAM_ID'")"
contains "another Workspace's namespace is untouched" "^${e2e_ns_uid_before:-none}$" \
  "$($KUBECTL get namespace "$TEAM_NS" -o jsonpath='{.metadata.uid}' 2>&1)"
