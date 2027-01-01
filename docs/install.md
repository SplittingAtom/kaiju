# Installing Kaiju

Kaiju installs with Helm on k3s (single-node k3s is the minimum). There is no `docker compose`.

## Prerequisites

| Requirement                  | Notes                                                                                                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| k3s ≥ 1.30, Helm 3.x or 4.x  | Traefik ingress and cert-manager are used when present; the optional [ingress rate limit](#rate-limit-at-the-ingress-optional) needs k3s ≥ 1.32 (Traefik v3)                                                        |
| An isolation runtime         | gVisor (RuntimeClass handler `runsc`) or Kata (`kata*`) — see [Isolation](#isolation)                                                                                                                               |
| agent-sandbox controller     | `scripts/install-agent-sandbox.sh`                                                                                                                                                                                  |
| Postgres 17                  | External, or bundled via CloudNativePG (`postgres.mode=cnpg`, operator required)                                                                                                                                    |
| S3-compatible object storage | External only; Kaiju does not bundle an S3 server                                                                                                                                                                   |
| Registry access              | Images are private on `ghcr.io/splittingatom`; set `global.imagePullSecrets`                                                                                                                                        |
| Pinned by the chart          | Bifrost `v2.9.2` (by digest, `bifrost.image`); Pi `1.12.0` in the sandbox image; agent-sandbox `v1.0.15` (CRDs served as `v1beta1`). Nothing to install for the first two                                           |
| CloudNativePG operator       | Only with `postgres.mode=cnpg`: minimum 1.31.0, the version the test install runs; older operators are untested (the chart does not enforce a version; 1.26 or later for the Barman Cloud plugin); install it first |
| Node 24 (development only)   | Building or testing the repository needs Node ≥ 24 and pnpm; a deployed install does not                                                                                                                            |
| metrics-server (optional)    | CPU and memory of active sessions on the console homes — see [Session metrics](#session-metrics-metrics-server); k3s bundles it                                                                                     |

**Helm 3 or 4.** The chart renders the same on both (CI lints, renders and tests it with Helm 3.22 and
4.3; KOBE-1066). The values and every command in this guide are unchanged, including
`--reset-values`. Helm 4 renamed a few flags you may have in scripts: `--atomic` is
`--rollback-on-failure`, `--force` is `--force-replace`. `--wait` takes a strategy: alone it means
`watcher` (watch resource status), and without the flag Helm 4 waits only for hooks (`hookOnly`), so
pass `--wait` where a script relied on Helm 3 waiting. A post-renderer is a plugin on Helm 4
(`--post-renderer` takes a plugin name, not an executable path). `--server-side` defaults to `auto`
(it follows the previous release's apply method): if a field is owned by another
manager, pass `--force-conflicts` or `--server-side=false`. Helm 3 does none of this, and neither version needs a change to the chart's values.

## Isolation

Kaiju refuses to run agents without a gVisor or Kata RuntimeClass. The chart checks this at
`helm install`/`helm upgrade` time (the release fails with remediation text) and again with a
pre-install/pre-upgrade hook Job; the server checks it again itself (see below). The check looks at
the RuntimeClass **handler** (`runsc` or `kata*`), not its name. There is no option to disable it.

Install gVisor on every node (as root, one node at a time — restarting k3s keeps pods running):

```bash
sudo scripts/install-gvisor-k3s.sh
```

Then, once per cluster, create the RuntimeClass and install the agent-sandbox controller:

```bash
kubectl apply -f charts/kaiju/runtimeclass-gvisor.yaml
scripts/install-agent-sandbox.sh
```

Verify: a pod with `runtimeClassName: gvisor` running `dmesg` prints `Starting gVisor...`.

The check applies to the RuntimeClass sandboxes will actually use (`isolation.runtimeClassName`,
default `gvisor`): it must exist and have an isolating handler. Besides the install-time check and
the pre-install/pre-upgrade/pre-rollback hook, so that `--no-hooks`, `helm template | kubectl
apply`, or deleting the RuntimeClass later cannot run agents without isolation:

- The **server** checks in process at startup, every minute, and live before every piece of
  agent work. Without a verified RuntimeClass it keeps serving sign-in
  and the admin console but **agents are disabled**: chat returns `isolation_runtime_missing`
  (HTTP 503), the server logs the problem and the fix at `error` level, and site admins see
  both at `GET /v1/site/isolation` (`POST /v1/site/isolation/check` re-checks immediately
  after you fix the cluster). `/readyz` does not disclose the result (it is unauthenticated); it is
  not ready only until the first check completes. Errors and timeouts talking to the Kubernetes
  API count as missing.
- The **scheduler** has no UI, so it runs the same check as an initContainer and refuses to start,
  then re-checks in process like the server.

## Sandboxes

Each user gets one sandbox per team (spec D11): an agent-sandbox `Sandbox` under
`isolation.runtimeClassName`, with a persistent `/workspace` volume, in the team's namespace
`kaiju-team-<slug>`. The server creates and maintains these namespaces itself; nothing needs to be
created by hand.

**Team namespace prefix (`sandbox.teamNamespacePrefix`).** `kaiju-team-` on a new install. An
install created before the rename to Kaiju keeps `kobe-team-` and the names of the objects in
those namespaces (`kobe-sandbox`, `kobe-sandbox-isolation`, `kobe-team-quota`, label
`app.kubernetes.io/managed-by=kobe-server`, the PriorityClass `kobe-skill-eval`, ...), so nothing
is recreated; read `kaiju-` as `kobe-` in the names and commands below on such an install. Leave
the value empty and `helm install`/`helm upgrade` detect it from the existing team namespaces
(labelled `kobe.splittingatom.io/team-namespace=true`). Renders that cannot reach the cluster
(`helm template`, Argo CD, Flux, a client-side `--dry-run`) cannot detect it: set it explicitly
there (the render fails otherwise, unless `global.allowGeneratedSecretsOffline` marks a throwaway
environment, where empty means `kaiju-team-`). Exactly one prefix is in force: the admission
policy that confines the server's own writes pins it (the policies that hold sandbox pods, specs
and NetworkPolicies cover team namespaces under both prefixes, so a wrong value never leaves
existing ones unguarded), the server refuses to start when team namespaces exist under the other one
(its log names the value to set: `Set the Helm value sandbox.teamNamespacePrefix to "kobe-team-"`),
and a render that can reach the cluster fails the same way. Moving an install to the other prefix
is not supported.

Every team namespace gets:

- a **default-deny NetworkPolicy** (`kaiju-sandbox-isolation`): no inbound connections at all;
  outbound only to the Kaiju server's **sandbox port** (8081, a separate listener with no user API),
  the model-gateway shim (models; `sandbox.modelGatewayAccess`, default on), the MCP proxy and the
  egress proxy — never Bifrost itself. Sandboxes get no DNS: Kaiju's services
  resolve through `/etc/hosts` (`*.kaiju.internal` → the Services' ClusterIPs), so DNS cannot be
  used to leak data past the egress proxy;
- a **ResourceQuota** (`sandbox.teamQuota`: requests and limits for CPU, memory and ephemeral
  storage, pods, PVCs and requested storage) and a LimitRange with per-container defaults. **Size
  it for every member who ever used Kaiju, not for those online:** a hibernated sandbox keeps its
  workspace volume, so `persistentvolumeclaims` must be at least members + warm pool + members in
  their 30-day offboarding hold, and `requests.storage` that many times `sandbox.workspace.size`.
  The defaults (50 PVCs, 500Gi, 10Gi volumes, warm pool 1) stop a team at about 48 members; the
  49th member's first wake then fails with its own message ("your team has used all of its
  workspace storage", run failure `workspace_quota_exhausted`, audit `sandbox.wake_stalled` cause
  `volume_quota` with the quota's numbers) instead of a generic error. Raise the quota, or turn on
  dormant-volume reclaim (below) so long-asleep volumes free their slot (KOBE-733);
- a `SandboxTemplate` and a **warm pool** of `sandbox.warmPool.replicasPerTeam` pre-started
  sandboxes (agent-sandbox warm pools are per namespace; each counts against the team's quota);
- Pod Security Admission `baseline` (see below for why not `restricted`).

The chart installs **ValidatingAdmissionPolicies** that hold whatever creates the pod (server,
agent-sandbox controller, an operator): in team namespaces (`kaiju-team-*`, and `kobe-team-*`
whatever the configured prefix) every pod must use
`isolation.runtimeClassName` and that RuntimeClass must have a gVisor/Kata handler; pods may not
mount Secrets, read Secrets into env, mount a Kubernetes API token, use host namespaces or
`hostPath`; they must meet Pod Security `restricted` (non-root, seccomp `RuntimeDefault`/
`Localhost`, all capabilities dropped, no privileged containers, `restricted` volume types) with
one exception: sandbox containers add `SETUID` and `SETGID` (nothing else) and allow privilege
escalation, so the image's `kaiju-runas` helper can run each Pi process and its tools under a uid
of their own, separate from the agent and from other threads (KOBE-71; the capabilities exist
inside the gVisor/Kata sandbox kernel only). That is why the namespace label says `baseline`; and
only the Kaiju server may add or change NetworkPolicies there. The server's own
cluster-wide permissions (namespaces, RoleBindings) are confined to `kaiju-team-*` by the same
mechanism; the server may delete a namespace only when it is under that prefix and labelled as a
team namespace with a team id (a deleted Workspace's namespace, see
[Namespaces](#namespaces) under Workspace deletion). Sandboxes identify themselves to the server with a projected ServiceAccount token
(audience `kobe.sandbox-bootstrap`, which the Kubernetes API itself rejects) and receive
short-lived, audience-bound session tokens in return; no other credential enters a sandbox.

The server refuses to provision sandboxes unless those policies are in effect (it checks with
server-side dry runs at first use: creating, and deleting (unless the server may not delete
namespaces at all), a namespace outside the prefix must both be refused), and every minute deletes any team pod that is not running under
the verified RuntimeClass or predates the current RuntimeClass object. NetworkPolicies need a CNI
that enforces them (k3s's built-in kube-router does); this cannot be verified through the API, so
the e2e suite checks enforcement from a sandbox (`e2e/run.sh`) — run it after changing the CNI.

Limit processes per pod with the kubelet (k3s: `--kubelet-arg=pod-max-pids=4096` on every node);
Kubernetes has no per-pod setting for it.

**Rancher-managed clusters:** Rancher's namespace webhook
(`rancher.cattle.io.namespaces.create-non-kubesystem`) refuses namespaces carrying Pod Security
labels unless the caller may `updatepsa` on Rancher projects, so without it the server cannot
create team namespaces: runs fail, and the server's error names the webhook and this setting.
Install with `--set rancher.enabled=true`, which grants the server's ServiceAccount exactly that
verb (a ClusterRole and ClusterRoleBinding named `<release>-<hash>-rancher-updatepsa`). Off by
default; it changes nothing on clusters without Rancher.

Private registries: the names in `global.imagePullSecrets` are copied into each team namespace for
the kubelet (pods there cannot mount them). Alternatively configure registry credentials on the
nodes (k3s `registries.yaml`). Kaiju assumes one site per cluster (`kaiju-team-*` names are
cluster-wide).

### Session metrics (metrics-server)

The Workspace and Site console homes list active sessions with each sandbox's CPU and memory
(KOBE-851). The server reads them from the cluster's metrics API (`metrics.k8s.io`), which
metrics-server serves. k3s bundles metrics-server and enables it by default; elsewhere install it
(`kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml`).
Check with `kubectl top pod -n kaiju-team-<slug>` or
`kubectl get apiservice v1beta1.metrics.k8s.io` (AVAILABLE `True`).

`sandbox.sessionMetrics.enabled` (default `true`) grants the server read-only access: `list` on
`pods.metrics.k8s.io` through the per-team-namespace manager role (never cluster-wide), and `list`
on `nodes.metrics.k8s.io` and `nodes` (allocatable capacity, for the Site node summary) in the
cluster role. Set it to `false` to grant none of it; the consoles then show usage as "not
available". Without metrics-server the consoles say the same, with the reason; nothing else
depends on it. Answers are cached 15 s per namespace, so open consoles cost the metrics API at most
one list per team namespace (and one for the nodes) per 15 s.

Under gVisor, metrics-server reports a sandbox pod's whole sandbox: the processes the agent runs
plus gVisor's own kernel (the Sentry) and its page cache, as `kubectl top` shows them. That is what
the pod costs the node and what its limits apply to, so it is the number the consoles show; it
reads a little higher than `top` inside the sandbox. An idle sandbox shows about 5m CPU and
150 MiB.

### Session-token keys

Session tokens are compact JWS signed with **Ed25519** (`alg` `EdDSA`), one key pair per audience
(`sandbox-wire`, `model-gateway`, `mcp-proxy`, `egress-proxy`; KOBE-513). Only the server holds the
private keys. The model gateway, MCP proxy and egress proxy hold only their own audience's public
key, so a compromised service can check tokens but never mint one, not even for its own audience.
The header names the key (`kid`, derived from the public key); verifiers accept only their own
keys, never an algorithm or key named by the token.

By default the chart generates the pairs and keeps them across upgrades: the private keys and their
public halves in the Secret `<release>-sandbox-session-keys` (`<audience>.key`, `<audience>.pub`;
the public half is a self-signed certificate because Helm cannot derive a bare public key, and only
its key is used), and the public halves again in the ConfigMap
`<release>-sandbox-session-verify-keys`, which is all the verifying services read. The same Secret
holds `trace-span` and `approval-hmac`.

**Run and server-call tokens (KOBE-521).** The server's credentials for the model gateway, run
tokens (a run's model calls, `x-kaiju-run-token`) and server-call tokens (titles, follow-ups, the
eval judge; `x-kaiju-server-call`), are signed with the `model-gateway` private key too, each with
its own signed JWS `typ` (`krt2`, `ksc2`; session tokens say `JWT`), so no kind passes as another.
The gateway verifies all three with the `model-gateway` public key and holds no key that signs any
of them. Rotating the `model-gateway` pair (below) therefore rotates all three at once. Run
tokens live up to 24 hours (they are revoked when their run ends), so in step 3 wait until every
run started before step 2 has ended, not just 15 minutes, before removing the old public key. The only secret the gateway shares with the
server is `trace-span` (`KAIJU_TRACE_SPAN_KEY`): both remap sandbox span ids with it (KOBE-274) and
the gateway salts its budget-reservation keys with it. It authorises nothing; rotating it only
breaks the link between spans exported before and after the change. Replace it in the Secret and
restart the server and the gateway together, while no runs are active.

**Pre-created keys (GitOps).** Set `sandbox.sessionKeysSecret` and
`sandbox.sessionVerifyKeysConfigMap` (the chart refuses one without the other). The Secret may
also hold `<audience>.pub`, the server's rotation bundle (optional; the server always accepts its
own key):

```bash
for a in sandbox-wire model-gateway mcp-proxy egress-proxy; do
  openssl genpkey -algorithm ed25519 -out "$a.key"
  openssl pkey -in "$a.key" -pubout -out "$a.pub"
done
kubectl -n kaiju create secret generic kaiju-session-keys \
  --from-file=sandbox-wire.key --from-file=model-gateway.key \
  --from-file=mcp-proxy.key --from-file=egress-proxy.key \
  --from-literal=trace-span="$(openssl rand -base64 36)" \
  --from-literal=approval-hmac="$(openssl rand -base64 36)"
kubectl -n kaiju create configmap kaiju-session-verify-keys \
  --from-file=sandbox-wire=sandbox-wire.pub --from-file=model-gateway=model-gateway.pub \
  --from-file=mcp-proxy=mcp-proxy.pub --from-file=egress-proxy=egress-proxy.pub
```

**Rotating an audience's key pair.** Tokens live 15 minutes, and a verifier accepts every key in
its bundle (up to four PEM blocks, current and previous during a rotation), so rotate in three
steps; nothing is refused at any point:

1. Generate the new pair (as above). Append the new public key to the audience's bundle, after the
   old one, in the Secret's `<audience>.pub` (the server reads its bundle from the Secret only)
   and in the ConfigMap (pre-created keys; generated keys: the next `helm upgrade` copies the
   Secret's `.pub` into the ConfigMap). Restart the verifiers and the server
   (`kubectl rollout restart deploy/<release>-server deploy/<release>-mcp-proxy …`): env is read
   at start.
2. Replace `<audience>.key` in the Secret with the new private key and restart the server. New
   tokens carry the new `kid`; tokens signed with the old key still verify.
3. After 15 minutes (the token lifetime), remove the old public key from both bundles and restart
   the verifiers and the server.

**Running sandboxes and a key change.** When the server refuses a sandbox's wire token (an
upgrade or a key replaced without the three steps), the sandbox agent trades its bootstrap token
again at once, which does not depend on session keys, and hands the new tokens to the wire, the
model gateway, MCP and egress (KOBE-522). Detection is on the wire only: Pi and its tools call the
gateway and proxies directly, so the agent never sees their refusals. Model, MCP and egress calls
are therefore refused from the moment their verifier restarts with the new keys until the
sandbox's wire reconnects to a server pod with the new keys and re-trades (in a rolling upgrade,
the verifiers can restart ahead of the server); after that, running sandboxes recover without a
restart. Re-trades are rate-limited (one per
30 s, backing off to one per 5 minutes while the server keeps refusing) and logged
(`sandbox session re-trade after a rejected token`).

### Workspace storage

Each sandbox's `/workspace` is a PersistentVolumeClaim of `sandbox.workspace.storageClass` (empty:
the cluster default). Hibernating a sandbox stops its pod and keeps the volume; waking it attaches
the volume again, and that attach is on the path to the user's first token (target: p95 ≤ 8 s
from hibernated). Measurements on a 4-node cluster are in
[gates/gate-1.md](gates/gate-1.md#storage-measurements-real-cluster):

| Class                                                                   | Wake (hibernated → Pi ready) | Notes                                                                           |
| ----------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------- |
| `local-path` (k3s default)                                              | ≈ 4 s                        | pins each sandbox to one node; single-node clusters                             |
| Longhorn, replicated (3 or 1 replicas, no locality)                     | ≈ 14 s once detached         | volume follows the pod anywhere; too slow for the target                        |
| Longhorn strict-local (`sandbox.workspace.longhornStrictLocal.enabled`) | ≈ 14 s once detached         | one replica on the sandbox's node; no faster: Longhorn's engine start dominates |
| NFS (a Synology NFSv3 share was tried)                                  | —                            | not writable by the sandbox user under gVisor                                   |

**Longhorn strict-local.** `--set sandbox.workspace.longhornStrictLocal.enabled=true` creates a
StorageClass (`<release>-<hash>-workspace-strict-local`: Longhorn, `numberOfReplicas: 1`,
`dataLocality: strict-local`, `WaitForFirstConsumer`) and uses it for new workspaces; leave
`sandbox.workspace.storageClass` empty (setting both is refused). Existing workspaces keep their
class. Trade-off: each workspace has exactly one copy, on one node.

**When a node is lost**, strict-local volumes on it are gone (Longhorn reports them faulted).
That is the trade-off of strict-local: each workspace has one copy, on one node, so a lost node
loses the volumes it held. The durable copy of a workspace is the S3 workspace sync (KOBE-27: the
agent pushes changes to S3 through the server every 60 s, after each run and on hibernate; a
sandbox that starts on an empty volume restores from S3 before any prompt reaches Pi), so changes
from the last minute before the failure can be lost, and so is anything outside `/workspace`
(which hibernation wipes anyway) and what the sync never copies by design (`node_modules`,
`.venv`, `__pycache__`, empty folders, file mode bits other than the executable bit). Conversations
are never at risk: Postgres is the record of threads and runs.

**Rebuilding a lost workspace (KOBE-739).** The affected member's next wake fails with its own
code instead of hanging or failing generically: `workspace_volume_unreachable` while the node that
holds the volume is down but may come back, `workspace_volume_lost` once the volume counts as lost
("… you can rebuild it from the last sync: changes made after the last sync are not recovered,
even if that server comes back later"). The conversation and the Files panel then offer
**Rebuild sandbox…**; the dialog shows the time of the last sync, what will be lost, and that a
server that comes back later does not bring the unsynced changes back. The member confirms; a team
admin can do the same for a member under **Workspace settings → Storage and history → Rebuild a
lost sandbox**. The rebuild is never automatic (owner decision, 2026-11-20).

On confirm the server re-checks the verdict live under the sandbox row's lock, marks the row
`rebuild_started_at` and audits `sandbox.volume_rebuilt` (actor, `reason`, `node`, `firstSeenAt`,
`lastSyncedAt`, `byAdmin`, `legalHold`) in that transaction, and commits before touching the
cluster. Then it deletes the claim without keeping the volume, force-deletes the old pod if it sits
on a node that is missing or not Ready (it could never finish terminating), deletes the PVC, and
resets the row, all under the sandbox row's lock with the cluster deletes bounded to 30 s (a
claim or volume created after the rebuild was confirmed is never deleted). Every delete carries
a Kubernetes UID precondition for the object read under the lock, and a timeout aborts the
remaining deletes, so a cleanup still running after it gave up can never remove a newer claim or
volume of the same name; if one is found, nothing more is deleted, the member is told to reload
and `sandbox.volume_rebuild_refused` is audited. The next message wakes a new sandbox on a fresh volume, which restores from S3.
If the cluster deletes fail, the member is told the rebuild is confirmed and pending (code
`rebuild_pending`); wakes answer `workspace_rebuilding` meanwhile, and the next confirm or the
hibernation sweep (rebuilds unfinished after a minute) finishes it. **The old volume is deleted:**
if its node comes back later, the files on it that never synced are gone (with reclaim policy
Delete, local-path removes the directory and Longhorn the replica when the node returns). Keeping
the old volume for a while was considered and left out: it needs a generation in the claim name,
which the provider, the identity check and the KOBE-733 wait assume is fixed per member.

A legal hold does not block the rebuild: nothing in object storage is deleted, and the lost volume
is unreachable anyway; the audit event records that a hold covered the member. Without S3 sync the
rebuild is not offered (`rebuild_unavailable`) and a lost node loses those workspaces for good;
delete the PVC by hand (`kubectl -n kaiju-team-<slug> delete pvc workspace-u-<user-id>`) so the
member gets an empty one.

**Volume names.** A sandbox taken from the warm pool keeps the spare's name, so a member's volume can
also be called `workspace-kaiju-sandbox-<x>`. The claim says which one it is:
`kubectl -n kaiju-team-<slug> get sandboxclaim u-<user-id> -o jsonpath='{.status.sandbox.name}'`; the
volume is `workspace-` plus that name. When a member leaves, Kaiju writes their Workspace and user id
on the volume it keeps, and later deletes only a volume that carries them or has the member's own
`workspace-u-<user-id>` name. A pool volume kept by an earlier release has no such mark: the
offboarding sweep logs `does not provably belong to this member` for it. Check whose it is, then
delete it by hand; the next sweep finishes the rest.

**What counts as lost.** Only hard evidence from the Kubernetes API, read with
`sandbox.volumeLoss.detection` on (default): the claim is `Lost`, or its PersistentVolume is
missing or `Failed` (lost at once); or the volume is pinned to one node (a `kubernetes.io/hostname`
node affinity, as `local-path` writes it, or a Longhorn volume with `numberOfReplicas: 1` and
`dataLocality: strict-local`) and that node is missing or not Ready. A node can return with its
disk intact (re-join, a long upgrade, kubelet down), so this counts only after the server has seen
it down continuously for `sandbox.volumeLoss.graceMinutes` (default **30**): the first observation
is stored per sandbox (`sandboxes.volume_lost_since`, the server's own clock, never a controller
timestamp) and any observation that the node is back clears it. Observations happen on wakes,
status reads, confirms and every hibernation sweep for sandboxes already marked; a gap of more
than 10 minutes between two "still down" observations restarts the clock, so a flapping node or a
leftover from an old outage never counts as lost at once. For Longhorn, the node is the claim's
`volume.kubernetes.io/selected-node` annotation (set by WaitForFirstConsumer scheduling, where a
strict-local replica is placed); Longhorn's own Volume and Replica records are not read, so a
strict-local volume without that annotation is never reported lost. Replicated volumes, volumes on
a Ready node, and anything when the API cannot be read are never offered for a rebuild.

The server reads PersistentVolumes (`get`) and Nodes (`get`, `list`), cluster-wide and read-only,
for this (the chart's orchestrator ClusterRole). Set `sandbox.volumeLoss.detection=false` to drop
those rules: the server then never reports a volume lost (a lost node shows as
`workspace_unavailable`, and recovery is the manual PVC delete above). This feature has unit and
database tests only; it has not been exercised on a k3d or real cluster yet (in particular the
Longhorn PV attributes and the `selected-node` annotation are unverified).

**Growing workspaces.** `sandbox.workspace.size` (default `10Gi`) applies to volumes created
after the change; Kaiju does not resize existing workspace volumes. To grow them, check that their
StorageClass has `allowVolumeExpansion: true` (the chart's strict-local class has it; k3s'
`local-path` does not support expansion at all) and that the team's quota
(`sandbox.teamQuota["requests.storage"]`, default `500Gi`) has room for the larger requests, then
raise each claim (expansion only: Kubernetes refuses to shrink a claim):

```bash
kubectl -n kaiju-team-<slug> get pvc -l app.kubernetes.io/managed-by=kaiju-server
kubectl -n kaiju-team-<slug> patch pvc workspace-u-<user-id> \
  -p '{"spec":{"resources":{"requests":{"storage":"20Gi"}}}}'
```

A hibernated workspace grows while detached or when it is next attached, depending on the storage
driver; an awake one grows online only if the driver supports online expansion (check your Longhorn
version's documentation; otherwise the claim waits in `Resizing` until the sandbox hibernates). The
filesystem is grown when the volume is next mounted (`kubectl describe pvc` shows
`FileSystemResizePending` until then).

### Longhorn sizing for 10 GiB strict-local workspaces

A strict-local volume keeps its single replica on the node where its sandbox starts, so that node
must have room for the whole volume when the pod is scheduled. Longhorn refuses to schedule a
replica when `(already scheduled + this volume) > (disk size - reserved) x over-provisioning%`, or
when free space would fall under `storage-minimal-available-percentage`. The default
over-provisioning is 100%, which counts every thin volume at its full size: ten 10 GiB workspaces
promise 100 GiB although each holds a few hundred MiB. On a kobe-gate1 test cluster this left a
sandbox in `ContainerCreating` for over 30 minutes (`LocalReplicaSchedulingFailure: insufficient
storage` while 419 GB were free).

- Set Longhorn's `storage-over-provisioning-percentage` to at least **200** (Longhorn UI: Settings,
  or `kubectl -n longhorn-system edit settings.longhorn.io storage-over-provisioning-percentage`).
  Workspace volumes are thin, so this is safe as long as real usage is watched.
- Keep `storage-minimal-available-percentage` at 25 or more (the default). It is the guard that
  matters once over-provisioning is raised: Longhorn stops placing replicas on a disk with less
  than that share free, whatever has been promised.
- Rule of thumb for the promise: `users x teams x workspace size` spread across the nodes you
  want sandboxes on, should stay under `disk x (over-provisioning / 100)` per node; size real disks
  for what workspaces actually hold, not for their 10 GiB limit.
- Longhorn must be able to place a replica on every node that can run sandboxes. A node that is
  cordoned in Longhorn (scheduling disabled) or full cannot start strict-local sandboxes.

**When a sandbox does not start.** After a wake the server waits for the sandbox pod to be Ready
(up to 90 s, the wake budget). It keeps waiting while the pod shows progress (image pull,
ContainerCreating, a single `FailedMount`) and fails early only on a definite signal: a replica or
storage that cannot be scheduled (`LocalReplicaSchedulingFailure`, `FailedScheduling` with
insufficient storage or no nodes available), `FailedAttachVolume` repeating (3 times or over a
minute), or `ImagePullBackOff`/`ErrImagePull`. Only events of that wake about that pod and volume
count. The run then fails with `workspace_unavailable` ("Your workspace could not be started because
the cluster could not provide it. Ask your site admin to check the cluster."); members never
see node or volume names.

Site admins find the reason in the site audit log: filter on action `sandbox.wake_stalled`
(`GET /v1/site/audit?action=sandbox.wake_stalled`). `cause` is one of `volume_unschedulable`,
`volume_attach`, `scheduling`, `image_pull`, `pod_failed`, `volume_quota`, `volume_lost` (the
workspace volume is lost: see rebuilding above), `volume_node_down` (its node is down, not yet for
the grace period), `unknown`; `detail` is the cluster's own event text
followed by a suggested remedy. The server log has the same line (level error, "sandbox not ready:
failing the wake"). The server never deletes a pod or volume for this: if a workspace that has
never run is stuck on a volume that cannot attach, delete its PVC by hand
(`kubectl -n kaiju-team-<slug> delete pvc workspace-u-<user-id>`) after confirming it holds no data;
the next message starts a fresh sandbox. The server needs `list` on events in team namespaces
(included in the chart role).

**When a sandbox pod ends (evicted, killed).** A sandbox pod that ends for good (phase `Failed`,
for example evicted because `$HOME` grew past `sandbox.homeSize`, or `/tmp` past
`sandbox.tmpSize`) is not replaced by agent-sandbox, which only starts a pod when there is none.
The next wake (the member's next message) deletes the ended pod, once, so agent-sandbox starts a
fresh one from the same Sandbox; the claim, the Sandbox and the `/workspace` volume are kept, and
`$HOME` and `/tmp` start empty, as after a hibernation. The member sees "Your sandbox ran out of
temporary space and is restarting…" (or out of memory, or stopped) while it starts, and the
conversation goes on. The team audit log records `sandbox.restarted` (`cause` `out_of_space`,
`out_of_memory` or `stopped`, and the pod's own `podReason` such as `Evicted`); the server log has
the kubelet's full message (level warn, "sandbox pod had ended: replaced it"). If the new pod ends
too before it is Ready, the wake stops there (no second replacement): the run fails with
`sandbox_failed` ("Your sandbox stopped … and could not be restarted. Your files in /workspace are
kept …") and the site audit log gets `sandbox.wake_stalled` with cause `pod_failed`. The next
message tries once more.

**When a running sandbox's Pi is no longer accepted (KOBE-904).** An upgrade that drops a Pi minor
from the server's accepted list (`PI_PREVIOUS_MINORS`) refuses a sandbox still on the old image
(close `unsupported_version`); its agent exits and the kubelet restarts it on the same image
(CrashLoopBackOff). A hibernated sandbox needs nothing: every wake re-applies the pod template from
the current settings, image included. For one that was running, the next wake sees the pod
crash-looping on an image other than `sandbox.image`, moves the Sandbox to the current template and
deletes the pod, once, so it starts on the new image; claim and `/workspace` volume are kept, as
above. The audit log records `sandbox.restarted` with `cause` `stopped` and `podReason`
`CrashLoopBackOff` (or the container's last reason). A healthy pod on an old image (an accepted
previous minor) is left running.

`sandbox.homeSize` (default `1Gi`) and `sandbox.tmpSize` (default `2Gi`) size the two emptyDirs;
both count against `sandbox.ephemeralStorage.limit` (default `4Gi`), so raise that too when you
raise them. Pip runs without a download cache in the image, but a plain `pip install` falls back
to `~/.local` (the image's site-packages are not writable), and npm keeps its cache in `~/.npm`:
both land in `$HOME`. The guide
tells agents to install packages into `/workspace` instead (a venv in `/workspace/.venv`, a
project's `node_modules`), which the workspace backup skips.

### Workspace deletion

Site admins delete a Workspace from the Site console (**Teams**, see the guide's
[Deleting a workspace](guide/admin/site-admin.md#deleting-a-workspace)): a request, an approval
under the site's approval rule, then a 30-day grace period in which the Workspace is read-only and
any site admin can cancel. After that the server's `workspace-deletion` job (server replicas only,
under its own leader lock, every minute) deletes it step by step in small batches: memberships,
rows, the files in object storage, the Kubernetes namespace, the site-wide records that name it,
then a check that nothing is left; the `teams` row stays as a record (tombstone). Members' user
accounts stay active. Nothing here needs an operator unless the job stops; this section is what to
do then.

- **Paused deletions.** `retention.paused: true` (`KAIJU_RETENTION_PAUSED`) also pauses this job:
  no deletion starts and no batch runs (set it before restoring a backup, see
  [Backup and restore](#backup-and-restore)). Its gauges are not updated while it is paused.
- **Backups.** Deleted data stays in every `kaiju backup`, CloudNativePG or managed Postgres backup
  taken before the deletion and in the bucket's noncurrent versions until your retention removes
  them; Kaiju never touches backups ([backup-restore.md](backup-restore.md#a-deleted-workspace-in-backups)).
- **Logs and metrics.** One `workspace deletion batch` log line per batch (team id, step, table,
  rows, objects, milliseconds; never names or content); a failed step logs
  `workspace deletion step failed; retrying later` (error), a halt `workspace deletion halted: …`
  and emails the Site admins once. Metrics (with [Prometheus](#metrics-prometheus)): `kaiju_workspace_deletions`
  (Workspaces per deletion state), `kaiju_workspace_deletion_halted{reason}` and
  `kaiju_workspace_deletion_namespaces_stuck` (alert on either above 0 for an hour), rows and
  objects deleted per step; the starter dashboard has a **Workspace deletion** row
  ([metrics.md](metrics.md#metric-reference)).

#### Status and resume from the command line

`kaiju workspace deletion-status [<slug or id>]` shows a deletion's state, step, rows deleted per
step, files deleted and left, why it halted, the last error, a Terminating namespace and a failed
nothing-left check (without a slug: every deletion requested, pending or running; `--all` adds
deleted Workspaces). `--json` prints the same as JSON. `kaiju workspace deletion-resume <slug or id>` resumes a halted deletion: it is the Site
console's **Confirm deletion**, so it works only for someone the approval rule allows (any site
admin under **Two site admins**, the Site owner under **Site owner only**), is refused while a
legal hold covers the Workspace, and is audited as `governance.workspace_deletion.resumed` under
that person's name. A deleted Workspace's slug is released, so give its id instead (`deletion-status`
without a slug lists it).

The CLI can't request, approve, deny, withdraw or cancel a deletion, or deactivate anyone; those
stay in the Site console. Unlike `kaiju backup` it needs no database access: it calls the site's
API as a signed-in Site admin, with that person's session.

```bash
export KAIJU_PUBLIC_URL=https://kaiju.example.com
# The value of the browser's `__Secure-better-auth.session_token` cookie (`better-auth.session_token`
# on plain http), copied from the developer tools of a browser signed in as a Site admin.
install -m 600 /dev/null ~/.kaiju-session && "$EDITOR" ~/.kaiju-session
export KAIJU_SESSION_TOKEN_FILE=~/.kaiju-session
kaiju workspace deletion-status finance
kaiju workspace deletion-resume finance
```

`KAIJU_PUBLIC_URL` must be exactly the site's public URL (the one in the chart's values): the
server accepts a change only from that origin. To go through a port-forward instead of the
ingress, keep it and set `KAIJU_API_URL` to the forwarded address
(`kubectl -n <ns> port-forward deploy/<release>-server 8080`, then
`KAIJU_API_URL=http://localhost:8080`). Plain http to any host but this machine is refused, since
the session cookie would cross the network in clear; for a site served only over http, pass
`--insecure-http`.

The session is a credential: keep the file private (the CLI warns when it is readable by group or
others), delete it afterwards and sign out of that browser session when done (using it keeps the
session alive). `KAIJU_SESSION_TOKEN` takes the value directly instead of a file; never pass it
on the command line.

#### Namespaces

In its Kubernetes step the job deletes the Workspace's namespace `kaiju-team-<slug>` (under
`kobe-team-` on a site created before the rename), and everything in it goes with it: sandboxes,
their pods and claims, and every Scratchspace PVC (the StorageClass's `reclaimPolicy: Delete` removes the volumes; the chart's
Longhorn class has it). For that the server's ServiceAccount may `delete` namespaces (its own
ClusterRole `…-namespace-teardown`); the scheduler runs under its own ServiceAccount
(`<release>-scheduler`) without it. These things keep it to the right one:

- the server reads the namespace just before the call and deletes it only when its
  `kobe.splittingatom.io/team-id` label is the deleted Workspace's id, by UID and resourceVersion
  (a namespace changed in between is left alone; a namespace of that name labelled for another
  team is never deleted);
- the admission policy `<release>-…-server-scope` refuses a namespace delete outside the prefix,
  of a namespace not labelled as a team namespace, or by anyone but the server;
- before its first delete the server dry-runs a delete of the release namespace (and of an
  unlabelled namespace under the prefix, if there is one), which the policy must refuse
  (otherwise the step fails and is retried; nothing is deleted);
- a legal hold covering the Workspace stops the deletion before the namespace goes: the delete is
  sent under the same legal-hold lock the other deletion steps take.

A Workspace nobody used has no namespace: the step does nothing. The job checks every minute until
the namespace is gone.

#### Troubleshooting a workspace deletion

**A deletion halted.** `kaiju workspace deletion-status <slug>` (or the deletion's
`GET /v1/site/teams/<id>/deletion`, under `progress`) shows `halted`:

- `legal_hold`: a legal hold covers the Workspace (on it, on one of its members, or Site-wide),
  requested or in force. What is left is kept for as long as the hold lasts. Once the hold is
  released (or a requested one denied or withdrawn), resume it.
- `failed`: one step failed 10 times in a row (retried after 1 minute, doubling up to 1 hour).
  `last error` names the step and the database's message. Common causes: a batch running into the
  job's 10-minute statement timeout on a very large or busy table (resume off-peak), object storage
  refusing to list or delete (credentials, a bucket policy or object lock on the site's prefix),
  the Kubernetes API refusing the namespace delete (the chart's `…-namespace-teardown`
  ClusterRole and admission policy must be from the same release as the server), or a
  nothing-left check that kept failing (`check:` names what was found; the job sends the deletion
  back to the step that owns it three times before it counts toward the halt). Fix the cause,
  then resume.

`deletion-resume` refuses a deletion that has not halted and sends nothing.

**A namespace stays Terminating.** If the namespace is still terminating 30 minutes after the
delete, the job records what is left in the deletion's progress (`GET
/v1/site/teams/<id>/deletion`, field `progress.kubernetes`: the namespace controller's
`NamespaceContentRemaining`/`NamespaceFinalizersRemaining` messages and the finalizers), logs
`workspace deletion: namespace stuck terminating for more than 30 minutes`, sets the gauge
`kaiju_workspace_deletion_namespaces_stuck`, and emails the Site admins once
(`kaiju workspace deletion-status` shows the same under `namespace:`). It keeps waiting and
**never removes finalizers itself**. To fix it:

```bash
kubectl get namespace <ns> -o jsonpath='{.status.conditions}'   # what is left
kubectl api-resources --verbs=list --namespaced -o name \
  | xargs -n1 kubectl get -n <ns> --ignore-not-found --show-kind   # the objects
```

Two finalizers are always listed and are normal: `kubernetes` (on the namespace's spec; the
namespace controller removes it once the namespace is empty) and `foregroundDeletion` (the
foreground delete; removed once its dependents are gone). The `NamespaceContentRemaining` and
`NamespaceFinalizersRemaining` messages name what they wait for.

Common causes: a PVC whose volume cannot detach (Longhorn: a node gone or the volume stuck
attaching; fix the volume, or the node, in Longhorn), a pod on a node that is gone (delete it with
`--grace-period=0 --force` once you know the node will not come back), or an API service that is
unavailable (`kubectl get apiservices | grep False`), which stops the namespace controller from
listing a kind. Remove a finalizer by hand only when you know the controller that owns it is gone
for good. Once the namespace is gone the deletion goes on by itself at the next minute.

## Egress

Sandboxes reach the internet only through the **egress proxy** (spec D28), and only over HTTPS:
`HTTPS_PROXY` points at it, the team NetworkPolicy allows nothing else, and the proxy admits only
team namespaces. It is **default deny**: a new site reaches nothing. Site admins define the
**ceiling** (Site console → Egress ceiling; presets: package registries, which start in the
ceiling, and git hosts, which start out of it); team admins **enable** domains within it (Team
console → Egress). `*.example.com` matches subdomains, never `example.com` itself. Changes apply
within a second (Postgres `LISTEN/NOTIFY`), without restarts.

For each `CONNECT host:443` the proxy checks the sandbox's egress session token, that its user is
still an active member of the team, the team's allowlist, then resolves the name itself and
refuses it if **any** address is private, loopback, link-local (cloud metadata), CGNAT, multicast
or reserved, or in `egressProxy.deniedCidrs` (add your pod/Service CIDRs if they are not private
ranges; IPv4 entries are also excluded in the proxy's NetworkPolicy). It connects to the address it checked and requires the TLS ClientHello's server name to
equal the CONNECT host. It never decrypts traffic. Plain HTTP and other ports are refused
(`egressProxy.allowedPorts`, default 443), except for domains with injected headers (below).

- **Internal targets** (e.g. a package mirror inside your network) must be allowed explicitly:
  add their addresses to `egressProxy.allowedInternalCidrs` and, because the proxy's own
  NetworkPolicy only lets it reach public addresses, a peer in `egressProxy.networkPolicy.extraEgress`
  (for an in-cluster Service: a `namespaceSelector`/`podSelector` for its pods; NetworkPolicy
  matches pods after Service translation). The domain must still be in the ceiling and enabled.
  `allowedInternalCidrs` is install-wide: every allowlisted host may then reach those ranges. For
  hosts served by this cluster's own ingress use `clusterIngress` (see [Same-cluster
  hosts](#same-cluster-hosts-internal)). Loopback, link-local (cloud metadata), unspecified,
  multicast and IPv4-embedding IPv6 addresses stay refused even inside a listed range, and an
  entry that starts in or covers one of those ranges (`0.0.0.0/0`, `169.254.0.0/16`,
  `128.0.0.0/1`) fails the chart schema and the proxy's startup; a private range such as
  `192.168.10.4/30` is fine.
- **External Postgres:** the proxy reads allowlists and writes its connection log as the app role.
  Set `egressProxy.networkPolicy.databasePeers` (an `ipBlock` or selector for your database) so its
  NetworkPolicy reaches only the database on `databasePort`; when empty it may reach any address on
  that port.
- **Known limit: domain fronting.** The proxy sees only the TLS server name. On shared hosting
  and CDNs (CloudFront, Fastly, Akamai, App Engine, GitHub Pages, …) a client can name an allowed
  front in TLS and ask for another customer's site inside the encrypted request. The consoles flag
  such domains; prefer a provider's own domain. Wildcards directly on a public suffix
  (`*.co.uk`, `*.github.io`) are refused (Public Suffix List). ClientHellos with Encrypted Client
  Hello (ECH/ESNI) are refused, since the real name would be hidden.
- **Revocation** reaches open tunnels: disabling a domain, changing the ceiling, removing a member
  or deactivating a user closes the affected tunnels within a second (and a re-check every 30 s
  catches anything missed). Tunnels also close when the session token that opened them expires
  (15 minutes) and after `egressProxy.limits.maxTunnelSeconds` (3600).
- **Unauthenticated sockets** have their own budget: 5 s to send the request head, at most
  `limits.unauthenticatedPerSource` (16) per source address (one sandbox pod) and
  `limits.unauthenticated` (1024) in total, so one sandbox's connection flood cannot take capacity
  from other teams' tunnels.
- **Limits** (per proxy replica): `egressProxy.limits.connectionsPerSandbox` (64),
  `connections` (4096), `bandwidthBytesPerSecond` per sandbox (20 MiB/s), `idleTimeoutSeconds` (300).
- **Logging:** every connection is counted in the audit log (`egress.connection`, aggregated per
  user, sandbox, host and outcome every `egressProxy.auditFlushSeconds`) and logged individually as
  JSON on the proxy's stdout. Blocked attempts are shown on the user's active run (`egress.blocked`).
- **Proxy credentials for tools:** Pi's environment is built from an allow-list, so the pod's
  `HTTPS_PROXY` (which has no credentials) does not reach the tools Pi runs. Instead
  kaiju-sandbox-agent keeps the sandbox's rotating egress token in a private file per Pi process
  (0600), and Pi gets `BASH_ENV=/opt/kaiju/egress-env.sh` (root-owned, in the sandbox image):
  every bash tool call sources it and exports
  `HTTPS_PROXY=http://<thread id>:<token>@egress-proxy.kaiju.internal:80` (and the lowercase and
  `HTTP_` variants), so curl, pip, npm, git and Python use the proxy with a fresh token, and a
  blocked request shows in the thread that made it. The token is never in a pod spec, Pi's
  environment or an argv, and the script pauses `bash -x` tracing while it handles it. It is in the
  tool shell's environment, though: a tool that prints its environment or proxy URL (`env`,
  `curl -v`) shows it in the tool result. That token is the sandbox's own, valid 15 minutes and only
  for the egress proxy. Processes
  started earlier keep the token they started with (15 minutes).

### Request access

Every block a request can fix offers **Request access** in the chat notice (D28: no user
self-allow). The sentence names who decides:

- **Host in the ceiling, not enabled for the team:** the team's admins decide. They are emailed
  (requester, blocked host, ceiling pattern, thread id; never a URL or the conversation) and the
  request is listed in Team console → Egress → Access requests.
- **Host outside the ceiling, or a name that resolves to an internal address:** the **site admins**
  decide. Every active site admin and the Owner is emailed, and the request is listed in Site
  console → Egress → Access requests (with its team).

A **site admin can approve from the card** (or the Site console): one step adds the pattern to the
ceiling and enables it for the requesting team. A **team admin can approve from the card** a request
whose pattern is already in the ceiling (team enablement only). Both can deny; everyone else only
asks, and the server checks the role whatever the page shows. The approver picks the **pattern**:
the exact host (default) or a parent wildcard of it (`*.parent`, never broader than the host's own
parents, never a public suffix, at least two labels after `*.`). Approving or denying settles every
pending request the pattern covers in that team. The requester sees the decision in the card ("Enabled
...; ask the agent to try again") and by email. A member may have 20 open requests and make 10 per
hour. Audited: `egress.request.created` (with scope), `egress.request.decided`,
`egress.ceiling.*`, `egress.domain.enabled`.

### Same-cluster hosts (Internal)

A name served by this cluster's own ingress (an app published next to Kaiju) resolves to the load
balancer address, which the proxy refuses as internal even when allowlisted. Allow it per domain:

1. A site admin marks the ceiling pattern **Internal (same cluster)** (checkbox in the card when
   approving a `forbidden_address` block, or in Site console → Egress, per row).
2. The chart opens only the ingress addresses, and only to such patterns:

```yaml
egressProxy:
  clusterIngress:
    enabled: true
    addresses: [192.0.2.10/32] # the ingress load balancer address
    namespace: kube-system # the ingress controller's namespace
    podSelector:
      matchLabels: { app.kubernetes.io/name: traefik } # k3s Traefik
    ports: [8443] # Traefik's pod port after servicelb/kube-proxy DNAT (not 443)
```

This sets `KAIJU_EGRESS_INTERNAL_TARGETS` and adds NetworkPolicy egress to the addresses (on
`allowedPorts`) and to the ingress pods (on `ports`). Enabled without all four fields, the chart
refuses to render. A host matched by an internal pattern may resolve only to global addresses or
those targets; any other allowlisted host that resolves to a private address stays blocked (DNS
rebinding safe), and loopback, link-local and cloud metadata are refused always. Clearing the flag
closes open tunnels that used it. `egressProxy.allowedInternalCidrs` still works but is broader
(every allowlisted host may reach those ranges); prefer `clusterIngress` for the cluster's own apps.

### Header injection

Team admins can configure up to 8 **injected headers** per enabled domain (Team console → Egress,
e.g. `Authorization` for a private package index). Values are sealed in Postgres with a dedicated
secret (`<release>-egress-headers`, key `secret`, generated and kept; or
`egressProxy.headerSecret` naming your own), held only by the server and the egress proxy. To
rotate it, move the old value to `secret-previous`, set a new `secret` and restart: the server
re-seals stored values at start-up, after which `secret-previous` can go. They are
**write-only**: the API and console list header names (to team admins only), never values; the audit log records names
only (`egress.header.set`, `egress.header.cleared`); disabling the domain deletes them.

Headers can't be added to an opaque HTTPS tunnel, and Kaiju does not intercept TLS (there is no
Kaiju CA). So for a domain with injected headers the sandbox uses **plain `http://` URLs**, and the
proxy upgrades them:

1. The tool sends `GET http://pkgs.example.com/simple/` to the proxy (its `HTTP_PROXY`), with the
   egress token. The proxy checks the token, membership and allowlist exactly as for CONNECT.
2. It requires injected headers for the matched pattern: plain HTTP to any other domain is still
   refused. It removes `Proxy-*`, hop-by-hop headers and any client header named like an injected
   one, sets `Host`, and adds the team's headers.
3. It resolves the name once, refuses internal addresses, connects to the checked address on 443
   and does TLS itself, with SNI = the domain and the certificate verified against it (system CAs).
4. It relays the response. A redirect to the same domain's `https://` URL is rewritten to `http://`
   (so the next request comes back and gets the headers); a redirect to another host is passed
   through and checked as its own request (headers are only ever sent to their own domain). A
   response header that echoes an injected value is dropped.

Headers need an **exact** domain: a wildcard (`*.example.com`) is refused, since the sandbox could
send them to any subdomain whose certificate it controls. Only GET, HEAD, POST, PUT, PATCH, DELETE
and OPTIONS are relayed (TRACE would reflect the headers). Limits: `egressProxy.upgrade.maxRequestBytes` (100 MiB), `maxResponseBytes` (2 GiB),
`timeoutSeconds` (600), plus the per-sandbox connection and bandwidth limits. A `CONNECT` to a
domain with injected headers is refused with a message pointing at `http://`. Pointing tools at
`http://` (the least surprising option: the URL says what happens, and nothing in the sandbox is
rewritten behind the user's back):

```bash
pip install --index-url http://pkgs.example.com/simple/ --trusted-host pkgs.example.com mypkg
npm install --registry http://npm.example.com/ mypkg
git -c url."http://git.example.com/".insteadOf="https://git.example.com/" clone https://git.example.com/org/repo.git
curl http://api.example.com/v1/items
```

**Limitation: absolute `https://` links in responses.** The proxy never rewrites bodies. A registry
that answers with absolute `https://<same domain>/…` URLs (some PEP 503 simple indexes link
files that way, npm metadata's `dist.tarball`, git LFS batch responses) makes the tool open a
CONNECT to that domain for the next step, which is refused (`headers_required`). Workarounds: use
an index that emits relative links (pip's simple index from most servers, e.g. devpi, pypiserver,
Artifactory's "relative" mode) so the files are fetched over `http://` too; for npm point the
registry's tarball base URL at `http://` (or set its "relative tarball URL" option); for git LFS
set `lfs.url` to the `http://` endpoint. If the files are served from another host (a CDN), enable
that host without injected headers and they are fetched over HTTPS normally.

pip needs `--trusted-host` (or `PIP_TRUSTED_HOST`) for an `http://` index; the hop from the proxy to
the domain is still verified HTTPS. Put these in the agent's instructions or the project's config
(`pip.conf`, `.npmrc`, `git config`) for the domains your team configured. Trust boundary: the
upstream sees the headers and its responses reach the sandbox, so configure headers only for
domains you trust with that credential; a body that echoes the credential is not filtered.

### Git for connected organizations

**What to set up, per host kind.** Everything below the table is how the pieces work; the table is
what an operator and the Workspace admin must have in place before the first connection tests.

| Host                                | Credential the Workspace admin creates                                                                                                                                                                                      | Operator                                                                                                                                                                     |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub (github.com)                 | A GitHub App (recommended) with repository permissions Metadata read, Contents, Pull requests and Issues read and write, and Administration read and write only if agents may create repositories; or a fine-grained token. | Allow `github.com` in the egress ceiling. Nothing else: Kaiju uses `api.github.com` and `github.com` only.                                                                   |
| GitHub Enterprise Server            | The same App or token on the server.                                                                                                                                                                                        | Allow the server's host in the egress ceiling; a private address also needs the internal marking (below). The base URL must be served on port 443.                           |
| Gitea (1.26.0 or later)             | A token of a bot account that belongs to only that organization, with scopes `read:user`, `read:organization`, `write:repository`, `write:issue`, and `write:organization` only if agents may create repositories.          | Allow the host in the egress ceiling; a private address also needs the internal marking and its range in the connectors' internal CIDRs (the server calls the API directly). |
| Forgejo (15.0.0 or later), Codeberg | The same token and scopes.                                                                                                                                                                                                  | The same.                                                                                                                                                                    |

Also required for all hosts: `server.tmpSizeLimit` of at least `7Gi` (default `8Gi`; Convert to
repo and the Repo mirror work in the server's `/tmp`), the egress proxy's internal key Secret
(generated by the chart), and, for a host with a certificate from a private authority, the CA
trusted by the server and the egress proxy ([Private certificate
authorities](#private-certificate-authorities)). A Site admin can limit the hosts Workspaces may
connect to (Site console, Settings, Git connections). Missing token scopes show up as a
`forbidden` message naming the scope when the connection is tested or first used.

When a Workspace connects a git organization (GitHub, GitHub Enterprise Server, Gitea, Forgejo),
the sandbox's git reaches it through the egress proxy without holding any credential (KOBE-763).
The sandbox sends plain-HTTP proxy requests for `http://<host>/<org>/<repo>.git/...`; for a
request in the strict git smart-HTTP grammar (`info/refs?service=git-upload-pack|git-receive-pack`,
`git-upload-pack`, `git-receive-pack`, under the connection's base path) the proxy asks the server
on its internal port 8082 (keyed with the chart-generated `<release>-egress-proxy-internal`
Secret, or `egressProxy.git.internalKeySecret` for offline renders). The server matches the
Workspace's connection (exact host and base path, the connected organization), decides fetch or
push (push needs the connection at Read and write, the Contributor role, and editor or owner on a
Repo's project) and hands back a per-repository credential (a GitHub App token narrowed to that
repository and to read or write, or the connection's token). The proxy adds it upstream over
verified HTTPS, keeps it in memory for at most 30 seconds, and never sends it to the sandbox:
responses carry allow-listed headers only, redirects and 401s are not relayed, and a response
that contains the credential is cut. Any other path on the host (its API, web pages) gets no
credential and follows the ordinary egress rules.

The git host must be in the site egress ceiling (the Workspace's connection stands in for the
team's own enablement). A self-hosted host on a private address also needs that ceiling pattern
marked internal with [same-cluster hosts](#same-cluster-hosts-internal), or its address in
`egressProxy.allowedInternalCidrs`. The base URL must be served on port 443.

Limits (`egressProxy.git`, per sandbox and proxy replica): fetch negotiation bodies 64 MiB,
responses (clone and fetch packs) 4 GiB, 30 minutes per request, 8 requests at once, 60 requests
burst then 2 per second, 30 different repositories per minute (each decision not in the proxy's
cache may cost the git host API calls against the connection's quota). The proxy asks hosts for
uncompressed responses and refuses encoded ones (git packs are compressed by git itself, so this
costs only the small ref advertisement); a git request may take up to `timeoutSeconds`, which also
raises the proxy's request-body deadline for header-injected uploads. The push limit is the connection's setting (default 1 GiB). Each fetch
and push is counted in `egress.connection` with its repository and service; each push also writes
an `egress.git_push` row with the refs it named.

Convert to repo (KOBE-765) pushes a project's history from the **server** itself, not through
the egress proxy: the server reaches the host directly under the connector address policy (so a
private host needs its range in the connectors' internal CIDRs as for any server-side git host
call). It builds the git objects in `/tmp/kaiju-git-conversions` (one conversion per server replica,
at most 2 GiB of content, up to about twice that on disk while a push is written) and streams each
push from there. The Repo mirror (KOBE-766) fetches into `/tmp/kaiju-git-mirror`: at most 816 MiB
per refresh, two at once. `server.tmpSizeLimit` (default `8Gi`: a conversion's 4 GiB, the mirror's
1.7 GiB and room for other temporary files) caps the server's `/tmp` emptyDir; the kubelet evicts
a pod that passes it, so keep it at least `7Gi` and count it in the node's ephemeral storage.

### The catalog's git mirror (optional)

A Site admin can back up the skill catalog one way to any HTTPS git remote (KOBE-343, spec SK29;
KOBE-1193): Site console → Skill Registry → **Back up to git**, with the repository address (no
credentials in it), a branch (default `main`) and a token. Nothing is needed in the Helm values. Each
approved catalog version becomes a commit under `skills/<name>/` (the package files and Kaiju's
`provenance.json`) and an annotated tag `<name>/v<semver>`, and `catalog.json` at the root is
regenerated. Kaiju only appends: commits go on top of the remote branch, nothing is ever
force-pushed, an existing tag is never moved (a tag with other content is reported as a conflict),
and Kaiju never reads the repository back.

- **Token**: one that can push to the repository (GitHub: a fine-grained token with Contents
  read/write on that repository only; Forgejo/Gitea: an access token with repository write, and the
  token owner's user name). It is stored sealed with the Site's envelope key and bound to the
  address; it never reaches a log or a sandbox.
- **Egress**: the remote's host must be in the **egress ceiling** (the page offers it): the server
  pushes through the egress proxy with a short-lived site token that the proxy allows ceiling hosts
  only (no team needs to enable it).
- **Public repositories**: before each push Kaiju looks whether the repository can be read without
  credentials. The first push to such a repository waits until a Site admin confirms it.
- **Token from a Secret**: installs that set `server.skillMirror.tokenSecret` keep working. That
  token is used while the console has none for the address:
  `kubectl -n <ns> create secret generic kaiju-skill-mirror --from-literal=token=<token>`, then
  `server.skillMirror.tokenSecret.name: kaiju-skill-mirror` (and `username` for Forgejo).

Pushes run after every approval and every five minutes for retries; a failing version backs off
(1 minute doubling to 6 hours) and its last error shows under **Back up to git** with a
**Retry now** button. Pushes and first failures are audited (`registry.mirror.*`). Changing the
remote URL pushes the whole published catalog (Approved and Deprecated versions) to the new
remote; Withdrawn, Revoked and suspended versions are never pushed.

### The Site Skills Repo

Kaiju's own skills ship in the server image, so a new site has them without internet access. Between
upgrades the server can also look for newer versions in a git repository: once a day it reads
`https://github.com/SplittingAtom/KaijuSiteSkills.git`, and **Site console → Skills Repos** shows what
is newer. Nothing changes until a Site admin presses **Update** (KOBE-1190).

- **Allow the host.** The server reads the repository only through the egress proxy, and only when
  the host is in the site egress ceiling. For the default address that is `github.com`; the page
  offers to add it. Until then the check records one refusal and sends nothing.
- **No internet access, or your own copy:** in the page's settings, point it at an HTTPS repository
  you run (the same `skills/<name>/` layout; the catalog's git mirror writes it too), or turn it off.
  A host on a private address also needs the internal marking, as for the mirror above.
- **Private repository:** enter a read-only token there. It is sealed with the server's envelope key
  and sent to that host only.

An upgrade never replaces a skill with an older copy: a version brought in from the repository stays
until the image ships a higher one.

### Governed skill import (optional)

Builders can import a skill into a new Workbench draft (KOBE-344, spec SK30) from a git
repository at a **full commit SHA** (and a folder in it), or from a zip URL with its **SHA-256**.
Only from the Site's **import allowlist** (Site console → Skill Registry; empty by default): an
entry `github.com` allows any repository there, `github.com/acme` only that owner's. Add each
host to the **egress ceiling** too: the server fetches once, through the egress proxy with a
short-lived site token, and never again (not at run time). A branch or tag is never used; a
commit no branch or tag reaches is refused. What it got is re-hashed and checked like an upload
(path rules, no symlinks or submodules, no `.git*` names, 5 MiB and 200 files), and the draft
records its origin (URL, commit, Kaiju's SHA-256, importer). The draft is private and goes through
evals, a version and review like any other: an import is never a catalog entry. Public hubs are
places to find skills, not sources.

## Models

Sandboxes reach models only through **Bifrost** (Apache-2.0, `bifrost.image`, pinned by digest) and
only via Kaiju's **model-gateway shim** (spec D30): no provider key ever enters a sandbox.

- **Configuration lives in Kaiju.** Site admins add **providers** (OpenAI, Anthropic, Gemini,
  Ollama, or any OpenAI-compatible endpoint such as vLLM) with their API keys, and publish the
  **model catalog** (aliases such as `fast`, `smart`, `local`); team admins enable a subset and a
  default (site console **Models and providers**, team console **Models**). Keys are stored
  sealed (AES-256-GCM) in Postgres, are write-only in the API, and are never logged or audited
  (only "key set/changed").
- **Which model a run uses.** The agent's pinned model if it has one, else the model the person
  chose for the conversation (the chat's model picker), else the team's default. A pinned or chosen
  model the team doesn't enable fails the run with a clear error; it never falls back silently.
- **Aliases are names, not models.** A conversation (or agent) keeps the alias it chose, so an
  alias removed from the catalog and **added again** with another provider or model is used again
  by every conversation that chose it, on the new target, once a team enables it. Re-pointing an
  alias (Edit) changes its model everywhere at once in the same way.
- **Output limit and context window** (KOBE-259): per catalog model, `max_output_tokens`
  (256..131,072) and `context_window` (1,024..10,000,000) on `POST/PATCH /v1/site/models/catalog`
  (site console **Models and providers**), plus a `reasoning` flag for models that think before
  answering. Unset values use `server.modelDefaults`: 16,384 output tokens, 32,768 for reasoning
  models (their hidden reasoning spends the same allowance), and a 128,000-token window. The run's
  model gets them as Pi's `maxTokens` (each call's `max_tokens`) and `contextWindow`. They are not a
  provider's maximum: set the values the provider documents; it refuses calls above its own.
- **Model listing.** The catalog editor suggests model ids from Bifrost's list for the provider;
  "Ask the provider" has Bifrost call the provider's list-models API with the stored key (audited
  `models.provider.models_refreshed`, 6 per minute per provider). The server itself never calls a
  provider.
- **Kaiju pushes it to Bifrost.** The server reconciles Bifrost through Bifrost's admin API: on every
  change (Postgres `LISTEN/NOTIFY`, within seconds) and every 30 s. One server replica leads (a
  Postgres advisory lock); `GET /v1/site/models` reports `gateway.in_sync` and the last error.
  Bifrost holds one customer (the site), one team per Kaiju team and one virtual key per member
  of each team, allowed exactly the team's enabled models. Kaiju owns this Bifrost: anything else
  configured in it (by hand, through its UI) is removed by the next sync.
- **Provider endpoints.** OpenAI, Anthropic and Gemini providers always use their vendor's
  endpoint; other providers' keys go only over `https://`; changing a keyed provider's endpoint
  requires entering the key again (a stored key is never sent somewhere new), and the audit log
  records the endpoint host. `bifrost.allowUnsafeProviderEndpoints` (Helm only, never the admin
  API) lifts the first two rules for test sites (the e2e suite's fake provider).
- **Sandboxes call the shim** (`model-gateway.kaiju.internal`) with their short-lived
  `kobe.model-gateway` session token as the API key (`Authorization: Bearer`, `x-api-key`,
  `x-goog-api-key` or `?key=`). The shim verifies it, checks that the user is still an active member
  and the sandbox not destroyed, hibernated or replaced (cached `modelGateway.cacheTtlSeconds`, 5 s:
  revocation takes at most that long), and forwards **inference paths only** (`/v1/chat/completions`,
  `/v1/responses`, `/v1/models`, `/anthropic/v1/messages[/count_tokens]`,
  `/genai/v1beta/models/<provider>/<model>:generateContent|streamGenerateContent|countTokens`) to
  Bifrost with the member's virtual key. Models are named `<gateway provider>/<model>` (the catalog
  API returns `gateway_model`); the shim refuses a model the team has not enabled itself, so a
  disable holds even while a push to Bifrost is failing. Limits per replica
  (`modelGateway.limits`): bodies up to 8 MiB, request bytes in memory 128 MiB in total and
  32 MiB per sandbox, 16 concurrent calls and 60 requests (then 10/s) per sandbox; beyond them 429. The shim's memory limit must cover `inflightBytes` + 256 Mi (checked at render time). Two
  replicas by default.
- **Network:** Bifrost admits only the shim and the server; its own egress is DNS and public
  addresses on `bifrost.networkPolicy.allowedPorts` (443). The shim admits only team namespaces and
  reaches only DNS, Bifrost and Postgres.
- **No calls to getbifrost.ai** (KOBE-1060). Bifrost would download its pricing and
  model-parameters datasheets from `getbifrost.ai` at start and every 24 h; the chart points both at
  empty local files instead (`framework.pricing` in its `config.json`) and turns off Bifrost's MCP
  server library sync, so Bifrost connects only to your model providers. Kaiju prices spend from its
  own catalog (Site → Models) and reads only token counts from responses, so spend is unaffected;
  what is lost is Bifrost's own cost numbers and its per-model request hints (it falls back to
  built-in defaults, e.g. Claude output limits). Bifrost logs one warning per sync
  (`model-parameters-sync: no usable records in URL feed`). An install that downloaded them before
  keeps the last copies in its store. To allow the download again, set
  `bifrost.downloadDatasheets: true` (the 443 egress rule already permits it).
- **Local models** (Ollama, vLLM on your network or in the cluster): set `allow_private_network` on
  the provider and add a peer for that host to `bifrost.networkPolicy.extraEgress`, e.g.
  `[{to: [{ipBlock: {cidr: 10.20.30.40/32}}], ports: [{protocol: TCP, port: 11434}]}]`.
- **One Bifrost replica, persistent.** Bifrost keeps virtual keys (and, with budgets, spend
  counters) in its own SQLite store on `bifrost.persistence` (1 Gi PVC; `Recreate` updates). Without
  persistence a restart loses them; the sync rebuilds everything within seconds (new virtual keys)
  but budget counters start over.
- **Server → Bifrost is plain HTTP inside the cluster** (Bifrost's admin password and provider
  keys cross the pod network unencrypted); NetworkPolicies limit who can connect, not who can
  observe node traffic. Use a CNI with encryption (e.g. WireGuard) if that matters to you.
- **Secrets:** `bifrost.keysSecret` (or a generated, kept `<release>-model-keys`) holds Bifrost's
  admin password and encryption key, and Kaiju's two sealing secrets (`provider-keys`: server only;
  `virtual-keys`: server and shim). Losing `provider-keys` means re-entering provider keys.
  **Rotating** `provider-keys` or `virtual-keys`: copy the old value to `provider-keys-previous` /
  `virtual-keys-previous`, put a new one in place, restart the server and shim; the sync re-seals
  stored values with the new secret within a minute; then remove the `-previous` key.
- **Bifrost logs no prompts** (`enable_logging: false`). Usage is recorded by Kaiju's shim
  (`run_usage`, KOBE-43): one row per model call with input, output and cache tokens taken from the
  provider's own usage report in the response (the final stream event or the JSON body), the model,
  latency, and the team, user and sandbox of the session token (plus the run, its thread and agent
  when Pi names an active run). A response without a usage report (a stream cut short, a request
  that did not ask for usage) is charged an estimate: request size / 4 input tokens and generated
  text / 4 output tokens, and at least the output the request allowed
  (`max_tokens` and kin, 8,192 when unset, capped at 131,072); a 5xx counts the same, a 4xx is
  free. So a call that is stopped or cut off is charged the model's full output limit (Pi sends it
  as `max_tokens`): a higher limit, such as the reasoning default, makes interrupted calls cost
  more. Background Responses (`background: true`, billed later) are refused. Per-call tool fees
  (hosted web search, image generation) are not in usage reports and not counted. The ledger is
  append-only. Rows are written right after each call.
- **Budgets and rate limits** (KOBE-42, D30): budgets in **dollars** (at catalog prices) and in
  **tokens** (input + output + cache reads + cache writes, every model; this is what caps models
  without prices such as Ollama Cloud's), each monthly with an optional daily cap, for the site
  (`PUT /v1/site/budget`, site admins; also the per-user request rate, default 60/min), each
  team, a team's **default member budget** (every member without one of their own) and single
  members (`/v1/team/budgets`, team admins; a team may only lower the rate). Periods are calendar
  months and days in **UTC**. At 80 % team admins (and the member, for their own budget; install
  admins for the site's) get an email (at most one per budget and threshold per period; an 80 %
  warning is skipped once 100 % is reached; at most 20 budget emails per person per day) and
  members see a banner in the chat; at 100 % the model-gateway shim refuses new model calls (402
  `budget_exhausted`), new runs are refused (429 `budget_exhausted`), and running ones finish
  their current step and end `budget_stopped`, pending approvals expire; audited
  `models.budget.reached`. A request whose input estimate alone exceeds a budget's limit is
  refused at once (402 `budget_below_call`, the run fails `model_budget_too_small`). A budget below
  one call's output allowance is fine: a call alone is admitted and may overshoot by that call. Calls in flight are never cut; each shim replica reserves what an
  admitted call may cost until its usage row lands (a member's reservations hold at most a quarter
  of what is left of a shared budget), so on one replica a budget is exceeded by at most the last admitted call plus estimation
  error. Replicas do not share reservations: with several, simultaneous calls can overshoot by up
  to about the budget that was left, per replica (Postgres-backed reservations are a follow-up). Enforcement is at the identities the session token proves, never the advisory run
  id. The per-user request rate is enforced by each shim replica (so up to replicas × the rate in
  total) and, site-wide, by Bifrost on each member's virtual key (pushed by the gateway sync).
  Bifrost's own dollar budgets are not used (it prices calls with its own list). Budget data is
  guarded in Postgres: spend counters change only through the ledger, alerts only for a budget
  really crossed in the current period, alert emails only with their alert.
- **Prices are optional, per catalog model**: `input_usd_per_mtok`, `output_usd_per_mtok` and
  optionally `cache_read_usd_per_mtok` / `cache_write_usd_per_mtok` (dollars per million tokens;
  cache prices default to the input price) on `POST/PATCH /v1/site/models/catalog`. Providers
  such as Ollama publish no prices: without input and output prices calls are counted in tokens
  with no cost. A call is priced when it is recorded (later price changes do not rewrite history).
  Dashboards: team console **Usage** (`GET /v1/team/usage`, team admins) and site console
  **Usage and spend** (`GET /v1/site/usage`, `site.usage.read`), both with `from`/`to` (at
  most 400 days) and `bucket` (`hour`/`day`); per run and per thread for whoever can read them
  (`GET /v1/runs/{id}/usage`, `GET /v1/threads/{id}/usage`).

### Vector search for memory (pgvector)

Memory search by meaning (KOBE-409) stores each memory's vector in Postgres with the
[pgvector](https://github.com/pgvector/pgvector) extension (PostgreSQL License). It is optional:
without it Kaiju runs as before and memory search uses word matching, and the Site console's
memory page says so.

- **Enable it.** pgvector is not a trusted extension and Kaiju's migration role is never a
  superuser, so install the pgvector package for your Postgres 17 server (or use a Postgres image
  that has it), then once, as a superuser, in Kaiju's database: `CREATE EXTENSION vector;` (bundled
  CloudNativePG does this itself for a new Cluster; see
  [Bundled Postgres](#bundled-postgres-cloudnativepg) for an existing one). The
  next Kaiju upgrade (or migration run) adds the vector columns; nothing else changes. If the
  migration role may create the extension itself, the migration does it.
- **Check it.** Site console › Settings › Memory shows "Search by meaning" with a count of
  memories that have vectors, or a notice naming what is missing.
- **Then** choose the embedding model there (the in-cluster model below, or an external one) and
  build vectors. Every embedding call goes through the model gateway with a server-call token
  (purpose `memory_embed`, `POST /v1/embeddings` only; sandboxes cannot reach it) and is charged
  to the member who caused it; the sync allows the chosen model on every member's virtual key so
  no workspace has to enable it. No vector index is created: as with full-text search, row-level
  security keeps each search to one workspace's memories.

### Embeddings (in-cluster CPU model)

Kaiju's embedding model (for Semantic Memory, KOBE-409) is reached only through the model gateway,
like every other model. By default the chart runs a small one in the cluster
(`embeddings.local.enabled: true`):

- **What runs.** llama.cpp's `llama-server` (MIT, `ghcr.io/ggml-org/llama.cpp`, pinned by build
  tag and digest; never `latest`) serving **nomic-embed-text v1.5** (Apache-2.0, 768 dimensions,
  the f16 GGUF, about 270 MB) on CPU: one replica, non-root, read-only root filesystem, requests
  1 CPU / 1 GiB and limits 2 CPUs / 1 GiB (`embeddings.local.resources`, `threads: 2`). No GPU.
- **In the gateway.** The server registers it in Bifrost as the keyless provider `kaiju-local`, so
  the model is `kaiju-local/nomic-embed-text`. It is the chart's, not a Site console provider:
  turning it off removes it from Bifrost on the next sync. The provider id `local` is reserved.
- **Network.** Only Bifrost's pods may connect (port 8080); sandboxes, the shim and the server
  cannot. Bifrost's egress policy gets a rule to it.
- **Where the model comes from.** An init container puts the file on a 1 Gi PVC
  (`embeddings.local.persistence`) and checks its sha256 on every start. With
  `model.download: true` (default) it downloads the pinned URL once; while download is on the pod
  may reach DNS and public HTTPS (a mirror on a private address needs
  `embeddings.local.networkPolicy.extraEgress`, and `model.url` pointing at it). The policy is
  per pod, so the running server keeps that egress too: **turn download off after the first
  start** (`model.download: false`; the file stays on the PVC and is still checked) and the pod
  has no egress at all. **Air-gapped:**
  set `model.download: false` and `persistence.existingClaim` to a claim that already holds
  `model.file` (copy the GGUF onto it, e.g. from a pod mounting the claim with `kubectl cp`); the
  pod then has no egress at all, and fails with a clear log line if the file is missing or its
  sha256 differs.
- **An external model instead.** Set `embeddings.local.enabled: false` and add the model as a
  Site console provider: a LAN Ollama (`ollama`, with `allow_private_network` and a
  `bifrost.networkPolicy.extraEgress` rule to its host on 11434) or a hosted provider with a site
  key (public HTTPS needs no extra rule). Either way the calls go through Bifrost.
- **Check it** (after a deploy): from the Bifrost pod, the only one allowed to connect,
  `kubectl -n <ns> exec deploy/<release>-bifrost -- wget -qO- --header 'Content-Type: application/json' --post-data '{"model":"nomic-embed-text","input":"hello"}' http://<release>-embeddings:8080/v1/embeddings`
  returns a 768-number vector; the same from any other pod times out. Bifrost lists the model:
  from the server pod, `GET $KAIJU_BIFROST_URL/api/models?provider=kaiju-local` with
  `Authorization: Bearer base64(kobe:$KAIJU_BIFROST_ADMIN_PASSWORD)` shows `nomic-embed-text`.

## MCP connectors

Sandboxes reach remote MCP servers only through the **MCP proxy** (spec D27): Streamable HTTP
servers only (no stdio), registered by site admins, enabled per team with an exposure
(read-only, all, custom). The proxy holds no database credentials and no connector credentials of
its own. For every request it checks the sandbox's `kobe.mcp-proxy` session token, then asks the
server on its **internal port 8082** (reachable only from the proxy's pods, and keyed with the
chart-generated `<release>-mcp-proxy-internal` Secret, or `mcpProxy.internalKeySecret` for offline
renders). The server's own calls to the proxy (the pinning probe and MCP Apps' calls) use the
proxy's **internal port 8081**, which its NetworkPolicy opens to server pods only, with a second
key from the same Secret (`routes-key`, one key per direction), and only for a connector's
registered URL. The server lists only the team's exposed, pinned tools, and decides every `tools/call`
with the same policy engine as the sandbox (D29): a call that needs approval runs only with a
valid signed approval for exactly that run, tool and input, used once. Every allowed call is
written to the audit log (`mcp.tool_call`) before the proxy forwards it.

The proxy connects to MCP servers **directly**, not through the egress proxy: the egress proxy
enforces the teams' sandbox allowlists, while connectors are governed by the site registry, and
the MCP proxy is not a sandbox. Its own NetworkPolicy allows DNS, the server's internal port, and
public addresses on `mcpProxy.allowedPorts` (default 443). It resolves each connector's host itself
and refuses private, loopback, link-local (cloud metadata) and reserved addresses unless listed in
`mcpProxy.allowedInternalCidrs` (an on-premises MCP server; add a matching
`mcpProxy.networkPolicy.extraEgress` peer for in-cluster targets). Loopback, link-local (cloud
metadata), unspecified, multicast and IPv4-embedding addresses are refused even when a listed range
covers them, and an entry that starts in or covers such a range fails the chart schema and
startup. Connector URLs must be HTTPS
(`mcpProxy.allowInsecureHttp` exists for development and CI only); redirects are not followed.
Limits per proxy replica: `mcpProxy.limits.callsPerSandbox` (8 concurrent), `requestBurst` /
`requestsPerSecond` (60, then 10/s), `maxRequestBytes` (1 MiB), `maxResponseBytes` (4 MiB),
`upstreamTimeoutSeconds` (55).

**Connector resources** (KOBE-1119/1120): when a Site admin turns resources on for a connector,
agents can list and read its MCP resources through the same proxy endpoint (each request decided
by the server; `ui://` and malformed URIs refused; nothing cached; the proxy sends a URI only to
that connector's own server). One read passes on at most the Site's read limit (default 4 MiB),
which can never exceed `mcpProxy.limits.resourceReadCeilingMib` (default 16, 1..64; given to the
server and the proxy alike). Reads are buffered in the proxy, so the ceiling also bounds its
memory per read in flight: raise `mcpProxy.resources.limits.memory` (512 MiB) before raising the
ceiling far. A larger answer is cut while it streams, and the agent is
told the limit.

**Credentials.** An `api_key` connector uses either **each member's own key** (the default:
members add it at My connectors) or one **site-wide key** (KOBE-303): in Site console →
Connectors choose "Whose key: Site-wide key", then "Site key" to enter, replace or remove it.
Every member of a team that enabled the connector then calls it with that key and needs no setup
(their page says "Provided by your organization"); members cannot add their own, and switching a
connector to the site key deletes the members' keys (switching back, changing its URL or its auth
kind deletes the site key). Team admins still enable the connector and choose its exposure, and
the server still decides every call (policy, exposure, approvals) and audits it with the member's
id; but the MCP server itself sees one identity for everyone, so its own logs cannot tell members
apart. Every key is sealed with the envelope key (`<release>-envelope-key`), shown only by its
last four characters, and never sent to a sandbox: the proxy fetches it from the server per call,
so a replaced or removed key takes effect on the next call. Setting and removing it are audited
(`mcp.connector.site_key_set` / `_removed`), never the value; the start-up sealed-key check covers
it like members' keys.

The key is bound to the connector URL it was set for: if the URL changes by any path, Kaiju stops
using it (members' calls fail, probes go without it) and the registry says to re-enter it. **Rollback
and rolling upgrades:** a release older than site-wide keys ignores them. After a `helm rollback`,
members of a site-key connector get "not connected" (the key stays stored, unused, and is used again
after rolling forward); while old and new server pods run side by side, an old pod may accept a
member's own key for a site-key connector (the new pods ignore it) and fails an auth-kind edit of a
site-key connector (a database check refuses it). Avoid editing site-key connectors during a rollout.

**Connectors per run (KOBE-451).** Each run records the connectors of its `run.start.mcp`, and the
server allows MCP calls, tool lists and key reveals only for those (and never one the member has
turned off in the thread). A run started by an older server pod during a rolling upgrade has no
such record: it is checked against its thread's turned-off connectors only. That fallback exists
for the rollout and is to be removed in the next release.

**Probing and drift.** Kaiju pins a connector's tools from its `tools/list`, and re-checks every
pinned connector each `KAIJU_CONNECTOR_REFRESH_SECONDS` (default 3600) for changed tools, which stay
disabled until a site admin approves them. **Re-probe** on a connector's row in Site console >
Connectors (site admins only; KOBE-430) runs that check now for one connector and says what it
found: no changes, N changed / added / removed (changed and new tools wait in the review), or why it
failed. It never overlaps the periodic check of the same connector, is limited to 5 per connector
per 10 minutes, and is audited with counts only (`mcp.connector.refreshed`). For a connector that asks for a credential, both probes
use the connector's site-wide key if it has one, else the own key of a site admin (KOBE-431): for a
pin the admin doing it, for the refresh the admin who last pinned or approved its tools, while they
are active and still a site admin. A member's key is never used. Which credential was used is
audited (`mcp.connector.probe_credential`, never the value). When no key is usable the refresh is
skipped: the registry page shows "Not checked for changes: needs a key", and site admins get an
in-app notice and an email (`mcp.connector.refresh_skipped`). To fix it, add your own key for the
connector at My connectors (in a team that enabled it) and pin or approve its tools, or give
it a site-wide key.

## Single sign-on (Microsoft Entra ID or OIDC)

People can sign in with your organization's identity provider beside Kaiju's own passwords and
passkeys (spec [sso-oidc-scim](specs/sso-oidc-scim.md)). Kaiju speaks OpenID Connect (no SAML):
Microsoft Entra ID has its own preset, any other provider with the authorization code flow and
PKCE S256 works as a generic OIDC provider. Who may sign in, and into which team with which team
role, comes from **access mappings** of the token's app roles (recommended) or groups; nobody
without a mapped value gets an account, and mappings never grant a site role. Optionally Entra
provisions and deactivates accounts over **SCIM**. Kaiju stores no access, refresh or ID tokens.

Single sign-on is on in the chart (`auth.sso.enabled: true`) but does nothing until a provider is
added. `auth.sso.enabled: false` is the kill switch: every provider, button, SSO route and SCIM
endpoint is refused, every session signed in through SSO ends, and local sign-in keeps working.
The site Owner created in first-run setup always keeps local sign-in (the break-glass account):
no SSO flow links it away, removes its password or passkey, or deactivates it through SCIM.

**Require single sign-on** (Site console, KOBE-774) turns password and passkey sign-in off for
everyone, the setup Owner included. It turns on only from an SSO session of an enabled provider,
turns itself off when the last enabled provider is disabled or deleted, and is not in force while
`auth.sso.enabled` is `false` or no provider can finish a sign-in. When the provider is down and
nobody can sign in, the break-glass is the operator CLI with the owner role (the chart's migrate
URL, as for `kaiju restore`): `KAIJU_DB_MIGRATE_URL=<migrate URL> kaiju sso allow-local-sign-in
--operator <name>`. It turns the setting off and records `identity.sso.required.disabled`
(`reason: break_glass`) in the audit log. Setting `auth.sso.enabled: false` also brings local
sign-in back, but switches single sign-on off for everyone.

### Register Kaiju in Microsoft Entra ID

You need: Kaiju's public URL (`https://<kaiju>`), a **slug** for the provider (lowercase letters,
digits and hyphens, for example `contoso`; it is part of the redirect URI and can't change), and
an Entra role that can register applications and grant admin consent.

1. **App registrations → New registration.** Name `Kaiju`; supported account types **Accounts in
   this organizational directory only (single tenant)**; redirect URI platform **Web**,
   `https://<kaiju>/api/auth/sso/callback/<slug>`. Note the **Application (client) ID** and the
   **Directory (tenant) ID** from Overview. Kaiju pins the tenant: an issuer or tenant of `common`,
   `organizations` or `consumers` is refused, and every token's `iss` and `tid` must match.
2. **Certificates & secrets → New client secret.** Copy the secret's **Value** (not its ID) at
   once. Put a reminder in your calendar before it expires; renewing means pasting the new value
   into Kaiju (Site console) or into the Kubernetes Secret (Helm). Certificate credentials
   (`private_key_jwt`) are not supported yet.
3. **API permissions.** Microsoft Graph delegated `openid`, `profile` and `email` (keep
   `User.Read`); **Grant admin consent** so people are not asked to consent one by one. Kaiju never
   calls Microsoft Graph.
4. **Token configuration → Add optional claim → ID token:** `email`, `upn` and `xms_edov`
   (accept the prompt to turn on the Microsoft Graph email permission). If `xms_edov` is not
   offered in the list, add it in **Manifest** under `optionalClaims.idToken` as
   `{ "name": "xms_edov", "essential": false }`. Kaiju takes the `email` claim only when
   `xms_edov` is true (the address's domain is verified by the tenant); otherwise it uses the
   UPN, which users can't edit. Either way the address counts as verified only in the provider's
   **allowed email domains** (step 9), and only verified addresses match invitations and admin
   "expected links".
5. **App roles → Create app role** for each team and role you want to grant, allowed member types
   **Users/Groups**. Use one naming scheme across your apps, `<App>.<Role>[.<Team>]`, for example
   value `Kaiju.Member.Research` and `Kaiju.TeamAdmin.Research`. The `roles` claim then carries only
   the roles assigned to the person and never hits the groups limit.
6. **Enterprise applications → Kaiju → Properties: Assignment required = Yes.** Then **Users and
   groups → Add user/group** and assign people or groups to the app roles. Assigning a **group**
   needs Entra ID P1 or P2; on the free tier assign users directly. Unassigned people can't get a
   token for Kaiju at all.
7. **Only if you map groups instead of app roles:** **Token configuration → Add groups claim →
   Groups assigned to the application**, emitted as Group ID in the ID token. A token with more
   than 200 groups carries an "overage" instead of the list; Kaiju never calls Graph for it and
   refuses that sign-in (`groups_overage`), leaving the person's team access unchanged. App roles
   avoid this.
8. **Multi-factor authentication (needs Entra ID P1 for Conditional Access).** Kaiju trusts the
   provider's MFA: with the Site console's **Require two-factor** on, an SSO sign-in counts only
   when the token proves MFA, and Entra proves it with an **authentication context**. Under
   **Protection → Conditional Access → Authentication contexts** create context **`c1`** (for
   example "Kaiju sign-in requires MFA", **Publish to apps** on). Then create one Conditional Access
   policy: target resources **Authentication context → c1**, the users or groups who use Kaiju,
   grant **Require multifactor authentication**. Kaiju asks Entra for `c1` at every sign-in (the
   `claims` request parameter) and reads the `acrs` claim. Without Conditional Access (Entra
   free tier) no token proves MFA: leave **Require two-factor** off, or every SSO sign-in is
   refused with "did not include multi-factor authentication" (`mfa_missing`).
9. **Add the provider to Kaiju** (below), then sign in once with a test account that has an app
   role you mapped.

### Add the provider to Kaiju

**In the Site console** (People → **Single sign-on** → **Add provider**): kind **Microsoft Entra
ID**, display name (the button says "Sign in with _display name_"), slug, **Directory (tenant)
ID**, client ID, client secret, **Access from: App roles**. **Test discovery** checks the
provider before you save; saving runs the same checks. The secret is sealed with the envelope key
(`envelope.keySecret`, required) and never shown again. New providers start turned off: **Turn
on** when the mappings are in place. Then add **SSO access mappings** (People): app-role value →
team → team role.

**As configuration** (read-only in the console except their mappings, upserted at every server
start): put the client secret in a Secret and list the provider under `auth.sso.providers`.

```bash
kubectl -n kaiju create secret generic kaiju-sso-contoso --from-literal=client-secret='<value>'
```

```yaml
auth:
  sso:
    providers:
      - slug: contoso
        displayName: Contoso
        kind: entra
        tenantId: "<directory (tenant) id>"
        clientId: "<application (client) id>"
        clientSecretSecret: { name: kaiju-sso-contoso, key: client-secret }
        accessClaim: roles
        allowedEmailDomains: [contoso.com] # the tenant's verified domains
        # mfaRule: { amr_any: [mfa], acr_any: [], acrs_any: [c1] } # the Entra default
        # maxSessionHours: 12 # end SSO sessions earlier than local ones
        # jitProvisioning: true # create accounts at first sign-in (needs a mapping)
        enabled: true
```

`allowedEmailDomains`, `mfaRule`, `maxSessionHours` and `jitProvisioning` have no field in the
console's form yet; for a console-made provider set them with
`PATCH /v1/site/sso/providers/<id>` as a site admin. While anyone is linked to a provider, its
tenant, issuer and subject claim can't change (`identity_settings_locked`): the same identity
would mean someone else. Add a new provider instead.

**A generic OIDC provider** (Keycloak, Okta, Authentik, ...): kind `oidc` with the exact
`issuer`; the discovery document must name that issuer and list `S256` in
`code_challenge_methods_supported`. The identity key is `sub` by default (`subjectClaim: oid` for
Entra-shaped providers), an address counts as verified only with `email_verified: true`, and MFA
is proven by an `amr` value in `mfaRule.amr_any` (default `mfa`, `hwk`, `swk`, `fido`, `otp`,
`sc`) or an `acr` in `mfaRule.acr_any`.

### Network and certificates

- **Egress from the server.** The server itself calls the provider: the discovery document, the
  signing keys and the token endpoint (the browser does the rest). For Entra that is
  `login.microsoftonline.com` on 443; local sign-in never contacts it. Those URLs pass Kaiju's SSRF
  guard: https on an allowed port (`auth.sso.allowedPorts`, default `[443]`), no private,
  loopback, link-local or metadata address and no redirects. With
  `server.networkPolicy.restrictEgress` ([Server and web egress](#server-and-web-egress-optional))
  public addresses on 443 are already allowed; an on-premises provider needs a rule in
  `server.networkPolicy.extraEgress`. Without it, if your namespace denies egress by default, turn
  on `auth.sso.networkPolicy.enabled` (DNS plus HTTPS to public addresses, or to
  `auth.sso.networkPolicy.cidrs`) **beside** your own allow rules for Postgres, S3, SMTP and the
  Kubernetes API, since it makes the server's other egress default-deny.
- **An on-premises provider** on a private address: list its range in
  `auth.sso.allowedInternalCidrs` (a private range; loopback, link-local and metadata ranges are
  refused, as for the proxies), and give its CA in `server.extraCaBundle`
  ([Private certificate authorities](#private-certificate-authorities)).
- **SCIM is inbound:** Entra's provisioning service must reach `https://<kaiju>/v1/scim/v2/<slug>`
  from the internet. For a Kaiju that is not reachable from outside, Microsoft's on-premises
  provisioning agent is your option (outside Kaiju).

### SCIM provisioning from Entra (optional)

With SCIM, Entra creates accounts before first sign-in, renames them, and deactivates them when
they are unassigned or blocked; deactivation ends their sessions at once. Kaiju never deletes
users and never deactivates the Owner or a site Admin through SCIM.

1. In Kaiju: Site console → **Single sign-on** → the provider's **SCIM** → **Create token**. Copy
   the token (shown once) and the **Tenant URL** (`https://<kaiju>/v1/scim/v2/<slug>`). The
   provider must be turned on.
2. In Entra: **Enterprise applications → Kaiju → Provisioning**, mode **Automatic**; **Admin
   credentials**: Tenant URL and Secret Token; **Test Connection**.
3. **Mappings → Provision Microsoft Entra ID Users → attribute mappings:** set **`externalId` ←
   `objectId`** (edit the existing `externalId` row or add one). Kaiju refuses a user without it
   (`externalId is required`): the object ID is the same `oid` Kaiju keys sign-ins on, so SCIM and
   sign-in meet on one account. Keep `userName` ← `userPrincipalName` and `active` ← the default
   expression. **Turn off "Provision Microsoft Entra ID Groups"**: Kaiju has no SCIM Groups
   endpoint yet, so team access comes from the token's app roles at sign-in.
4. **Settings → Scope: Sync only assigned users and groups**, then **Provisioning Status: On**.
5. Rotate the token before it leaks or with your schedule: **Rotate** adds a second token (at most
   two live), put it in Entra, then **Revoke** the old one. After restoring an older backup,
   rotate every SCIM token ([backup-restore.md](backup-restore.md#single-sign-on-and-scim)).

### Shared tenant

Kaiju usually shares an Entra tenant with your other in-house apps. Single sign-on across them
needs nothing in Kaiju (it comes from Entra's own session); these conventions keep the apps
separate and their users comparable:

- **One app registration per app**, each with its own client ID, secret, redirect URI, app roles,
  Conditional Access targeting and SCIM job, and **Assignment required** on. Never share Kaiju's
  registration with another app: each app's tokens carry its own audience (`aud` = its client
  ID), so a token issued for Kaiju is never accepted by another app and the other way round.
- **Identity key `oid` + `tid`** in every app, never the email address or UPN (both can change).
  Kaiju keys on (`provider`, `oid`) and pins the provider to one `tid`.
- **Issuer pinned to the tenant**, `https://login.microsoftonline.com/<tenant-id>/v2.0`, with `tid`
  checked; `common` and `organizations` refused (Kaiju refuses them at save).
- **One Conditional Access MFA policy targeting all the apps** (step 8: add each app, or each
  app's authentication context, to the same policy), so every app's tokens carry the MFA proof
  Kaiju trusts.
- **App roles assigned to groups**, named `<App>.<Role>[.<Team>]` in every app
  (`Kaiju.Member.Research`, `Catalyst.Reader`), which also avoids the groups overage.
- **Separate sessions.** Each app's cookies stay on its own host, never the parent domain (Kaiju
  sets no cookie domain). Signing out of one app does not sign out of the others, and
  signing out of Kaiju does not sign out of Entra, unless you configure front-channel logout on
  purpose (Kaiju does not offer it).
- **A local break-glass admin in each app.** Kaiju's is the Owner created in first-run setup: keep
  its password or passkey in your secret store; it signs in even when Entra is down or
  `auth.sso.enabled` is false.
- **App-to-app calls.** When Kaiju calls another app for a person (for example an MCP connector
  with per-member keys), the target app exposes an API scope on its own registration and Kaiju gets
  a token for that audience for the person (the connector's OAuth flow, or on-behalf-of). Kaiju
  never forwards its own ID or access token to another app.

### Check the setup

- `kubectl -n kaiju logs deploy/kaiju-server | grep "single sign-on"`: "single sign-on providers
  from the chart applied" for Helm providers (or the reason they were not).
- Site console → Single sign-on → **Test**: every check passes (tenant pinned, address allowed,
  document fetched, issuer equal, code flow, PKCE S256, endpoints allowed).
- A test person with a mapped app role signs in and lands in the mapped team; one without lands
  back on the sign-in page with "can't be used for this site yet". Audit log:
  `auth.sign_in.succeeded` / `auth.sign_in.failed` with `method: sso` and the precise reason.
- The offline proof of the whole Entra flow (mock Entra in k3d, CI shard `gate-sso`) is
  `e2e/gate-sso.sh`.

## Install

Create the Secrets the chart references, then install:

```bash
kubectl create namespace kaiju
kubectl -n kaiju create secret docker-registry ghcr-pull \
  --docker-server=ghcr.io --docker-username=<user> --docker-password=<read:packages token>

# External Postgres: an app-role URL (non-owner, NOSUPERUSER NOBYPASSRLS) and an owner URL.
# Also create the Skills QuickSetup role (see "Upgrade notes", KOBE-1092) unless the owner has CREATEROLE.
kubectl -n kaiju create secret generic kaiju-db \
  --from-literal=app-url='postgres://kobe_app:...@db:5432/kobe' \
  --from-literal=migrate-url='postgres://kobe_owner:...@db:5432/kobe'

kubectl -n kaiju create secret generic kaiju-s3 \
  --from-literal=access-key-id=... --from-literal=secret-access-key=...

# SMTP credentials, if your relay needs AUTH (omit smtp.existingSecret otherwise).
kubectl -n kaiju create secret generic kaiju-smtp \
  --from-literal=username=... --from-literal=password=...

helm install kaiju charts/kaiju -n kaiju \
  --set global.imagePullSecrets[0].name=ghcr-pull \
  --set ingress.host=kaiju.example.com \
  --set ingress.tls.clusterIssuer=letsencrypt \
  --set postgres.external.existingSecret=kaiju-db \
  --set s3.endpoint=https://s3.example.com --set s3.bucket=kaiju --set s3.existingSecret=kaiju-s3 \
  --set smtp.host=smtp.example.com --set smtp.from='Kaiju <kaiju@example.com>' \
  --set smtp.existingSecret=kaiju-smtp
```

**HTTPS and HSTS.** When the public URL is https (`ingress.tls.enabled`, the default, or an https
`publicUrl`), the server and the web send `Strict-Transport-Security: max-age=31536000`, so
browsers refuse plain HTTP to that host for a year. A plain-HTTP install sends none. Set
`ingress.hsts.includeSubDomains=true` only when every subdomain of the public host's domain
serves HTTPS; leave it off (the default) when Kaiju shares a parent domain with other sites. The
server also sends `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY` on every response
except the frames Kaiju embeds in its own page.

### First run: to the first chat

`helm install` leaves a site with no users. To get to a first chat (not on a site you are about
to restore a backup into: see [Backup and restore](#backup-and-restore)):

1. **Create the Owner.** Open `https://<ingress.host>/setup`. The wizard asks for the setup token,
   which proves you control the site:

   ```bash
   kubectl -n kaiju get secret kaiju-auth -o jsonpath='{.data.setup-token}' | base64 -d
   ```

   (with `auth.existingSecret`, the `setup-token` key of that Secret). Setup runs once; afterwards
   `/setup` is closed. Kaiju accepts 10 setup attempts per client address in 10 minutes. If the
   wizard says "Too many setup attempts" although you made few, `auth.trustedProxies` is probably
   wrong, so every visitor counts as one address (or as one shared "unknown" bucket). Fix it, or
   create the Owner straight on the server, which then counts as its own address:

   ```bash
   kubectl -n kaiju port-forward svc/kaiju-server 8080:8080 &
   curl -s http://localhost:8080/v1/setup -H 'content-type: application/json' -d \
     '{"setupToken":"<token>","email":"<you>","name":"<your name>","password":"<12+ characters>"}'
   ```

2. **Add a model.** Site console → **Models and providers**: add a provider with its API key, then a
   catalog model with an alias (for example `fast`). See [Models](#models). Bifrost picks the
   configuration up within seconds.
3. **Create a team.** Site console → **Teams**: a slug, a name and its team admin. The server
   creates the team's namespace `kaiju-team-<slug>` and its sandbox policies itself (by the first
   sandbox at the latest).
4. **Enable the model for the team.** Team console → **Models**: enable it and make it the default.
   Invite members from **Members** (an email through SMTP).
5. **Start a chat.** The first message of each member starts their sandbox (a cold start of the
   sandbox image under gVisor); later chats reuse it.

If the first chat fails with a model error, check that the team has a default model and that the
gateway is in sync (site console **Models and providers**); if it waits for a sandbox, see
[Sandboxes](#sandboxes) and `kubectl -n kaiju-team-<slug> get pods,events`.

### Object storage (S3)

Kaiju keeps a durable copy of every sandbox's `/workspace` in the bucket (`sandbox.workspaceSync`,
on by default once `s3.bucket` is set), so a lost or rebuilt volume loses no files. Only the
server holds the S3 credentials: sandboxes send and fetch files through the server's sandbox port
and get no network path to the object store. Objects live under
`teams/<team-id>/users/<user-id>/workspace/<sha256>` (plus `…/shared/<id>` for shared files).
Give the credentials read, write and delete on the bucket (collection deletes unreferenced
content). Without `s3.bucket`, workspace sync stays off and the server logs a warning.

Use an `https://` endpoint. A plain `http://` endpoint works, but every workspace file and the
request signatures then travel unencrypted, and the server logs a warning at every start
("KAIJU_S3_ENDPOINT is plain http"); accept it only on a network you trust.

`sandbox.workspaceSync.maxFileSize` (default `1Gi`) is the largest file workspace sync stores;
larger files stay on the volume only. It can be at most `5Gi`, the largest object S3 accepts in a
single PutObject or CopyObject request; the chart and the server refuse more.

**Versioning, lifecycle rules and object lock.** Kaiju deletes objects with plain `DeleteObject`
(thread purges, Trash, offboarding, retention periods from its nightly retention pass;
workspace collection every `sandbox.workspaceSync.collectSeconds`): an object leaves the bucket
within about a day of the deletion in Kaiju, later while the pass is paused (`retention.paused`)
or behind. On a versioned bucket
that only adds a delete marker: the bytes stay as a noncurrent version until a lifecycle rule
removes them. Versioning is still recommended (it lets you recover objects deleted or overwritten
by mistake; see [Backup and restore](#backup-and-restore)), together with these lifecycle rules on
the bucket (or on Kaiju's `s3.prefix`):

| Rule                                                     | Recommended | Why                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NoncurrentVersionExpiration`                            | 30 days     | the recovery window, and the delay after which data Kaiju deletes is erased from storage, counted from the nightly retention pass that deletes the object (within about a day of the deletion; longer while `retention.paused` is set or the pass falls behind); the guide's [Retention and deletion](guide/reference/retention-and-deletion.md) page says so |
| `Expiration` with `ExpiredObjectDeleteMarker: true`      | on          | removes delete markers left once their noncurrent versions are gone                                                                                                                                                                                                                                                                                           |
| `AbortIncompleteMultipartUpload` (`DaysAfterInitiation`) | 3 days      | a server stopped mid-upload leaves parts no listing shows and no Kaiju sweep can remove                                                                                                                                                                                                                                                                       |

You may choose another noncurrent period; it is then the erasure delay your members should be
told. For example, with the AWS CLI (most S3-compatible stores accept the same document):

```bash
aws s3api put-bucket-lifecycle-configuration --bucket kaiju --lifecycle-configuration '{
  "Rules": [{
    "ID": "kaiju-erasure", "Status": "Enabled", "Filter": {"Prefix": ""},
    "NoncurrentVersionExpiration": {"NoncurrentDays": 30},
    "Expiration": {"ExpiredObjectDeleteMarker": true},
    "AbortIncompleteMultipartUpload": {"DaysAfterInitiation": 3}
  }]
}'
```

At start the server reads the bucket's versioning and lifecycle configuration and logs a warning
("bucket versioning is enabled and no lifecycle rule expires noncurrent versions") when
versioning is on and no enabled rule expires noncurrent versions of Kaiju's objects. Stores that do
not implement those calls, or credentials that may not read them, give no warning.

Object lock, if you use it, must be in **governance mode** with a retention period no longer than
the noncurrent period above (30 days): locked versions cannot be removed before their lock ends,
so Kaiju's deletes then take effect only after it. **Compliance mode is advised against**: nobody,
not even the account owner, can shorten it, so a purge, an offboarding or an erasure request
cannot reach the bytes until the lock expires.

`s3.prefix` (default empty) puts every object under a key prefix, for a bucket shared with other
applications. It must be relative and end in `/` (for example `kaiju/`; letters, digits and
`! _ . * ' ( ) / -` only); the chart rejects anything else. It is applied on the server and the
scheduler (`KAIJU_S3_PREFIX`). Changing it on an existing site hides the objects written under
the old prefix, so move them first or keep the old value. `kaiju backup` and `kaiju restore` read
`KAIJU_S3_PREFIX` too; set it to the same value.

### Timeouts (Postgres and S3)

A stuck network call must never pin a database transaction, its locks or a pooled connection
(KOBE-732). Kaiju bounds both sides:

- **App-role sessions.** Every connection the server (its event-stream reader included),
  scheduler, model gateway and egress proxy open as the app role runs `SET statement_timeout = 120000` (2 min) and
  `SET idle_in_transaction_session_timeout = 300000` (5 min) before first use. A statement
  running longer is cancelled (SQLSTATE `57014`); a transaction left idle longer is ended by
  Postgres and its locks released. Nothing retries the cut work automatically: the request fails
  with an error (logged as `database connection lost` with `sqlstate: 25P03`, the error an
  `IdleInTransactionTimeoutError`), and a background job picks the work up on its next pass. The nightly
  retention purge and run-event compaction batches raise the statement timeout to 10 min for
  their own transaction. The server and scheduler read `KAIJU_DB_STATEMENT_TIMEOUT_MS` and
  `KAIJU_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` (milliseconds, `0` turns one off); the chart does not
  set them, so the defaults apply. The settings are sent with `SET`, not as startup parameters,
  so a session-mode PgBouncer in front works unchanged.
- **New connections only.** The timeouts take effect on connections opened by this release's
  pods; the upgrade's rollout replaces every pod, so nothing is left to do for Kaiju itself.
- **External Postgres: role defaults for every other client.** Give the app role the same
  defaults, so a session opened outside Kaiju's services (a `psql` as `kobe_app`, a debugging
  tool) is bounded too. Run as a superuser (or a role with `CREATEROLE` and `ADMIN` on the app
  role; the migration Job's owner role has neither, so Kaiju cannot set them itself):

  ```sql
  ALTER ROLE kobe_app IN DATABASE kobe SET statement_timeout = '2min';
  ALTER ROLE kobe_app IN DATABASE kobe SET idle_in_transaction_session_timeout = '5min';
  ```

  Role defaults, too, apply only to sessions opened afterwards. Do not set them on the database
  owner or on the backup role: migrations build indexes and backfill for longer, and
  `kaiju backup` holds its snapshot transaction open, idle, for the whole dump (it turns both
  timeouts off for its own session anyway). With bundled CloudNativePG the same commands work
  in `psql` on the primary (`kubectl -n kaiju exec -it kaiju-pg-1 -c postgres -- psql -d kobe`);
  they are optional there.

- **Object storage.** The server's and the `kaiju` CLI's S3 clients give up on a connection that
  is not established within 5 s and on a request whose socket stays silent for 60 s (nothing
  sent or received; the SDK then retries). This is an idle timeout, not a total one: an upload or
  download of a large file runs as long as bytes keep moving. It also applies to a download whose
  reader stalls: a browser that pauses a thread export (ZIP) or a file download for more than
  60 s leaves the object stream silent, the download is cut, and the browser reports it failed
  (start it again). Object calls made while a
  transaction holds locks also have a total bound: deletes 30 s (then aborted, 10 s to settle),
  memory writes and restores 30 s. Override with `KAIJU_S3_CONNECT_TIMEOUT_MS` and
  `KAIJU_S3_IDLE_TIMEOUT_MS` on the server.
- **Kubernetes.** Each Kubernetes API call of the server gives up after 10 s, including those
  made under a row or legal-hold lock (hibernation, workspace volume deletes).

### Postgres connections

Every Kaiju pod that uses the database holds up to a fixed number of connections (KOBE-736). Pools
open lazily, so a quiet install uses far fewer; size Postgres for the full pools, because peaks
and rollouts fill them.

| Component     | Per pod (chart value)                                                                                                                            | Default pods | Default total |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ------------- |
| server        | query pool `server.database.poolMax` (10) + event-stream pool `server.database.streamPoolMax` (4) + Site facts pool (4) + 1 LISTEN + 1 run hints | 2            | 40            |
| scheduler     | `scheduler.database.poolMax` (10) + Site facts pool (4) + 1 LISTEN + 1 run hints                                                                 | 1            | 16            |
| model gateway | `modelGateway.database.poolMax` (10) + 1 LISTEN + member rate limiter `modelGateway.database.ratePoolMax` (2)                                    | 2            | 26            |
| egress proxy  | `egressProxy.database.poolMax` (10) + 1 LISTEN                                                                                                   | 1            | 11            |
| **total**     | connections = replicas x (pools + listener + run hints), summed over components                                                                  |              | **93**        |

The Site facts pool (KOBE-934; fixed at 4, counted since KOBE-966) reads members' Site credential
facts from inside a team transaction without waiting on the query pool; it keeps one connection
open while idle (KOBE-1152), so a message's run start does not open a new session first. The run hints connection
(KOBE-979, one per server and scheduler pod) sends the event stream's NOTIFY hints after each
commit, so a busy query pool never holds them up. The MCP proxy, the web and Bifrost hold no
Postgres connection.

On top of that: a rollout starts one extra pod per Deployment before the old one stops (server
+20, scheduler +16, model gateway +13, egress proxy +11 at the defaults, so +60 if every
Deployment rolls at once), the migration Job uses 2, `kaiju backup` up to 4, and Postgres reserves
`superuser_reserved_connections` (3) for superusers. At the defaults a full rollout peaks near
165 if every pool were full at once; in practice pools rarely are (an idle install holds about
15). The bundled CloudNativePG cluster defaults to `max_connections: "200"` for this reason
([Postgres sizing](#postgres-sizing)); PostgreSQL's own default of 100 is too low for the chart
defaults. Give Postgres headroom when you add replicas or raise pool sizes:

- **External Postgres:** raise `max_connections` on the server (200 for the defaults), or lower
  the pool sizes above. A session-mode PgBouncer in front works (LISTEN and advisory locks need
  session mode; never transaction mode, see [No connection pooler](#high-availability-cloudnativepg)).
- **Bundled CloudNativePG** (`postgres.mode=cnpg`, supported in production): set
  `postgres.cnpg.parameters`, passed to the Cluster's `spec.postgresql.parameters` over the
  chart's defaults (string values; CloudNativePG restarts the instances for settings that need
  it):

  ```yaml
  postgres:
    cnpg:
      parameters:
        max_connections: "300"
  ```

Each connection names its service in `pg_stat_activity.application_name`: `kaiju-server` /
`kaiju-scheduler` (query pool), `kaiju-event-stream` (the server's stream pool),
`kaiju-server-listen` / `kaiju-scheduler-listen` (the one LISTEN connection per process, which
carries every notification channel), `kaiju-server-hints` / `kaiju-scheduler-hints` (the run
hints connection, KOBE-979), `kaiju-gateway`, `kaiju-gateway-listen` and `kaiju-gateway-rate`
(the member rate limiter's pool, KOBE-810),
`kaiju-egress-proxy` and `kaiju-egress-proxy-listen`, `kaiju-migrate`, `kaiju-cli`:

```sql
SELECT application_name, count(*) FROM pg_stat_activity
 WHERE datname = 'kobe' GROUP BY 1 ORDER BY 2 DESC;
```

The LISTEN connections set server-side TCP keepalives (`tcp_keepalives_idle = 30`,
`tcp_keepalives_interval = 10`, `tcp_keepalives_count = 3`), so Postgres drops the backend of a
pod that vanished (node lost, half-open socket) in about a minute, together with the model
gateway sync's leader lock it may hold. A replica that lost its own connection also ends its old
backend itself when that still holds the lock (same role, same `application_name`, same
`backend_start`). A pooler or a managed Postgres may ignore or refuse these settings (a warning in
the server log); if the role may not end its old backend either, the lock frees only once the
operating system's TCP keepalive gives up, by default after about two hours, and the gateway
configuration is not synced until then.

At start each server works out this budget for the configured replicas (from the values above,
which the chart passes as `KAIJU_DB_BUDGET_SERVER_REPLICAS` and `KAIJU_DB_BUDGET_PEER_CONNECTIONS`)
and logs a warning (`postgres connection budget exceeds max_connections`) when it comes to more
than `SHOW max_connections` minus 10. It is an estimate of full pools in steady state: rollout
pods, the migration Job and backups are not counted, and nothing is refused because of it.

### Postgres sizing

The chart's defaults (two server and two model gateway replicas, the pools above) and the
bundled CloudNativePG cluster's default settings are sized for **10 members running 30 chat
sessions at once** (KOBE-966). What one active chat session costs Postgres:

| Per active session           | Cost                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sending a message            | a few short transactions: the run and its first events, the thread, the memory recall for the run                                                                                                                                                                                                                                                                |
| While the answer streams     | one append transaction per batch of sandbox frames (at most every 75 ms, so at most about 13 a second): the run's cursor (`runs` row update), the new `run_events` rows, mirrored `thread_entries` when a message completes; no `NOTIFY` (KOBE-979: each server pod sends the hints after commit, at most one `NOTIFY` transaction every 20 ms for all its runs) |
| Each member watching the run | one read of the new events per `NOTIFY` on the event-stream pool of the server pod that holds the stream (reads of one run are shared on a pod)                                                                                                                                                                                                                  |
| Each model call              | on the model gateway: a budget reservation and a member-rate check (one round trip each, the rate check on its own small pool), then `run_usage` rows; member and budget facts are cached for a few seconds                                                                                                                                                      |
| Connections                  | none of its own: every pool is shared, a transaction holds a connection for a few milliseconds, and the event stream holds none while it waits for the next `NOTIFY`                                                                                                                                                                                             |

So 30 sessions, about half of them streaming at any moment, come to a few hundred short
transactions a second; the pools at their defaults (10 + 4 per server pod) are not the limit, and
`max_connections` covers rollouts and backups rather than sessions. `e2e/load-chat.sh` measures an
install with a stub model (no model tokens): it drives N members x M sessions and records the
p95 latencies, the peak connections, lock waits and the transaction rate.

**Measured (KOBE-966, a test install on Longhorn, 2026-12-11).** 10 members x 3 sessions for 5
minutes, about 800 turns: no errors, at most 58 connections in use (of 200), about 700
transactions a second, Postgres at under one CPU and about 550 MiB. p95: sending a message
0.5-1.2 s, first event 0.6-1.4 s, a whole turn 11 s (mostly the sandbox and model path), thread
reads 0.1-0.2 s. The first limit was commit latency: every streamed batch sent a `NOTIFY`, and
Postgres serialises the commits of notifying transactions on one lock through their WAL flush,
so the storage's fsync time set the pace (lock waits over 1 s appear in the log with
`log_lock_waits`). Since KOBE-979 the streamed batches commit without a `NOTIFY` (they can share
WAL flushes) and each server pod sends the hints afterwards, coalesced per run; fsync latency
still bounds the commit rate, so put Postgres on storage with low fsync latency (local SSD, or
Longhorn with data locality) before adding members.

**Settings for this tier.** The bundled cluster's defaults (`postgres.cnpg.parameters` and
`postgres.cnpg.resources`); apply the same to an external Postgres:

| Setting                                                                             | Value                                         | Why                                                                                                      |
| ----------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `max_connections`                                                                   | 200                                           | the pools at the defaults (93) plus a full rollout, the migration Job, backups and operators (about 165) |
| `shared_buffers` / `effective_cache_size`                                           | 512MB / 1536MB                                | a quarter / three quarters of a 2 GiB pod                                                                |
| `work_mem` / `maintenance_work_mem` / `autovacuum_work_mem`                         | 8MB / 128MB / 64MB                            | short OLTP queries; faster vacuum and index builds; each of the 3 autovacuum workers capped              |
| `max_wal_size` / `min_wal_size` / `checkpoint_timeout`                              | 2GB / 256MB / 10min                           | fewer, spread-out checkpoints under streaming writes                                                     |
| `wal_compression`                                                                   | on                                            | less WAL for the `runs` and `run_events` page images                                                     |
| `random_page_cost`                                                                  | 1.1                                           | SSD-backed block storage (Longhorn)                                                                      |
| `autovacuum_vacuum_scale_factor` / `_insert_scale_factor` / `_analyze_scale_factor` | 0.05 / 0.05 / 0.02                            | `runs` is updated on every streamed batch; `run_events` and `run_usage` grow fast                        |
| `log_min_duration_statement` / `log_lock_waits` / `track_io_timing`                 | 1000 / on / on                                | evidence for the next tuning round                                                                       |
| Pod (`postgres.cnpg.resources`)                                                     | 1-2 CPU, 2 GiB (requests = limits for memory) | shared_buffers lives inside the memory limit                                                             |
| Volume (`postgres.cnpg.storage.size`)                                               | 20 GiB recommended (default 10 GiB)           | room for WAL (up to `max_wal_size`), vacuum and a year of conversations; expandable                      |

**Memory arithmetic for the 2 GiB pod.** shared_buffers 512 MB + autovacuum 3 x 64 MB
(192 MB) + one manual maintenance task 128 MB + about 3 MB per open connection (90 at full pools:
about 270 MB) + `work_mem` for the queries running at once (about 10 under this load, a sort or
hash or two each: up to about 160 MB) comes to about 1.25 GB, leaving about 0.75 GB (over a third
of the limit) for the rest and the page cache. At a full rollout's 160 connections it is about
1.45 GB, still about 0.55 GB under the limit. The chart refuses a `shared_buffers` above 40 % of
the pod's memory limit (or request), so a larger value cannot OOM-loop the instance; raise
`postgres.cnpg.resources` with it.

Your keys in `postgres.cnpg.parameters` and `postgres.cnpg.resources` are merged over the
defaults; set a key to `null` to drop it (Postgres' own default applies). For more members, raise
the pod's memory with `shared_buffers` (a quarter of it) and `effective_cache_size` (three
quarters), and `max_connections` with the replicas (see the table above).

**Tiers (KOBE-1004).** The next limit after commit latency is the primary's CPU: on the small tier
KOBE-979 measured 30 sessions with the primary at 1.12 of its 2 cores (CPU-throttled in 3-4 % of
scheduling periods; send p95 169 ms) and 60 sessions at 1.35 cores, throttled in about 30 % of
periods, with send p95 1.7 s and thread reads near 0.9 s (no errors, no lock waits, 59
connections). Pick the tier by the chat sessions that run at once at your busiest:

| Tier                | Concurrent sessions   | Values                                               | Pod (CPU request / limit, memory) | `max_connections` | `shared_buffers` / `effective_cache_size` | `work_mem` / `maintenance_work_mem` / `autovacuum_work_mem` |
| ------------------- | --------------------- | ---------------------------------------------------- | --------------------------------- | ----------------- | ----------------------------------------- | ----------------------------------------------------------- |
| small (the default) | up to about 30        | none                                                 | 1 / 2 CPU, 2 GiB                  | 200               | 512MB / 1536MB                            | 8MB / 128MB / 64MB                                          |
| large               | about 30 to 60 and up | `-f charts/kaiju/examples/postgres-large.yaml`       | 2 / 4 CPU, 4 GiB                  | 300               | 1GB / 3GB                                 | 16MB / 256MB / 128MB                                        |
| beyond              | well over 60          | the large tier, then measure with `e2e/load-chat.sh` | raise CPU first, then memory      | with replicas     | a quarter / three quarters of memory      | as large                                                    |

```bash
helm upgrade <release> charts/kaiju -n <namespace> -f <your values> -f charts/kaiju/examples/postgres-large.yaml --reset-values
```

The large tier only sets `postgres.cnpg.resources` and `postgres.cnpg.parameters` (merged over
the defaults, so the WAL, autovacuum and logging settings stay); put your own overrides in a
values file after it. CloudNativePG restarts the instances for the new `shared_buffers` and
`max_connections` (a switchover first when `instances` is above 1). Every instance gets the same
pod, so the nodes need 2 CPU and 4 GiB free per instance. For an external Postgres apply the same
settings on its server. `max_connections` 300 leaves room for a third and fourth server pod and a
third model gateway pod (about 150 connections at full pools, about 230 during a full rollout).
Memory arithmetic for 4 GiB: shared_buffers 1 GB + autovacuum 3 x 128 MB + one maintenance task
256 MB + about 3 MB per connection (150 at full pools: 450 MB) + `work_mem` for about 20 queries
running at once (a sort or hash or two each: up to about 640 MB) comes to about 2.7 GB, leaving
over 1 GB for the rest and the page cache (about 3 GB at a full rollout's 230 connections).

When to move up: watch the primary's CPU throttling. With the Prometheus Operator, set
`metrics.prometheusRule.enabled` ([docs/metrics.md](metrics.md#alerts)): it warns at 10 % of
periods throttled over 15 minutes (about three times the 30-session level, before members notice)
and is critical at 25 % (just under the 60-session level where sends took ten times longer).
Without it, query the kubelet's `container_cpu_cfs_throttled_periods_total` for the instance pods'
`postgres` container yourself.

**Which statements cost the most.** `postgres.cnpg.pgStatStatements.enabled: true` loads
`pg_stat_statements` on the bundled cluster (KOBE-1083). It is off by default because **switching it
on or off is a rolling restart of Postgres** (a switchover first when `instances` is above 1; an
outage of the restart's length with one instance). What it sets, who can read it and the queries to
run: [perf/pg-stat-statements.md](perf/pg-stat-statements.md).

**Storage.** Postgres holds conversations, run events (compacted after their retention period),
memory, usage and the audit log; file contents are in S3. A busy test install grew about 80 KB per
run; 10 members at 30 runs a day each come to roughly 0.5-1 GB a month. Size the volume with
headroom, use an expandable StorageClass, and watch the **Database disk** row of System health
(warning at 75 %, problem at 85 %; [System health](#system-health)). The **Database connections**
row warns at 75 % of `max_connections` and is a problem at 90 %: at the defaults that is 150 and
180, above the 90 the full pools take and close to a full rollout's peak.

### Sandbox tool executor

By default Pi's built-in tools (`bash`, `read`, `write`, `edit`, `ls`, `grep`, `find`) run inside
Pi's own process tree and uid. With `--set sandbox.toolExecutor.enabled=true` each thread's tools
run in an executor process under a second uid, the partner of the thread's Pi uid (KOBE-167;
design in `docs/design/paired-tool-uid.md`), so a prompt-injected tool cannot read Pi's memory, the
model-gateway tokens or write Pi's config directory. The executor needs the partner groups the
chart already gives the sandbox agent; an agent that is asked for it without them refuses to
start. It applies to sandboxes started after the change (running ones keep the old setting until
they restart). One extra Node process runs per thread that uses a tool.

The k3d e2e (`executor` shard, KOBE-168) runs the whole suite with the flag on under gVisor and
proves that a tool cannot signal or ptrace Pi, read `model.json` or the agent's tokens, write Pi's
`agent/` directory or private HOME/TMPDIR, or plant code a Pi loads; that a thread's tool cannot
reach another thread's Pi (which also closes KOBE-228: with the flag on a Pi's HOME is private);
and that the workspace and KOBE-27 sync still work for both uids. To turn it on:

```bash
helm upgrade <release> charts/kaiju -n <namespace> -f <your values> --reset-values --set sandbox.toolExecutor.enabled=true
```

Running sandboxes keep the old setting until they restart (hibernate and wake them, or wait for
idle hibernation). To turn it off set it back to `false`; the same applies. What it costs: one Node
process per thread that runs a tool, started on that thread's first tool call (resident memory
and the cold-start effect are measured in `docs/ledger/KOBE-168.md`); no extra pod, no
extra network hop. With the flag off, threads in one sandbox share Pi's HOME (KOBE-228).

### Email (SMTP)

SMTP is required: Kaiju is invite-only and sends invitations and password-reset links by email.
`smtp.security` is `starttls` (default, port 587, the upgrade is required), `tls` (implicit TLS,
port 465) or `none` (unencrypted; only for an in-cluster relay, and refused together with
credentials). Certificates are always verified. Credentials come only from `smtp.existingSecret`
(keys `username`, `password`), never from values. The server sends mail lazily, so a wrong SMTP
setting shows up as `"emailSent": false` on new invitations and as errors in the server log, not
as a failed start.

### Bundled Postgres (CloudNativePG)

With bundled Postgres instead, install the [CloudNativePG operator](https://cloudnative-pg.io)
first (minimum version 1.31.0, the one the test install runs; older operators are untested) and set `postgres.mode=cnpg`; the chart creates the Cluster, the `kobe_owner` database owner
and a separate `kobe_app` login role. The chart generates and keeps the `kobe_app` password; with
GitOps tools that render offline (Argo CD, `helm template`), pre-create a `kubernetes.io/basic-auth`
Secret (`username: kobe_app`) and set `postgres.cnpg.existingAppSecret`, or every render would
rotate it. The generated Secret is kept on `helm uninstall`; delete it when reinstalling from
scratch. The Cluster's NetworkPolicy admits only the pods that use the database (server,
scheduler, egress proxy, model gateway and the migrate Job), the Postgres instances themselves and
the operator's namespace; reach it from outside with `kubectl port-forward` (as in
[backup and restore](backup-restore.md)), which NetworkPolicy does not filter.

**pgvector.** The default image (`postgres.cnpg.imageName`, `ghcr.io/cloudnative-pg/postgresql:17`)
ships pgvector (0.8.6 in the image checked on 2026-11-21). A new Cluster creates the extension
when it is bootstrapped (`bootstrap.initdb.postInitApplicationSQL`, as the superuser, only when the
image has it), so memory search by meaning works without a manual step (see
[Vector search for memory](#vector-search-for-memory-pgvector)). A Cluster created by an older
chart did not; CloudNativePG runs bootstrap SQL only once, so create it by hand, then run the
migrations again (`helm upgrade` with the same values), which adds the vector columns:

```bash
PRIMARY=$(kubectl -n kaiju get cluster kaiju-pg -o jsonpath='{.status.currentPrimary}')
kubectl -n kaiju exec "$PRIMARY" -c postgres -- \
  psql -d kobe -c 'CREATE EXTENSION IF NOT EXISTS vector SCHEMA public'
```

(`kaiju-pg` is `<release fullname>-pg`; `kubectl cnpg psql kaiju-pg -- -d kobe` works too with the
CloudNativePG kubectl plugin.)

**Production.** Bundled CloudNativePG is a supported production option, but the chart's defaults
are for evaluation: one instance, a 10 GiB volume, no backups (the settings and the pod are sized
for 10 members and 30 concurrent sessions). For production configure:

- **Backups.** `postgres.cnpg.backup` is passed verbatim to the Cluster's `spec.backup` (and
  `postgres.cnpg.plugins` to `spec.plugins`, for the Barman Cloud plugin that CloudNativePG 1.26
  and later recommend instead of `barmanObjectStore`). Point it at a bucket other than Kaiju's, add
  a `ScheduledBackup` resource for base backups, and test a restore. Kaiju's own `kaiju backup`
  ([backup-restore.md](backup-restore.md)) remains the portable logical backup; CloudNativePG's
  WAL archive adds point-in-time recovery. The instances' egress is not restricted by the chart.

  ```yaml
  postgres:
    cnpg:
      backup:
        retentionPolicy: 30d
        barmanObjectStore:
          destinationPath: s3://kaiju-pg-backups/
          endpointURL: https://s3.example.com
          s3Credentials:
            accessKeyId: { name: pg-backup-s3, key: access-key-id }
            secretAccessKey: { name: pg-backup-s3, key: secret-access-key }
  ```

- **Instances.** `postgres.cnpg.instances: 3` (or at least 2) for a standby that CloudNativePG
  promotes when the primary's node fails; with 1, a lost node stops Kaiju until the volume is back.
  See [High availability](#high-availability-cloudnativepg).
- **Storage.** `postgres.cnpg.storage.size` (default `10Gi`) and a StorageClass that can expand
  (`postgres.cnpg.storage.storageClass`). Postgres holds conversations, run events, memory and
  audit, not file contents (those are in S3); size for growth and watch usage. CloudNativePG grows
  a volume when you raise the size, if the StorageClass allows expansion.
- **Settings.** `postgres.cnpg.parameters` and `postgres.cnpg.resources`, sized for 10 members
  and 30 concurrent sessions by default (see [Postgres sizing](#postgres-sizing) and
  [Postgres connections](#postgres-connections)).

### High availability (CloudNativePG)

With `postgres.cnpg.instances` above 1, CloudNativePG runs one primary and streaming standbys
(KOBE-967). Kaiju always writes through the `-rw` Service, which follows the primary; when the
primary's pod or node fails, CloudNativePG promotes a standby, and for an update of the primary
(a new image, a setting that needs a restart) it switches over to an updated standby first
(`postgres.cnpg.primaryUpdateMethod: switchover`, the default). The chart's default stays at one
instance, for evaluation and single-node clusters; **production sites set 3**:

```yaml
postgres:
  cnpg:
    instances: 3
    affinity:
      # Never two instances on one node (needs at least 3 schedulable nodes).
      podAntiAffinityType: required
    storage:
      size: 20Gi
      # CloudNativePG replicates by itself: a single-replica, node-local StorageClass is enough
      # (and faster to commit to) than a volume that the storage layer replicates again.
      storageClass: longhorn-pg
```

What the chart sets for HA, and what you can change:

| Value                                   | Default                                    | What it does                                                                                                                                                                |
| --------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres.cnpg.instances`               | `1`                                        | 1 is for evaluation; 3 for HA (2 survives one failure but leaves no standby while the lost one is rebuilt)                                                                  |
| `postgres.cnpg.affinity`                | anti-affinity `preferred` on the node name | passed to the Cluster's `spec.affinity` (merged); `required` keeps the instances on different nodes; add `nodeSelector` or `tolerations` here                               |
| `postgres.cnpg.enablePDB`               | `true`                                     | CloudNativePG's PodDisruptionBudgets: a node drain moves the primary by switchover instead of stopping it. With one instance they block the drain until you move it by hand |
| `postgres.cnpg.primaryUpdateMethod`     | `switchover`                               | or `restart` (the primary restarts in place: longer outage)                                                                                                                 |
| `postgres.cnpg.replication.synchronous` | off (asynchronous)                         | `enabled`, `method` (`any`), `number` (standbys each commit waits for, below `instances`), `dataDurability` (`required` or `preferred`, CloudNativePG 1.25+); see below     |
| `postgres.cnpg.readServices`            | `true`                                     | `false` removes the `-ro` and `-r` Services (CloudNativePG 1.24+); Kaiju never reads from standbys                                                                          |

**Replication mode.** Kaiju recommends asynchronous replication, the default (KOBE-967). It
acknowledges a commit once the
primary has it on disk; a failover can lose the last moments of commits that had not reached a
standby yet (usually well under a second of writes). Synchronous replication waits for `number`
standbys on every commit, so a failover loses nothing, at the price of a network round trip on
every commit. Kaiju commits once per streamed event batch, so that round trip lands on every
streaming answer (and on the hint transactions, inside the window in which Postgres serialises
every commit that sends a `NOTIFY`), so it lowers the number of concurrent sessions an install
carries. With
`dataDurability: required` writes stop while too few standbys answer; `preferred` goes on without
them.

**Connections.** Standbys run the same `max_connections` as the primary (CloudNativePG applies the
same parameters to every instance); replication uses WAL sender slots, not client connections, so
the [connection budget](#postgres-connections) is the same as for one instance: size for the
pools plus a rollout. After a switchover every pool reconnects on its next use.

**No connection pooler.** The services connect straight to the `-rw` Service; the chart has no
pooler option. Kaiju's LISTEN connections and session advisory locks would need a session-mode
PgBouncer, which holds a server connection for every client connection and so saves nothing.

A transaction-mode pooler was evaluated (KOBE-981) and is not supported: do not put one in front
of Kaiju. Kaiju would break behind it, not just run slower:

- the session timeouts above are sent with `SET` once per connection, so behind a transaction
  pooler they land on whichever server connection ran them;
- the background jobs (retention, sandbox reconcile, skill and connector syncs, usage snapshots),
  first-run setup and the model gateway sync's leader lock take session advisory locks: behind a
  transaction pooler the lock and its unlock can reach different server connections, so two
  replicas could run the same job at once;
- the LISTEN connections hear nothing (the server logs that `KAIJU_DATABASE_URL` must reach
  Postgres directly).

It would not help today either. Connections are not what limits Kaiju: 60 concurrent sessions
used about 60 connections (KOBE-979), and the next limit there is the primary's CPU ([Postgres
sizing](#postgres-sizing)). A pooler adds a network hop to every statement (about 0.05 ms on one
host, plus a pod-to-pod hop in a cluster) and a component that must itself be highly available.
Raise `max_connections` instead (the large tier allows 300). A transaction-mode pooler becomes
worth building only when the [connection budget](#postgres-connections) of the replicas you need
passes about 250 steady (for example 8 server, 4 model gateway and 2 scheduler pods) and
`max_connections` cannot be raised further, or when a managed Postgres caps connections below the
budget.

**What happens to Kaiju during a switchover or failover.** The old primary ends every session; each
service drops those connections and opens new ones to the new primary on next use (no restart).
A connection that lands on an instance still or already in recovery is closed before use (each new
connection checks `pg_is_in_recovery()`). A request caught in the cut gets `503` with
`Retry-After: 2` (`database_unavailable`) only when nothing it did can have committed; once a
write may have been saved it gets `500` (`database_outcome_unknown`), which clients do not retry
on their own, so nothing is written twice. The event
streams retry their reads for a few seconds and carry on; the LISTEN connections reconnect and
catch up from the tables. A streaming answer's frames are re-sent by the sandbox and written once
(the run's cursor is advanced by compare-and-set). A transaction whose COMMIT was cut is never
retried automatically, and neither is an autocommit write cut mid-statement: its outcome is
unknown (`CommitOutcomeUnknownError` in the log). The model gateway refuses a model call whose
budget reservation was cut that way with `500` (`budget_outcome_unknown`); a reservation that did
land expires by itself. When a node
is lost outright (no FIN or RST), TCP keepalives find the dead connections in about 20 s. A
switchover typically interrupts writes for a few seconds; a failover after a lost node takes as
long as CloudNativePG needs to notice it (tens of seconds).

**Storage.** Size the volume right when the Cluster is created (`storage.size`): growing a
volume later relies on online expansion of the StorageClass, which needs a healthy storage layer
on every node. Each instance has its own volume, so plan `instances` x `size` of disk.

#### Moving to bundled Postgres

An install on an external Postgres moves to a bundled Cluster with a one-time import
(`postgres.cnpg.import`, read only when the Cluster is created; CloudNativePG's "microservice"
import: `pg_dump` from the old server, restore owned by `kobe_owner`; the migration Job then
resets `kobe_app`'s grants). Writes made to the old server after the import are not copied, so
stop Kaiju first:

1. Back up the old database (`kaiju backup`, or `pg_dump -Fc`), and keep it.
2. Scale the server, scheduler, model gateway and egress proxy to 0.
3. Create a Secret in the release namespace with the old server's user password (key
   `password`); the user must read every table (the superuser or the database owner).
4. `helm upgrade` with `postgres.mode: cnpg`, the HA values above and:

   ```yaml
   postgres:
     cnpg:
       import:
         enabled: true
         host: pg.kaiju-deps.svc # the old server, reachable from the new instances
         database: kobe
         user: postgres
         passwordSecret: { name: old-pg-password, key: password }
   ```

   The Cluster imports, then the migration Job runs and the services start on the new database.

   Also set, as found when gate1 moved (KOBE-967):
   - `postgres.cnpg.imageName` to an image of at least the old server's minor version, pinned
     (e.g. `ghcr.io/cloudnative-pg/postgresql:17.12-<build>-standard-bookworm`): a dump of 17.12
     does not restore into 17.11 (`unrecognized parameter "pg_attver"`), and the floating `17`
     tag may be an older image already on the node.
   - `postgres.cnpg.locale` to the old database's collation and ctype, both or neither
     (`SELECT datcollate, datctype FROM pg_database WHERE datname = '<import.database>'`), e.g.
     `{collate: en_US.utf8, ctype: en_US.utf8}`; CloudNativePG creates the database with `C`
     otherwise, which changes how text sorts and how `lower()`
     treats non-ASCII letters.
   - Remove any role membership of the old app role first (`\du` in `psql`): the migration Job
     refuses an app role that is a member of any role.

5. After checking the install, set `import.enabled: false` (it is ignored once the Cluster
   exists) and keep the old server stopped, not deleted, until you no longer need the way back.

To go back, `helm upgrade` with the previous values (`postgres.mode: external`), which points the
services at the old server again. Helm then deletes the Cluster and, with it, its volumes: writes
made on the Cluster in between are lost unless you back them up first (`kaiju backup`).

ClamAV (`clamav.enabled`) gets an egress NetworkPolicy too: DNS and public addresses on 443 and 80,
for its signature downloads from `database.clamav.net`. A private signature mirror needs a rule in
`clamav.networkPolicy.extraEgress`. The image is pinned by tag and digest (`clamav.image.digest`);
set the digest to `""` only for a mirror that re-tags it.

Every value is validated by `charts/kaiju/values.schema.json`; unknown keys are rejected.

### Branding and theming

Owners and Admins set the site's name, logo (and an optional dark logo), favicon and style on
_Site console → System → Appearance_ (permission `site.settings.manage`); the catalogue of what a
style changes, the presets and the upload rules are in [theming.md](theming.md). Logos and favicons
live in Postgres (`site_branding_assets`), so they need no S3 and are in every backup.

**Server URL for the web.** The web reads the branding from the server on every server render, so
even the first paint and the sign-in page are branded. `web.serverUrl` (env `KAIJU_SERVER_URL` on
the web pod) defaults to this release's server Service, `http://<fullname>-server` (port 80, which
the existing NetworkPolicies already admit); leave it empty for a normal install. Set it only for a
split install where web and server are not one release, to the server's in-cluster origin
(`http(s)://host[:port]`, no path). An invalid value fails the web's start; an unreachable server
is not fatal: the web serves Kaiju's default name and look and logs it at most once a minute. Each
web replica caches the branding for 30 s.

**Defaults from the values (optional, for GitOps).** `branding.appName` (1-40 characters, plain
text), `branding.preset` (`default`, `slate`, `forest`, `plum`, `ember`, `tokyo-nights` or
`catalyst`) and
`branding.showName` (only `false` is passed on; `true` is the default) give a new site its name and
look. The API server writes each set value into the site settings at start **only while that
setting is unset**, and records it in the site audit log as the system (`site.branding.updated`).
An admin's change on the Appearance page always wins: it is never overwritten on a restart or
upgrade, and changing a value here later does not change a site that already has the setting.
"Reset to defaults" on the Appearance page returns to the chart's values at once (keys without
a chart value go back to Kaiju's built-in defaults); clear a value here to make Kaiju's default the
reset target. The audit log then shows the reset's event and the system's seed event for each such
key, even when its value ends up unchanged. An invalid value stops the server at start with the key
named. `kaiju restore` accepts a fresh target seeded this way and replaces those rows with the
backup's.

**SVG logos** are refused, with the reason, when they carry scripts, event handlers, external
links or namespaces other than SVG and xlink ([theming.md](theming.md#21-svg-rules)). From Inkscape,
save as **Plain SVG**; from other editors, export a plain SVG without editor metadata.

### Replicas, disruption budgets and spread

The server and the model gateway run two replicas by default; `web`, `scheduler`, `mcpProxy` and
`egressProxy` can be scaled with their `replicas` value (Bifrost stays at one). Every Kaiju workload
with more than one replica gets a PodDisruptionBudget (`minAvailable: 1`, so a node drain keeps one
replica serving) and a soft `topologySpreadConstraints` on `kubernetes.io/hostname` (`maxSkew: 1`,
`ScheduleAnyway`: replicas go to different nodes when they can, and single-node clusters still
schedule). At one replica neither is rendered, since such a budget would block drains. Turn either
off per workload with `<component>.podDisruptionBudget.enabled` or
`<component>.topologySpread.enabled`, or spread over zones with
`<component>.topologySpread.topologyKey: topology.kubernetes.io/zone`.

### Rolling updates, shutdown and keep-alive

Members should never see "Kaiju is unreachable" because a pod was replaced (KOBE-1155). Every
Kaiju Node service (`web`, `server`, `scheduler`, `mcpProxy`, `egressProxy`, `modelGateway`) rolls
with `maxUnavailable: 0` and `maxSurge: 1`: the new pod is ready before an old one goes. The old
pod first sleeps `serving.preStopSeconds` (default 5) in a `preStop` hook while still serving, so
the ingress and the Service stop sending it requests; then it gets SIGTERM. The server answers
`/readyz` with 503 from that moment, ends its event streams (browsers resume them on the other
replica with `Last-Event-ID`) and drains open requests for up to 10 s.
`serving.terminationGracePeriodSeconds` (default 45) must cover both: the chart refuses a value
below `preStopSeconds + 20`. The hook uses the `sleep` action (Kubernetes 1.30 or later);
`preStopSeconds: 0` leaves it out.

`serving.keepAliveTimeoutSeconds` (default 95) is how long the server and the web keep an idle
connection open. It must be longer than the ingress proxy keeps its pooled connections to the pods
idle (Traefik: `serversTransport` `idleConnTimeout`, 90 s by default; ingress-nginx:
`upstream-keepalive-timeout`, 60 s), so the proxy, not the pod, closes an idle connection and never
writes a request onto one the pod is closing (a 502 for a request it cannot repeat). Raise it if
your proxy keeps connections longer.

The web retries a read (and a send carrying an Idempotency-Key) once when it gets no answer, and
reports every request that got none to the server: `kaiju_web_request_failures_total{kind}`
(`network` when the member saw "Kaiju is unreachable", `recovered` when the retry answered; see
[metrics](metrics.md)) and a server log line (`source: web-request-failures`) with the API route,
the page, whether the browser was online and the tab visible. Many `network` reports with
`online: false` or from one member point at the member's network; reports from everyone at once
point at the ingress or the pods.

### Rate limit at the ingress (optional)

Kaiju's server limits sign-in, uploads and other costly routes itself. To also cap how many
requests one client address may send through the ingress, turn on the Traefik rate limit (off by
default, so upgrades change nothing). Two things must be true first:

1. **Traefik v3 (k3s 1.32 or later).** Event streams get their own Ingress with Traefik's
   `PathRegexp` path matcher, which Traefik v2 (k3s 1.30 and 1.31) lacks: there the stream route
   would be ignored with only an error in Traefik's log. The chart refuses to render the limit on
   Kubernetes below 1.32; if you run Traefik v3 yourself on an older cluster, set
   `ingress.rateLimit.assumeTraefikV3: true`.
2. **Traefik sees real client addresses.** On stock k3s, ServiceLB fronts Traefik and the Traefik
   Service defaults to `externalTrafficPolicy: Cluster`, which hides client addresses: Traefik
   sees a node or pod address, and **every user would share one budget per node** (a busy Site
   then gets 429s on page loads and chat streams). Set the Traefik Service to
   `externalTrafficPolicy: Local` before enabling the limit, with this k3s `HelmChartConfig`
   (on the server node, e.g. `/var/lib/rancher/k3s/server/manifests/traefik-config.yaml`, or
   `kubectl apply`):

   ```yaml
   apiVersion: helm.cattle.io/v1
   kind: HelmChartConfig
   metadata:
     name: traefik
     namespace: kube-system
   spec:
     valuesContent: |-
       service:
         spec:
           externalTrafficPolicy: Local
   ```

   With `Local`, a node does not forward Traefik traffic to another node, so the nodes clients
   reach must run a Traefik pod. Then check the address Traefik sees, for
   example in Traefik's access log or with a `whoami` test service: it must be the client's, not
   a `10.42.x.x` or node address. With another load balancer, use one that preserves the client
   address (`Local` policy or the PROXY protocol, which Traefik's entry point must then accept).

Then enable it:

```yaml
ingress:
  rateLimit:
    enabled: true
    average: 100 # requests per period, per client address
    burst: 300 # short bursts above the average
    period: 1s
    streams: # event streams (SSE): a separate budget
      enabled: true
      average: 60
      burst: 120
      period: 1m
```

The chart adds a `traefik.io/v1alpha1` `Middleware` (Traefik's Kubernetes CRD provider, on by
default in k3s) and attaches it to the Ingress with `router.middlewares`; middlewares you already
list in `ingress.annotations` under that key keep working after it. A client over the limit gets
`429 Too Many Requests`. A page load fetches many assets, so keep the main limit generous.

- **Event streams.** Run events, Workspace file events and changes, and skill-eval events
  (`/v1/runs/<id>/events`, `/v1/workspace/events`, `/v1/workspace/changes`,
  `/v1/skill-evals/<id>/events`) are served by a second Ingress, `<release>-streams`, with the
  separate `streams` budget (by default one stream request per second on average, burst 120);
  `streams.enabled: false` leaves them unlimited at the ingress. A limit only applies when a
  request starts, so an open stream is never cut, and the separate budget keeps stream reconnects
  from using up the page budget. The web app reopens a refused stream with backoff.
- **Sandboxes and MCP.** The sandbox agents' WebSocket (port 8081) and the MCP proxy's internal
  routes are reached inside the cluster, not through the ingress, so the limit never applies to
  them.
- **Which address counts.** By default, the address the connection comes from (the client's, once
  the Traefik Service uses `externalTrafficPolicy: Local`). Leave `ingress.rateLimit.ipStrategy`
  empty on k3s: ServiceLB works at layer 4 and cannot add `X-Forwarded-For`. Set it only when an
  L7 proxy or load balancer in front of Traefik always adds that header and Traefik's entry point
  trusts it (`forwardedHeaders.trustedIPs`): `depth` (the Nth address from the right) or
  `excludedIPs` (the rightmost address outside these addresses or CIDRs; a malformed entry fails
  the install). `excludeTrustedProxies: true` adds `auth.trustedProxies`, so Traefik skips the same
  proxies the server trusts for its own limits. **Warning:** with an ipStrategy set and no usable
  address (header missing or not trusted, or every address excluded), Traefik counts the request
  against one empty source, so **the whole Site shares one budget**.

**Site console notice.** While no limit is configured, the Site console's overview shows Site
admins an information notice ("No rate limit at the ingress"; "Ingress rate limit unknown" when
`ingress.enabled` is false and the chart cannot tell). The chart passes the state to the server as
`KAIJU_INGRESS_RATE_LIMIT` (`chart`, `external`, `none` or `unknown`). If your own edge (load
balancer, WAF, CDN, or your own ingress) already limits requests per client, declare it so the
notice goes away:

```yaml
ingress:
  rateLimit:
    external: true # an edge limit you run yourself; the chart adds no middleware
```

### Audit forwarding (SIEM)

`auditForwarding.syslog` and `auditForwarding.otlp` send every audit event to your SIEM (off by
default). Site events go as recorded; Workspace events go with the same Site-safe details as the
Site console's Audit log (no thread, run, pass, candidate, tool-call or approval ids and no "via
agent" record), and the full record stays in each Workspace's own audit log. Forwarded events carry
the stored row's `hash` and `prev_hash`: the links between events check in the SIEM, and the chain
itself is recomputed with `GET /v1/site/audit/integrity`. Details:
[Export and forwarding](audit-log.md#export-and-forwarding).

### Metrics (Prometheus)

Every Kaiju service serves Prometheus metrics at `/metrics` on its own port (`metrics.port`, 9464),
which the ingress never routes. A NetworkPolicy admits that port only from the Prometheus you
select, and never from a team namespace; until you select one, nobody can scrape:

```yaml
metrics:
  scraper:
    namespaceSelector: { kubernetes.io/metadata.name: monitoring }
    podSelector: { app.kubernetes.io/name: prometheus }
  serviceMonitor: { enabled: true } # Prometheus Operator; or podAnnotations: true
  bearerTokenSecret: "" # optional Secret (key `token`) a scrape must present
  grafanaDashboard: { enabled: false } # the starter dashboard for Grafana's sidecar
```

The metric reference, scrape setups with and without the Operator, Bifrost's own endpoint, the
starter Grafana dashboard and the cardinality rules are in [metrics.md](metrics.md). Check a scrape
without a Prometheus: `kubectl -n <ns> port-forward deploy/<release>-server 9464` and
`curl -s localhost:9464/metrics | grep kaiju_build_info` (port-forward bypasses NetworkPolicy).

### System health

The Site console's **System health** page (Owner and Admins; guide: `docs/guide/admin/system-health.md`)
checks the install every minute. It needs nothing to start; these values add to it:

```yaml
systemHealth:
  thresholds: {} # e.g. { postgres: { slowMs: 500 }, node_disk: { usedShareRed: 0.85 } }
  prometheus:
    url: "" # e.g. http://prometheus.monitoring.svc:9090: node disk, volumes, clocks, scrapes
    bearerTokenSecret: "" # optional Secret (key `token`)
    namespaceSelector: {} # with server.networkPolicy.restrictEgress: where Prometheus runs
    podSelector: {}
    port: 9090
  rbac: { releasePods: true, teamReads: true }
  longhorn: { enabled: false, namespace: longhorn-system }
  cnpg: { enabled: true }
  postgresVolume: { namespace: "", claim: "" } # external Postgres in this cluster (below)
  testOverrides: { enabled: false } # test installs only (below)
```

- **Thresholds** are changed here only (each check's keys are in
  `services/server/src/system-health/thresholds.ts`); an unknown check or key, or a warning limit
  past its problem limit, fails the server's start. The page shows the thresholds in force.
- **Prometheus** is optional. Without it the node disk, workspace volume, clock and scrape rows
  say **Not configured** (node disk still turns Problem on the DiskPressure condition). Kaiju
  sends only fixed queries.
- **RBAC** the checks add, all read-only: `pods` list in the release namespace
  (`rbac.releasePods`); `sandboxwarmpools` get/list and `persistentvolumeclaims` list in each team
  namespace (`rbac.teamReads`); Longhorn `volumes` list in its namespace (`longhorn.enabled`);
  the CNPG `clusters` get and `backups` list (`cnpg.enabled`, with `postgres.mode=cnpg`). Never a
  cluster-wide pod list, `nodes/proxy`, Secrets or any write. Turn a grant off and its rows say
  Unknown.
- **Database disk** reads the database volume's fill from Prometheus (kubelet volume stats):
  the bundled CloudNativePG cluster's volumes on their own; for an external Postgres that runs in
  this cluster, name its PersistentVolumeClaim in `postgresVolume` (`namespace` and `claim`, both
  or neither). Without Prometheus, or for a Postgres outside the cluster, the row says **Not
  configured**; watch that disk where the database runs.
- **Long transactions** would need the app role in `pg_read_all_stats`, but the migration Job
  refuses an app role with any role membership (KOBE-967), so the app role has none, on the
  bundled CloudNativePG cluster too, and this row shows Unknown.
- **`testOverrides.enabled`** is for test installs only: it lets a Site admin set a threshold
  override through the API (`PUT /v1/site/system-health/test-override` with
  `{"thresholds": {"<check>": {"<key>": <n>}}, "minutes": 1-15}`, `DELETE` to clear). It must name
  at least one threshold and may only tighten them (move each toward Problem; a looser value is
  refused with 400). It expires on its own after at most 15 minutes: within about 30 seconds the
  runner removes it and re-runs the checks it named. Setting, clearing and expiry are audited
  (`site.system_health.test_override`, check ids and minutes only). The
  browser spec `e2e/browser/tests/system-health.spec.ts` uses it to force a row to Problem. Leave it
  off elsewhere: then the routes answer 404 and the thresholds come from the values only.

The checks' metrics for Prometheus are separate: see [Metrics (Prometheus)](#metrics-prometheus).

### Private certificate authorities

When a service the server calls over TLS (a syslog or OTLP collector for audit forwarding, an OIDC
issuer, S3) has a certificate from your own CA, give the server that CA: `server.extraCaBundle`
names one Secret (`secretName`) or one ConfigMap (`configMapName`) and the `key` holding PEM
certificates (default `ca.crt`). The chart mounts it read-only and sets `NODE_EXTRA_CA_CERTS`, so
the CA is trusted in addition to the public ones; certificates are still verified. Restart the
server after rotating the bundle (Node reads it at start). See
[audit forwarding](audit-log.md#export-and-forwarding).

### Server and web egress (optional)

The server is the most privileged pod (it holds the envelope key, the approval key and the session
signing keys, and manages team namespaces), and by default its egress is not restricted. Turn on
`server.networkPolicy.restrictEgress: true` to give it an egress NetworkPolicy that allows only:

- DNS (kube-dns);
- Postgres: the bundled CloudNativePG instances, or with external Postgres the peers in
  `server.networkPolicy.databasePeers` on `databasePort` (required with external Postgres);
- Kaiju's own services in the release (Bifrost, model gateway, MCP proxy, egress proxy, ClamAV,
  embeddings);
- the Kubernetes API on `server.networkPolicy.kubernetesApi.ports` (`[443, 6443]`), at the peers in
  `kubernetesApi.peers` (required). NetworkPolicy sees the API server's own address after the
  `kubernetes` Service's translation: `kubectl get endpoints kubernetes` shows it;
- public addresses on `server.networkPolicy.allowedPorts` (`[443]`): S3, the identity provider,
  OAuth token endpoints of MCP connectors;
- the SMTP relay on `smtp.port`, on a public address.

The chart refuses to render with `restrictEgress` on while `kubernetesApi.peers` (or, with
external Postgres, `databasePeers`) is empty: "any address on 443/6443/5432" would let the server
reach every LAN and cluster host on those ports, which the policy exists to prevent.

Anything on your LAN or in the cluster needs a rule in `server.networkPolicy.extraEgress` (raw
NetworkPolicy egress rules): an S3 endpoint such as MinIO on a private address, an internal SMTP
relay, an on-premises identity provider, the OTLP endpoint (`telemetry.endpoint`) and the syslog or
OTLP collectors of [audit forwarding](audit-log.md#export-and-forwarding). Collectors listed in
`telemetry.allowedEgress` get their rules automatically ([Tracing](tracing.md#site-console)). For example:

```yaml
server:
  networkPolicy:
    restrictEgress: true
    kubernetesApi:
      peers: [{ ipBlock: { cidr: 10.0.0.1/32 } }] # kubectl get endpoints kubernetes
    databasePeers: [{ ipBlock: { cidr: 10.20.30.50/32 } }] # external Postgres
    extraEgress:
      - to: [{ ipBlock: { cidr: 10.20.30.40/32 } }] # LAN S3
        ports: [{ protocol: TCP, port: 9000 }]
      - to: [{ namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: mail } } }]
        ports: [{ protocol: TCP, port: 25 }] # in-cluster relay
```

`web.networkPolicy.restrictEgress: true` limits the web pods to DNS and the server's pods on 8080
(the default `web.serverUrl`); a `web.serverUrl` outside the release needs a rule in
`web.networkPolicy.extraEgress`. Both flags are off by default, so upgrading changes nothing until
you turn them on. After turning them on, check that sign-in, an upload, an invitation email and a
chat with a model still work; a missing destination shows as a timeout in the server log.

### Other chart values

Settings that most installs leave at their defaults; each has a comment in
`charts/kaiju/values.yaml` and a check in `values.schema.json`. The defaults below are the chart's.

| Values                                                                              | Default                                                        | What it does                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `global.imageTag`, `global.imagePullPolicy`                                         | chart appVersion, `IfNotPresent`                               | Tag and pull policy of every Kaiju image (Bifrost, ClamAV and the embeddings model server have their own `image` values).                                                                                                   |
| `ingress.className`                                                                 | `traefik`                                                      | IngressClass of the Ingress; the TLS Secret is `ingress.tls.secretName`.                                                                                                                                                    |
| `s3.region`, `s3.forcePathStyle`                                                    | `us-east-1`, `true`                                            | Signing region and path-style addressing; set `forcePathStyle: false` for a store that needs virtual-hosted style.                                                                                                          |
| `postgres.external.appUrlKey`, `migrateUrlKey`, `appRole`                           | `app-url`, `migrate-url`, `kobe_app`                           | Keys in `postgres.external.existingSecret` and the app login role the migration runner grants privileges to.                                                                                                                |
| `postgres.cnpg.operatorNamespace`                                                   | `cnpg-system`                                                  | Namespace of the CloudNativePG operator, admitted through the Postgres NetworkPolicy.                                                                                                                                       |
| `postgres.cnpg.appRoleInRoles`                                                      | `[]`                                                           | Must stay empty: the migration Job refuses an app role with any membership but `kobe_quick_setup`.                                                                                                                          |
| `server.teamReconcileSeconds`                                                       | `300`                                                          | Seconds between reconciles of every team namespace (0 = only at start, else 30..86400).                                                                                                                                     |
| `server.connectorRefreshSeconds`                                                    | `3600`                                                         | Seconds between tool-drift probes of pinned MCP connectors (0 = never, else 60..86400).                                                                                                                                     |
| `server.skillRescanIncompleteSuspendHours`                                          | `24`                                                           | Hours a skill rescan may keep timing out before the version is suspended (0 = never).                                                                                                                                       |
| `server.sessionTokenTtlSeconds`                                                     | `900`                                                          | Lifetime of sandbox session tokens (10..900); leave it.                                                                                                                                                                     |
| `server.modelDefaults.maxOutputTokens`, `reasoningMaxOutputTokens`, `contextWindow` | `16384`, `32768`, `128000`                                     | Limits of catalog models that have none of their own; a model's own limits are set on the Models page.                                                                                                                      |
| `server.uploads.*`                                                                  | 100 MiB file, 500 MiB message, 50 GiB team quota, 24 h orphans | Upload limits (`maxFileBytes`, `maxMessageBytes`, `teamStorageQuotaBytes`, `orphanHours`), and `teamMaxObjects` (2,000,000) and `projectHistoryMaxCommits` (1000).                                                          |
| `server.skillMirror.username`, `authorName`, `authorEmail`                          | `x-access-token`, `Kaiju Registry`, `registry@kaiju.invalid`   | Basic-auth user and commit identity of the [catalog's git mirror](#the-catalogs-git-mirror-optional).                                                                                                                       |
| `scheduler.tickSeconds`, `catchUpGraceMinutes`                                      | `15`, `60`                                                     | How often due schedules are scanned, and how late an overdue occurrence may still fire once after downtime.                                                                                                                 |
| `sandbox.hibernation.idleMinutes`, `sweepSeconds`                                   | `15`, `60`                                                     | Idle time before a sandbox hibernates (teams may choose 5-60) and how often each server replica looks for idle sandboxes.                                                                                                   |
| `sandbox.workspaceSync.pushIntervalSeconds`, `maxWorkspaceSize`, `maxFiles`         | `60`, volume size, `100000`                                    | How often sandboxes push changes to S3, and the per-workspace caps (`maxFileSize` is above).                                                                                                                                |
| `sandbox.skillEval.maxConcurrentPerTeam`, `workspaceSize`                           | `4`, `2Gi`                                                     | Skill evaluation sandboxes per team at once, and the size of each one's `/workspace` emptyDir (keep it under `ephemeralStorage.limit`).                                                                                     |
| `sandbox.orbitEval.deadlineSeconds`, `sandbox.skillScan.deadlineSeconds`            | `900`, `300`                                                   | `activeDeadlineSeconds` of the Orbit evaluation and skill scan Jobs. `sandbox.skillScan.enabled` (off) needs the `kaiju-skill-scan` image, which is not published with the others.                                          |
| `modelGateway.requireRunToken`                                                      | `false`                                                        | When `true`, every model call without a run token is refused (401), including Orbit eval sandboxes; keep it off until those are covered.                                                                                    |
| `modelGateway.limits.maxBodyBytes`, `inflightBytes`, `inflightBytesPerSandbox`      | 8 MiB, 128 MiB, 32 MiB                                         | Largest request body and request bytes held in memory per replica and per sandbox (beyond them: 429). Keep the memory limit above `inflightBytes` + 256Mi.                                                                  |
| `mcpProxy.limits.*`                                                                 | see `values.yaml`                                              | Request and response sizes, the 55 s upstream timeout, `callsPerSandbox` and `concurrentCalls` per replica, request rate and burst.                                                                                         |
| `egressProxy.limits.*`                                                              | see `values.yaml`                                              | Tunnels per sandbox and in total, `bandwidthBytesPerSecond` per sandbox (20 MiB/s), idle and maximum tunnel time, unauthenticated sockets.                                                                                  |
| `egressProxy.upgrade.*`                                                             | 100 MiB, 2 GiB, 600 s                                          | Request and response size and time limits of plain-HTTP requests upgraded to HTTPS for header-injected domains.                                                                                                             |
| `egressProxy.git.*`                                                                 | see `values.yaml`                                              | Per-sandbox git limits: `concurrentPerSandbox` (8), `lookupsPerMinute` (30), request rate and burst, `maxFetchRequestBytes` (64 MiB), response size and timeout.                                                            |
| `embeddings.local.contextSize`                                                      | `2048`                                                         | Tokens per input of the in-cluster embedding model.                                                                                                                                                                         |
| `metrics.teamLabel`                                                                 | `false`                                                        | Adds the opaque team id as a label on run and token counters (one series per team).                                                                                                                                         |
| `telemetry.endpoint`, `headersSecret`, `captureContent`                             | empty, empty, `false`                                          | OTLP/HTTP tracing: collector URL, an optional Secret (key `headers`, `name=value,...`), and whether spans also carry prompts, tool input and output and query strings (install-level opt-in); see [tracing.md](tracing.md). |
| `auditForwarding.syslog.enterpriseNumber`, `auditForwarding.otlp.headersSecret`     | `32473`, empty                                                 | The IANA private enterprise number in the RFC 5424 structured-data ID (set your own), and an OTLP headers Secret; see [audit forwarding](audit-log.md#export-and-forwarding).                                               |

### Migrations

Install and upgrade with `--wait`. Schema migrations run as the database owner in a Job — the
only pod that holds owner credentials — before upgrades (`pre-upgrade` hook) and, for external
Postgres, before the first install (`pre-install` hook). With bundled CloudNativePG the first
install migrates in an ordinary Job once the Cluster accepts connections. Server and scheduler
pods wait in a `wait-for-migrations` initContainer (running as the app role) until their build's
migrations are applied, so they never start against an older schema; a failed migration keeps
them from becoming ready and fails `helm install --wait`.

The migration runner refuses a superuser or `BYPASSRLS` owner, and an app role that is
superuser, `BYPASSRLS`, owns tables, or is a member of another role.

Migrations are written expand/contract, except where an upgrade note says otherwise: the
previous release keeps serving while an upgrade's migration runs, and `helm rollback` runs older
code against the newer schema (no down migrations). A migration that waits more than 10 s for a lock fails the Job instead of stalling
live traffic. Each migration commits on its own, with its row in `drizzle.__drizzle_migrations`
(since KOBE-734; before, one upgrade's migrations shared one transaction): an early migration's
locks are released before the next starts, and a failed upgrade leaves the migrations before the
failing one applied, so re-running the upgrade continues from that one. Migrations marked
`-- kobe:no-transaction` build or drop indexes `CONCURRENTLY` (reads and writes continue; each
statement may wait up to 2 min for older transactions); an interrupted build's INVALID index is
dropped and rebuilt on the next run.

The Job stops after `postgres.migrateJob.activeDeadlineSeconds` (default 1800, 30 min; minimum
300). At the deadline Kubernetes sends SIGTERM: the runner cancels its running statement in
Postgres (and ends its own backend if needed), so no build keeps going and the migration lock is
free, and exits non-zero with "migration stopped before it finished"; the migrations before that
one stay applied. Run `helm upgrade` with a `--timeout` longer than the deadline (Helm waits for
hook Jobs within it). On a site with large tables (millions of rows in `files`, `runs`,
`run_events`, `thread_entries`), either raise the deadline or pre-build the release's indexes
`CONCURRENTLY` beforehand with the definitions in its upgrade note: the migration's `IF NOT EXISTS`
then skips them. If a run fails because "the migration lock is held by another session", the
error names that session (pid, `application_name`, state, start times): a migration, a
`kaiju backup`/`kaiju restore` (`application_name` of your client), or a backend of a stopped Job
still working. Wait for it, or end it with `SELECT pg_terminate_backend(<pid>)`, and run the
upgrade again. Rolling a bundled-CloudNativePG release back to its first revision re-runs that
revision's initial migration Job, which resets app-role grants to that build's matrix; the next
upgrade restores them.

### Environment variable names (`KAIJU_*`)

Every Kaiju setting read from the environment starts with `KAIJU_`. Before the rename the
variables started with `KOBE_`; the mapping is mechanical: `KOBE_` + rest becomes
`KAIJU_` + rest (`KOBE_PUBLIC_URL` → `KAIJU_PUBLIC_URL`,
`KOBE_SESSION_SIGNING_KEY_MCP_PROXY` → `KAIJU_SESSION_SIGNING_KEY_MCP_PROXY`). The chart sets only
the new names, so a Helm upgrade needs nothing from you.

For one release, every service, the migration Job, the database wait init container, the server's
command-line tools, the sandbox agent and the `kaiju` CLI also accept the old name of any
variable whose new name is unset:

- **Only the old name set:** it is used, and the process logs one warning at startup naming each
  old variable and its new name (`... used for now: KOBE_X → KAIJU_X`). Values are never logged.
- **Both names set:** the new name wins unless it is empty, the old one is ignored, and the warning says so
  (`... ignored because the new name is set too and wins: KOBE_X (KAIJU_X is used)`).

Rename what you set yourself before the next release removes the old names: variables added to the
Deployments by hand or by a post-renderer (`kubectl set env`, Kustomize patches), the environment
of scripts that run the `kaiju` CLI (`KAIJU_BACKUP_KEY`, `KAIJU_BACKUP_DATABASE_URL`,
`KAIJU_DB_MIGRATE_URL`, `KAIJU_S3_*`, ...) and your CI or test setup (`KAIJU_TEST_DATABASE_URL`;
`pnpm verify` stops when only the old `KOBE_TEST_DATABASE_URL` is set). Postgres settings and
roles (`kobe.team_id`, `kobe_app`), Secret names and keys and every stored value keep their
names; nothing in the database changes.

During the upgrade, pods of both versions run side by side, each with the image and the names
its own chart version set, so neither side needs the fallback. Sandboxes keep the SandboxTemplate
they started from until the server's team reconcile (every 300 s) writes the new image and the new
names together; a template the old server wrote carries the old image, which reads the old names
itself. The fallback is for a new image under old names: a chart rolled back without its images,
a values file that pins the new images under the old chart, or variables you set by hand. An image
from before the rename does not read the new names, so do not run older images under this chart.
The skill-scan image is the exception for this release: the server also accepts the result line of
a scanner image built before the rename (rebuild it before the next release).

An empty value under the new name does not hide a value under the old one: the chart renders some
optional settings as empty strings (`KAIJU_S3_PREFIX`, the CIDR lists), so a `KOBE_S3_PREFIX` you
added by hand is still used, and the warning says so (`KOBE_S3_PREFIX → KAIJU_S3_PREFIX
(KAIJU_S3_PREFIX is set but empty, so KOBE_S3_PREFIX is used)`). Once you rename it, set the chart
value (`s3.prefix`) instead where there is one.

Kubernetes service-link variables are not settings and are never renamed or warned about. With
`enableServiceLinks` on (the Kubernetes default), a pod sees `<SERVICE>_SERVICE_HOST`,
`<SERVICE>_PORT_80_TCP_ADDR` and the like for every Service in its namespace, so Services named
`kobe-*` give names such as `KOBE_SERVER_SERVICE_HOST`. The fallback skips a variable whose name
and value have that shape when its `<SERVICE>_SERVICE_HOST` sibling holds an IP address. The chart's
pods and the sandbox, evaluation and scan pods the server creates set `enableServiceLinks: false`,
since nothing in Kaiju reads these variables.

### Upgrade notes

Release notes for operators, one file per release, are in [docs/releases](releases/): start
with [v1.4 (Git organizations)](releases/v1.4.md) for git connections, Repos, the `server.tmpSizeLimit`
and `egressProxy.git` chart values and migrations `0248`–`0258`, and
[v1.3 (Semantic Memory)](releases/v1.3.md) for what it adds, the widened **Allow memory**
master switch, new settings and their defaults, chart changes (the in-cluster embedding service,
on by default), migrations `0216`–`0235` and the upgrade steps. The notes below are per change.

Migrations report what an upgrade changed in the migration Job's log (`"msg":"migration notice"`,
from `RAISE NOTICE`). The hook Job is deleted once it succeeds, so follow it during the upgrade
(`kubectl logs -f job/<release>-migrate`) or read it from your log aggregation afterwards.

- **Project history is stored as changes** (KOBE-1199). One migration rewrites
  `project_tree_entries` from a full file list per commit into one row per file version, in one
  transaction. Every commit, its files and its history read the same afterwards, held Workspaces
  included, and the table usually shrinks. It is not expand/contract: from the migration until the
  new server pods are ready, the previous release's project pages, commits and project mounts fail
  (nothing is written wrongly), so upgrade in a quiet moment. A `helm rollback` to a release before
  this one leaves projects unusable there: go back with a backup taken before the upgrade.
- **Old pods no longer undo a team policy during a rollout (KOBE-1166).** Each release now
  carries a config generation, its Helm revision, in the server's and the scheduler's sandbox
  config and in a new ConfigMap `<release>-config-generation` (which the server and the scheduler
  may read, by name only). Every object Kaiju writes in a team namespace (the namespace
  itself, NetworkPolicies, quotas, RoleBinding, SandboxTemplates, warm pools and the rest) carries
  the generation that wrote it (annotation `kobe.splittingatom.io/config-generation`). A pod
  whose generation is not the one in that ConfigMap, i.e. a pod of the previous release while an
  upgrade or a `helm rollback` rolls out, writes nothing into team namespaces: before, it could
  put a withdrawn permission (the model gateway, an egress rule) back until the next pass of a new
  pod, up to one interval. Its reconcile logs `generationSkipped` and a warning, and counts
  `kaiju_team_reconcile_generation_skips_total`; a count that keeps rising after the rollout
  means a pod runs a config Helm no longer applies. A rollback and a reinstall work as before:
  the ConfigMap, not the larger number, decides. A rollback to a release before this one removes
  the ConfigMap: until its pods have replaced these, pods of this release write nothing (log line
  `config generation ConfigMap missing`). During the rollout a member whose Workspace has
  no sandbox namespace yet and lands on an old pod is asked to retry. The first rollout to this
  release converges as usual (the policies are not stamped yet; the previous release's pods
  still reconcile until they are gone), and stamps them. **Every `helm upgrade` now restarts the
  server and the scheduler**, even when nothing else changed: the revision is part of their pod
  spec. With `helm template` or Argo CD every render is revision 1, so the guard cannot tell
  releases apart and the reconcile behaves as before. The scheduler runs no team
  reconcile; it sets up a team's namespace for a scheduled run through the same guard.
- **Bifrost v2.9.2 (KOBE-1143, approved by Chris 2026-12-27 at the final gate KOBE-1079).** The chart's Bifrost moves
  from v2.9.1 to v2.9.2 (pinned by digest; the image's busybox security fixes). On its first start
  it adds six nullable columns to its store on the Bifrost PVC (`config.db`); nothing is rewritten,
  and v2.9.1 still starts on the migrated store, so a rollback is the previous image. Back up the
  PVC first all the same. No chart setting changes. Per Bifrost's release notes, Pi's trailing
  effort-only system message now reaches Claude models natively and is dropped for other models
  instead of failing the request.
- **agent-sandbox v1.0.15 (KOBE-1073).** `scripts/install-agent-sandbox.sh` now installs
  controller v1.0.15 (from v1.0.4). The release manifest changes only the controller image and
  the CRD schemas (all still served as `v1beta1`, new fields optional); RBAC and the
  controller's flags are unchanged. Kaiju's sandboxes have no Service (`service: false`), so
  v1.0.14's change to Service selectors (by sandbox UID) does not apply to them; pods gain an
  `agents.x-k8s.io/sandbox-uid` label. When a member leaves and their workspace volume is kept,
  the server now also sets the Sandbox's `persistentVolumeClaimRetentionPolicy` to `Retain`, so
  the controller cannot take the volume back before the Sandbox is deleted (older controllers
  ignore the field). To upgrade: back up the four CRDs (`kubectl get crd
sandboxes.agents.x-k8s.io sandboxclaims.extensions.agents.x-k8s.io
sandboxtemplates.extensions.agents.x-k8s.io sandboxwarmpools.extensions.agents.x-k8s.io -o
yaml`) and the Sandbox objects (`kubectl get sandboxes,sandboxclaims,sandboxtemplates,sandboxwarmpools
-A -o yaml`), then run the script; never run two controller versions at once. Rollback: run
  the v1.0.4 script (the new optional fields are dropped from the schema; Kaiju sets none but
  the retention policy, which v1.0.4 ignores).

- **Supported sandbox images (KOBE-1112).** A server supports only sandbox images whose Pi has
  the server's pinned minor or one of the previous minors it still accepts (`PI_PREVIOUS_MINORS`
  in `packages/protocol/src/sandbox-wire/pi-rpc.ts`; today Pi 1.12, 1.11, 1.10 and 1.6). A sandbox on any
  other image is refused at its hello (close `unsupported_version`) and moved to the current
  image on its next wake (see "When a running sandbox's Pi is no longer accepted" above). The
  server keeps no compatibility code for older images: this release removed the retired web
  search frames (images from before KOBE-606), the app card fallbacks for images without
  `app_cards` or from before the rename (KOBE-827) and the variables `timeout` reason (images
  from before KOBE-816).

- **Skills QuickSetup role (KOBE-1092).** Skills QuickSetup now runs each Workspace visit as its
  own NOLOGIN Postgres role, granted only the tables QuickSetup may touch (skill metadata,
  installs and install state; `team_members` user ids and roles read-only), so the database
  refuses anything else. Its name follows the app role: `kobe_app` → `kobe_quick_setup` (any
  other app role `<role>` → `<role>_quick_setup`). Bundled Postgres: the chart creates it. External
  Postgres: the migration Job creates and grants it when the owner role has `CREATEROLE`;
  otherwise create it once as a superuser before upgrading, and the Job grants its tables:

  ```sql
  CREATE ROLE kobe_quick_setup NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
  GRANT kobe_quick_setup TO kobe_app WITH INHERIT FALSE, SET TRUE;
  ```

  Without it the migration Job logs a notice and QuickSetup answers `quick_setup_unavailable`;
  nothing else changes. The app role may be a member of this role only; the Job refuses the role
  if it can log in, is a superuser, has BYPASSRLS, owns tables or is a member of another role.

- **Bifrost v2.9.1 (KOBE-1047).** The chart's Bifrost moves from v2.6.0 to v2.9.1 (pinned by
  digest; Go `net/http`, `golang.org/x/net`, compression and DTLS security fixes). On its first
  start it adds tables and nullable columns to its store on the Bifrost PVC (`config.db`) and
  marks virtual keys with no active flag as active; two of the migrations are one-way (datasheet
  overrides, MCP client metadata), so **back up the PVC before upgrading** and keep the copy: a
  rollback is that backup with the v2.6.0 image. No chart setting changes. Virtual keys now reach
  only Bifrost's inference routes and model list (management routes answer 403
  `passthrough_route_not_allowed`); the model gateway forwards only inference paths, so nothing
  changes for Kaiju. `bifrost_upstream_latency_seconds` no longer includes provider queue wait
  (new histogram `bifrost_provider_queue_wait_seconds`).
- **Postgres sized for 10 members and 30 concurrent sessions (KOBE-966).** **Check before
  upgrading** with `postgres.mode=cnpg`: the instances now get a **2 GiB memory limit** where
  they had none. If you set your own `postgres.cnpg.parameters.shared_buffers` (or the instances
  use more than 2 GiB today), set `postgres.cnpg.resources` to fit (requests and limits, about
  four times shared_buffers) in the same upgrade; the chart refuses a shared_buffers above 40 %
  of the memory limit rather than let the instance be OOM-killed in a loop. With
  `postgres.mode=cnpg`, `postgres.cnpg.parameters` now has defaults (`max_connections` 200,
  `shared_buffers` 512MB and the rest of [Postgres sizing](#postgres-sizing)) and the new
  `postgres.cnpg.resources` gives each instance 1-2 CPU and 2 GiB of memory. CloudNativePG
  restarts the instances to apply them: with one instance Kaiju loses its database for about
  half a minute during the upgrade (the pools reconnect on their own); upgrade in a quiet hour.
  Your own `parameters` keys still win; set a key (or `resources`) to `null` to keep Postgres' or
  the cluster's previous default. The server's start-time connection budget now counts the Site
  facts pool (4 per server and scheduler pod), so its warning may appear on installs where
  `max_connections` was sized to the old total. System health has a new **Database disk** row
  (`pg_disk`); for an external Postgres in the cluster set `systemHealth.postgresVolume`.
- **Tracing in the Site console (KOBE-643).** Site admins can now set tracing in Site console →
  System → Observability (endpoint, auth headers, capture content, on/off, Test connection);
  every service applies a change within a minute, without a restart. `telemetry.*` stays the
  initial setting; set `telemetry.locked: true` to keep tracing in Helm (the page is then
  read-only). An endpoint chosen in the console must fall within the new
  `telemetry.allowedEgress` list (`[{cidr, ports}]`), which also renders egress rules for the
  server, the MCP proxy and the model gateway; with the list empty, the console
  can only keep the Helm endpoint or turn tracing off. The chart generates one more Secret,
  `<release>-model-gateway-internal` (or name your own with `telemetry.gatewayInternalKeySecret`;
  offline renders need it), and lets the model gateway reach the server's internal port 8082.
  Copy the new Secret with the others ([backups](backup-restore.md#secrets)). The egress proxy no
  longer exports to the collector itself: its spans go through the server, so a collector rule
  in `egressProxy.networkPolicy.extraEgress` is no longer needed (remove it). See
  [Tracing](tracing.md#site-console).
- **The scheduler follows the Site console's tracing setting (KOBE-932).** It now asks the
  server's internal port 8082 for the setting in force, like the MCP proxy and the model gateway,
  so schedule fires are exported to an endpoint chosen in the console and with auth headers
  entered there. The chart generates one more Secret, `<release>-scheduler-internal` (or name
  your own with `telemetry.schedulerInternalKeySecret`; offline renders need it), held by the
  server and the scheduler only, and lets the scheduler's pods reach port 8082. Copy the new
  Secret with the others ([backups](backup-restore.md#secrets)).
- **MCP App templates up to 3 MiB (KOBE-884).** Migration `0271` raises the check on
  `connector_ui_resources.html` from 512 KiB to 3 MiB (a constraint swap; it rewrites no rows).
  mcp-proxy reads a template's `resources/read` answer up to 8 MiB even when
  `KAIJU_MCP_MAX_RESPONSE_BYTES` is smaller (tool calls keep that cap), and passes on at most
  12 MiB of templates per probe; the server reads probe answers up to 20 MiB. No chart setting
  changes. Upgrade the proxy with the server. Templates refused as too large before the upgrade
  are read again at the connector's next periodic refresh and shown for approval.
- **Bifrost v2.6.0 (KOBE-867).** The chart's Bifrost moves from v2.5.1 to v2.6.0 (pinned by
  digest; Go 1.27.4 and dependency security fixes). On its first start it adds tables and nullable
  columns to its store on the Bifrost PVC (`config.db`); none rewrite rows, but some are one-way
  (model routers, datasheet overrides), so **back up the PVC before upgrading** as for v2.5.1 and
  keep the copy: a rollback is that backup with the v2.5.1 image. No chart setting changes. Bifrost
  v2.6.0 adds routes Kaiju does not use (`/v1/mcp`, `/gateway/*`, `/elevenlabs`, realtime
  WebSockets); the model gateway still forwards only the inference paths to Bifrost, and the admin
  API stays behind the admin password.
- **Workspace deletion: status and resume CLI, a state gauge (KOBE-797).** Site admins can now
  delete a Workspace (Site console › Teams; 30-day grace period, accounts stay active, backups keep
  the data until they age out). New operator commands `kaiju workspace deletion-status` and
  `kaiju workspace deletion-resume`, which call the site's API with a Site admin's session
  (`KAIJU_PUBLIC_URL`, `KAIJU_SESSION_TOKEN_FILE`); a new gauge `kaiju_workspace_deletions{state}`
  and a **Workspace deletion** row in the starter dashboard. No values change. See
  [Workspace deletion](#workspace-deletion).
- **The server may delete team namespaces; the scheduler gets its own ServiceAccount (KOBE-795,
  Workspace deletion).** A new ClusterRole `<release>-…-namespace-teardown` grants `delete` on
  `namespaces` to the server's ServiceAccount only, so a deleted Workspace's namespace and its
  volumes go with it. The scheduler now runs as `<release>-scheduler`, with the same sandbox
  permissions as before but without that verb; team namespaces' RoleBindings name both accounts
  (each team namespace is converged again by the team reconcile within its interval, or at the
  scheduler's next wake there). The admission policy `…-server-scope` now matches both accounts and
  refuses a namespace delete unless it comes from the server, the namespace is under the team
  prefix **and** labelled as a team namespace with a team id; the server deletes only the namespace
  whose team-id label is the deleted Workspace's, under the legal-hold lock, and checks the policy
  with dry-run deletes first (a site without the policy provisions no sandboxes and deletes
  nothing). Upgrade the chart and the server together. See
  [Workspace deletion](#workspace-deletion), including what to do when a namespace stays
  Terminating.
- **Prometheus metrics (KOBE-854).** Every service now listens on `metrics.port` (9464; container
  and Service port `metrics`) and a new NetworkPolicy `<release>-metrics` admits it from
  `metrics.scraper` only (nobody by default). Nothing else changes; set a scraper selector to
  scrape, or `metrics.enabled: false` to drop the port. See [Metrics](#metrics-prometheus).
- **Summary tile indexes (KOBE-852, migration `0264_admin_summary_indexes`).** Builds
  `runs_team_created_idx` on `runs (team_id, created_at)` and `approvals_team_created_idx` on
  `approvals (team_id, created_at)` `CONCURRENTLY` (reads and writes continue), plus the partial
  index `run_events_tool_result_idx` on `run_events` (tool results only), the largest of the three
  to build. On a site with millions of runs you can build them beforehand with the same definitions
  (`CREATE INDEX CONCURRENTLY IF NOT EXISTS …`); the migration then skips them. The chart also
  lets the server list Deployments in the release namespace (read-only) for the Site console's
  system health summary.
- **The built-in connectors are `kaiju` and `kaiju-git` (Kaiju rename, KOBE-826, migration
  `0260_kaiju_builtin_connector`).** The migration renames the built-in connector `kobe` to
  `kaiju` and `kobe-git` to `kaiju-git` (a registered connector already named `kaiju` or
  `kaiju-git` is first renamed `<name>-registered`, with its rules, and audited; the Job logs a
  `KOBE-826` notice for each rename; the four names and the old ones are reserved from now on),
  keeps their fixed ids, and rewrites what names their tools (`mcp__kobe__*` → `mcp__kaiju__*`): site and team
  tool rules, remembered approvals, team custom exposure lists, agent drafts and published
  versions (tool lists and connector names), and the settings `kobe_mcp.*` → `kaiju_mcp.*` (site)
  and each team's `kobe_mcp.admin`. Approvals still waiting for an answer for an old tool name
  fall due and end their run (they are signed over the old name and never re-signed); audit rows,
  run history and decided approvals keep the old names. During the rolling `helm upgrade`, server
  pods of the previous release no longer find the built-in connectors in the migrated database,
  so their runs get no Kaiju or git tools and a call to one is denied for those minutes; nothing
  is allowed that should not be. For this release the server also serves the old paths
  (`/v1/team/connectors/kobe`, a catalog skill's `/kobe/compare` and `/kobe/reset`, and the MCP
  proxy's internal `/internal/v1/mcp/kobe/*`, which this release's proxy still calls) and the
  site settings fields `kobeMcpMode`, `kobeReadsPerMinute` and `kobeWritesPerHour`. A Kaiju setting
  an admin changes on an old pod during the roll (old keys `kobe_mcp.*`) still applies: this
  release reads an old key first and removes it on its next write. Deny and ask rules, including
  ones written under the old tool names, keep applying to the renamed tools: the server matches
  them against both names (permanently), never allow rules. The rewrite
  cannot be undone by going back a release: restore the `kaiju backup` taken before the upgrade.
- **The sandbox folder is `/workspace/.kaiju/` (Kaiju rename, KOBE-827).** Each sandbox agent
  renames its volume's `/workspace/.kobe/` to `.kaiju/` when it starts on the new image (a
  hibernated sandbox when it wakes), before workspace sync, Pi or any tool runs: one `rename(2)`
  on the volume, so Pi sessions, the sync state and the Repo working copies (`repos/`, which hold
  unpushed work and are never synced) move whole or not at all. Nothing in the database changes:
  no stored row holds a path under the folder (every writer refuses it), and conversation history
  keeps the paths it was written with. The agent reports the outcome in its `hello`, and the
  server logs it with the sandbox id: `sandbox folder moved from .kobe to .kaiju` (info), or
  `sandbox folder .kobe left in place: needs a person (KOBE-827)` (warn, field `state_folder`):
  `conflict` (both folders hold data: both are left as they are and the agent runs on `.kaiju/`;
  an earlier move followed by an older image, or a folder someone made before the upgrade),
  `failed` (the rename failed, with the errno `code`, or `.kaiju` is a file beside a `.kobe/`
  holding data; logged as an error in the sandbox's own log and the agent exits before anything
  writes `.kaiju`, writing `kaiju-state-folder-move-failed: <code>` to its termination log and
  exiting with code 78, so the pod restarts with backoff and every restart retries the move on an
  untouched volume; after two failed restarts the wake fails with the member message "Your sandbox
  could not start: its workspace folder could not be moved to the new name. Nothing was deleted; an
  admin can see the details." and the audit event `sandbox.wake_stalled` with cause
  `sandbox_start_failed`) or `not_a_folder` (`.kobe` is a link
  or a file; never followed, and the agent carries on with `.kaiju/`). For `conflict` and
  `not_a_folder` the warning repeats at every start and each run's context tells the in-sandbox
  agent to tell the member (both folders named, nothing deleted). Resolve it: inspect the volume
  (`kubectl exec` into the sandbox) and bring unpushed commits over from `.kobe/repos/<slug>` with
  git before removing anything; for `failed`, fix the cause (permissions, a busy mount, the stray
  `.kaiju` file) and the next restart moves the folder. **Rollback:** roll back only the sandbox
  image if you must (the server of this release refuses both folder names from any agent): an
  older agent then gets a fresh `.kobe/` (its working copies are re-cloned; `.kaiju/` stays on the
  volume, unsynced) and the sandbox reports `conflict` when it returns to this release. A full
  rollback of server and image is different: the older agent treats `.kaiju/` as ordinary member
  files and uploads it (Pi session files with whole conversations and tool output, the agent's
  sync state, every working copy including `.git`); the older server accepts them, members see
  them in their files and they count against storage. While still on the older release, delete the uploaded `.kaiju/` folder from each affected
  member's files (it shows in their Files panel), then roll forward; files left there are hidden
  again from this release on but stay in object storage and in `workspace_files`. Find them with
  `SELECT team_id, user_id, count(*) FROM workspace_files WHERE NOT deleted AND (path = '.kaiju' OR
path LIKE '.kaiju/%') GROUP BY 1, 2` (as the database owner). Both
  folder names stay agent-internal for good (never synced, browsed, mentioned or shared). Deny and
  ask rules whose arguments name one folder also match the same path under the other (never allow
  rules), and Pi sessions recorded under the old provider id `kobe` and entry types `kobe.branch`,
  `kobe.app_card` and `kobe.skipped_actions` keep working. Before the upgrade, run the same
  query to check that no member stored files under a top-level `.kaiju/` folder (from then on it
  is internal): such files stay in object storage but no longer show or restore.
- **The in-cluster models are `kaiju-local/...` (Kaiju rename, KOBE-828, migration
  `0261_kaiju_local_models`).** The gateway provider of the chart's in-cluster model service (and
  of a Site console provider with the id `local`) is `kaiju-local` (it was `kobe-local`), so the
  embedding model is `kaiju-local/nomic-embed-text`. The migration rewrites the stored ids: the
  Site embedding model, the `embedding_model` of every memory vector (the vectors are kept, so
  nothing is embedded again and **Search by meaning** keeps its count) and Orbit evals that have
  not run yet. Catalog entries, team defaults, agents and budgets name aliases and provider ids,
  so they need nothing. The usage ledger is append-only and keeps the ids it was written with;
  usage reports, run details and the eval estimate count both ids as one model, and budgets never
  depended on the model. During the rolling `helm upgrade`, pods and sandboxes of the previous
  release still send the old id: the model gateway checks, prices and records it as the new one,
  and the gateway sync keeps the old provider name in Bifrost next to the new one, with the same
  models, for this release only. Do not change the Site memory settings until every server pod
  runs the new release: saved through an old pod, they would embed every memory again. A Site
  provider with the id `local` and an API key may fail its first gateway sync after the upgrade;
  the next sync succeeds. The rewrite cannot be undone by going back a release: restore the
  `kaiju backup` taken before the upgrade.
- **Commit branches `kaiju/<member>/...` and the Orbit export's `kaiju:` section (Kaiju rename,
  KOBE-832).** No migration. New pull request branches of Kaiju's commit flow are named
  `kaiju/<member>/<message>-<commit>`. Branches made before the upgrade keep their `kobe/` names
  on the git host and in `git_commit_branches` (a branch under an open pull request can't be
  renamed, and the row is the member's one open pull request per Repo whatever its prefix), so
  their pull requests keep taking that member's commits until merged or closed; Kaiju never
  deletes branches on the host. The Orbit export writes `metadata.kaiju` (was `metadata.kobe`);
  the eval runner and the server's export schema accept either for good (files people downloaded
  keep the old name) and refuse a file with both. Pods of the previous release keep naming new
  branches `kobe/` while the servers roll; both are handled the same way.
- **Stored `kobe` values are `kaiju`, and the gallery agent is Kaiju (Kaiju rename, KOBE-831,
  migration `0262_kaiju_stored_values`).** The migration renames the registry publisher value
  (`ALTER TYPE registry_publisher RENAME VALUE 'kobe' TO 'kaiju'`: every catalog skill and version
  keeps its row, and the CHECKs that name it are re-created), rewrites Kaiju-published provenance
  (`publisher`, scanner `kaiju-skill-scanner`), and moves the gallery agent's key `kobe` to
  `kaiju`, with its slug where no other gallery agent holds `kaiju` (the Job logs a `KOBE-831`
  notice otherwise). Published agent versions are not touched: their frozen tool lists keep the
  old internal value, which this release reads as `kaiju`. The gallery agent's id, versions, forks,
  threads, schedules and team defaults are unchanged (all by id; no URL or stored message names an
  agent's slug). The new server then publishes the gallery agent as **Kaiju** (generation 5)
  unless a site admin customized it, in which case it keeps its name and the console offers the
  update. Audit rows keep the old values; the audit views show today's next to them. During the
  rolling `helm upgrade`, server pods of the previous release fail closed in a few places for
  those minutes: their queries that name the old publisher value error (their Kaiju skills
  seed, Site console detach and reset of a Kaiju skill, and a run whose agent names a Kaiju skill
  the team has no install of yet, which fails to start), they find no gallery agent for new chats (a
  new chat starts with no agent), and their gallery seed is refused by the new CHECK
  `site_agents_gallery_key_renamed` instead of adding a second agent. Runs on agent versions published before the upgrade keep working; the gallery agent's new version (published by the first new pod) cannot be read by old pods, so a run on it there fails ("the run's agent version can't be read"). Their checks no longer recognize Kaiju's skills by publisher, so the database does: it refuses a maintainer on a Kaiju skill (new trigger `registry_maintainers_not_kaiju`; the migration also removes any such row, audited as `skill.maintainer.removed`) and a member's version under a Kaiju skill's name. The
  rewrite cannot be undone by going back a release: restore the `kaiju backup` taken before the
  upgrade (backups taken before the upgrade restore with this release's `kaiju restore` and are
  migrated like any database).
- **Kaiju's skills and the memory extractor's prompt under the new name (Kaiju rename,
  KOBE-833, migration `0263_kaiju_guide_skill`).** The migration renames Kaiju's catalog skill
  `kobe-guide` to `kaiju-guide` in place (same skill id, so team installs with their pins and
  access, opt-outs, blocks, tags and its version 1.0.0 stay with it) and updates the reserved-name
  CHECK `registry_skills_kobe_names`; both names stay reserved for Kaiju. Where a maintainer's
  catalog skill already holds `kaiju-guide`, Kaiju's keeps `kobe-guide` (the Job logs a `KOBE-833`
  notice) and the server's seed skips the new version, logged. The new server publishes each of
  Kaiju's eight skills as a new version (`kaiju.skill.yaml` manifests, text that says Kaiju and
  `mcp__kaiju__` tool names): 1.1.0, skill-creator 1.3.0. Installs on Track within major or Latest
  move to them at their next run; an install a team admin pinned stays on its version and shows
  Update available. Agents that list `kobe-guide` (drafts, published versions, copies of the
  gallery agent) get `kaiju-guide` with no change; the gallery agent's generation 6 lists
  `kaiju-guide`. Learning passes use the extractor prompt `memory-extractor-v3` (only the product
  name changed from v2); candidates record the version that proposed them. During the rolling
  `helm upgrade`, pods of the previous release find no `kobe-guide` catalog skill: an agent run
  there that names it is told the skill is not available, and their seed fails for `kobe-guide`
  (logged and retried) because the new trigger `registry_skills_pre_rename_name` refuses a second
  Kaiju skill under the old name. Going back a release needs the `kaiju backup` taken before the
  upgrade.
- **Team namespaces keep `kobe-team-` (Kaiju rename, KOBE-751).** New chart value
  `sandbox.teamNamespacePrefix`: new installs use `kaiju-team-` and `kaiju-*` object names in team
  namespaces; on an existing install `helm upgrade` detects `kobe-team-` from its team namespaces
  and keeps them and their objects (`kobe-sandbox`, `kobe-team-quota`, `kobe-skill-eval`, ...), so
  sandboxes, volumes and quotas are untouched. If you render offline (`helm template`, Argo CD,
  Flux), set `sandbox.teamNamespacePrefix: kobe-team-` in your values before upgrading: an offline
  render without it fails, and a server configured for the wrong prefix refuses to start and says
  which value to set ([Team namespace prefix](#sandboxes)).
- **Chart `charts/kaiju` and images `ghcr.io/splittingatom/kaiju-*` (Kaiju rename, KOBE-750).**
  The chart directory and its name are `kaiju` (published as `oci://ghcr.io/splittingatom/charts/kaiju`,
  version 0.2.0), and every image is `kaiju-<name>` under `global.imageRegistry` (`kaiju-server`,
  `kaiju-web`, `kaiju-sandbox`, ...; the old `kobe-*` repositories get no new builds). Upgrade in place with your release name and your values unchanged:
  `helm upgrade <release> charts/kaiju -n <namespace> -f <your values> --reset-values`. No values
  key changed; if you mirror the images, mirror the new repositories first. Object names still come
  from your release name, so nothing is recreated, and the pods keep the label
  `app.kubernetes.io/name: kobe` (Deployment selectors cannot change in place, and the team
  network policies select the chart's pods by it); label keys `kobe.splittingatom.io/*`, the
  database name `kobe` and the role `kobe_app` stay too. Paths inside the images moved with them
  (`/opt/kaiju`, `/run/kaiju-agent`, `/run/kaiju-pi`, `/run/kaiju-skills`, the `kaiju-runas` helper
  and the `kaiju-*` Pi extensions, `/usr/share/doc/kaiju`, `/etc/kaiju/extra-ca` for
  `server.extraCaBundle`): the server writes them into a team's SandboxTemplate together with the
  new sandbox image at its next team reconcile (every 300 s). A sandbox that was running before the
  upgrade keeps the old image and the old paths until it stops, and a hibernated one wakes on the
  new image with the new paths, so nothing mixes. An agent
  in a conversation that started before the upgrade may still see the old paths in earlier
  messages; the next run uses the new ones. For this release the model gateway also serves an
  Orbit eval Job of the old image (`/kobe/eval-cases`) and the server accepts its result
  (pack `kobe-default`); evals report pack `kaiju-default` from now on. With several server replicas, an eval that finishes while the servers
  roll can be judged by an old replica and end as errored; run it again.
- **Environment variables are `KAIJU_*` (Kaiju rename, KOBE-748).** The chart sets the new
  names; the old `KOBE_*` names still work for this release, with a startup warning that names
  them. Rename any you set yourself ([Environment variable names](#environment-variable-names-kaiju_)).
- **Renamed log and connection names (Kaiju rename, KOBE-747).** The migrate Job and the
  database wait init container log `"service":"kaiju-migrate"` and `"service":"kaiju-db-wait"`
  (before: `kobe-migrate`, `kobe-db-wait`), and every connection's `application_name` in
  `pg_stat_activity` starts with `kaiju-` (`kaiju-server`, `kaiju-scheduler`, `kaiju-gateway`,
  `kaiju-egress-proxy`, their `-listen` connections, `kaiju-migrate`, `kaiju-cli`; full list in
  [Postgres connections](#postgres-connections)). Update log filters, alerts and `pg_stat_activity`
  queries that match the old names. The operator CLI is now called `kaiju`. Nothing in the
  database changes.
- **Renamed headers, cookies and telemetry names (Kaiju rename, KOBE-749).** API clients and
  scripts send the active team as `X-Kaiju-Team`; the server still accepts `X-Kobe-Team` for
  this release, and the skill export answers with both `X-Kaiju-Sha256` and `X-Kobe-Sha256`.
  For this release every component sends its internal headers under both the new and the old
  name and accepts either, so old and new pods work together in both directions during a rolling
  `helm upgrade`, and sandboxes still on the old image keep working until they restart (the
  next release sends and accepts only the new names). Span, attribute, scope and `service.name` values start with `kaiju` instead of `kobe`
  ([Tracing](tracing.md#names-after-the-rename-to-kaiju)); audit forwarding sends syslog APP-NAME
  `kaiju-audit` with SD-ID `kaiju@<PEN>` and OTLP attributes `kaiju.audit.*` with
  `service.name` `kaiju-server` ([Audit log](audit-log.md)). Update SIEM rules, saved queries and
  dashboards. Browser storage keys and cookies have new names: members keep their session, but
  each browser forgets its per-browser choices once (theme, last Workspace and conversation,
  panel sizes and tabs, dismissed notices), and an SSO sign-in in progress during the upgrade
  has to be started again.
- **Git through the egress proxy (KOBE-763).** The chart generates one more Secret,
  `<release>-egress-proxy-internal` (or name your own with `egressProxy.git.internalKeySecret`;
  offline renders need it), and lets the egress proxy reach the server's internal port 8082.
  New values under `egressProxy.git` ([Git for connected organizations](#git-for-connected-organizations)).
  Copy the new Secret with the others ([backups](backup-restore.md#secrets)).
- **One LISTEN connection per server and connection budget (KOBE-704, KOBE-736).** A server pod
  now holds one LISTEN connection for every notification channel instead of up to six, so a
  default install needs about 74 connections with full pools instead of about 93. Pool sizes are
  chart values (`server.database.poolMax`, `server.database.streamPoolMax`,
  `scheduler.database.poolMax`, `modelGateway.database.poolMax`, `egressProxy.database.poolMax`,
  defaults unchanged), bundled CloudNativePG takes `postgres.cnpg.parameters`, every connection
  carries an `application_name`, and the server warns at start when the budget nears
  `max_connections` ([Postgres connections](#postgres-connections)). Nothing to do unless you
  run more replicas than the defaults.
- **Foreign-key indexes (KOBE-735).** Migration `0236_fk_covering_indexes` builds six indexes
  that make thread and run purges cheap (`files_run_idx`, `artifact_versions_run_idx`,
  `approvals_thread_idx`, `workspace_sync_conflicts_thread_idx`, `sandbox_commands_thread_idx`,
  `sandbox_run_leases_thread_idx`) and drops the redundant `thread_app_results_thread_idx`, all
  `CONCURRENTLY` outside a transaction (KOBE-734): traffic continues during the build, no
  pre-build needed. If the Job fails part-way, re-run the upgrade; an INVALID leftover is rebuilt.
  `0237_drop_artifact_versions_unique` drops the constraint `artifact_versions_artifact_version`
  (the primary key already covers it; a brief catalog-only lock). On a `helm rollback` the previous
  release works with or without them.

- **Timeouts (KOBE-732).** App-role connections now run with a 2 min statement timeout and a
  5 min idle-in-transaction timeout, and the S3 client with 5 s connection and 60 s socket-idle
  timeouts: see [Timeouts](#timeouts-postgres-and-s3). No migration; on external Postgres,
  optionally add the same role defaults for other clients of the app role (commands there).

- **MCP proxy internal port and keys (KOBE-693).** The server's probe and app calls move to the
  MCP proxy's own port 8081 (NetworkPolicy: server pods only); sandboxes keep port 8080. The
  generated `<release>-mcp-proxy-internal` Secret gains a second key, `routes-key`, on upgrade
  (the existing `key` is kept), so no manual step is needed; the server and the proxy restart with
  it, and probes or app calls made while only one of them has rolled are refused. With your own
  `mcpProxy.internalKeySecret`, add a `routes-key` (32 or more characters) to it; until then the
  one `key` serves both directions and the proxy logs a warning at startup.

- **Internal CIDRs (KOBE-694).** `mcpProxy.allowedInternalCidrs`,
  `egressProxy.allowedInternalCidrs` and `auth.sso.allowedInternalCidrs` no longer reach
  loopback, link-local (cloud metadata), unspecified, multicast or IPv4-embedding IPv6 addresses,
  even inside a listed range. An entry that starts in or covers such a range (for example
  `0.0.0.0/0`, `169.254.0.0/16`, `128.0.0.0/1`, `::/0`) now fails the chart schema, and the
  services refuse to start with it; IPv4 entries need /8 or narrower and IPv6 entries /16 or
  narrower (ULA `fc00::/7` excepted). Private LAN and cluster ranges keep working unchanged.
  The schema catches the common mistakes; the services validate finally. An entry they reject
  (an invalid CIDR such as one with leading zeros, or an always-refused range) makes the pod
  crash-loop with `Invalid configuration: KAIJU_..._ALLOWED_INTERNAL_CIDRS: ...` in its log
  (`kubectl logs deploy/<release>-mcp-proxy`, `-egress-proxy` or `-server`).

- **HSTS (KOBE-695).** An install with an https public URL now sends
  `Strict-Transport-Security` (one year, no `includeSubDomains` unless
  `ingress.hsts.includeSubDomains` is set). Browsers then refuse plain HTTP to the host; moving
  the install back to plain HTTP later needs the browsers' HSTS entries to expire.

- **Narrower bundled-Postgres and ClamAV policies (KOBE-699).** With `postgres.mode=cnpg`, the
  Postgres NetworkPolicy no longer admits every pod in the release namespace: only the server,
  scheduler, egress proxy, model gateway, the migrate Job, the instances and the operator. A pod of
  your own in that namespace that connects to the database needs its own NetworkPolicy ingress rule
  on the Cluster's pods (`cnpg.io/cluster: <release>-pg`). ClamAV gets an egress policy (DNS,
  public 443/80); a private signature mirror goes in `clamav.networkPolicy.extraEgress`.

- **Memory learning tables (KOBE-389).** Migrations `0228_memory_learning` and
  `0229_memory_learning_rls` add five empty team tables for learning from conversations
  (`memory_learning_passes`, `memory_candidates`, `memory_dismissals`,
  `memory_learning_watermarks`, `memory_proposals`; row-level security per team, legal-hold
  guards), and allow the `memory_learn` model usage kind. No existing data changes and nothing uses them yet. On a `helm rollback` the previous
  release ignores them.

- **Memory notifications (KOBE-645).** Migrations `0220_memory_notifications` and
  `0221_memory_notifications_rls` widen the `notifications` kind checks with every v1.3 memory
  notification kind, add five nullable columns that only those kinds use (`memory_scope`,
  `memory_object_id`, `related_kind`, `item_count`, `project_id`), and add the empty team table
  `memory_reminders` (pending memory reviews owed one reminder; row-level security per team).
  Existing notifications are kept unchanged. The upgrade holds an exclusive lock on
  `notifications` while it re-checks every row against the new checks and builds two indexes, so
  the bell and scheduled-run notices wait for it (well under a second at typical sizes; it grows
  with the table). On a `helm rollback` the previous release ignores the new columns, table and
  kinds.

- **Memory switches widened (KOBE-381).** No migration. **Allow memory** (Site console ›
  Settings and each workspace's Workspace settings › Memory) is now the master switch for notes
  **and** v1.3 memories: where it is off, memories stay off too (Site Policy still reaches a
  workspace that turned it off; only the Site switch stops Policy). New switches (Memories, Workspace
  memories, Site memories reach this workspace's runs, Portable preferences, Learn from this chat,
  Members may propose to the Site) are AND-ed across the levels that have them and read as **on**
  until an admin turns them off, so the upgrade changes no behaviour. Site values are new
  `site_settings` keys (`memory.memories_enabled`, `memory.portable_enabled`,
  `memory.learn_enabled`, `memory.site_proposals_enabled`, `memory.learn_nudge_enabled` (KOBE-410,
  the Learn nudge; site only), and the JSON document
  `memory.settings`: learning model alias and embedding model (a gateway model id), context budget 4–16 KiB, scope limits, version
  cap, stale threshold, retention window, rate limits); workspace values are the `memory` key of
  `teams.settings`. Learn needs a learning model the workspace has enabled and never falls back to
  the conversation's model. Turning a switch off deletes nothing. The admin tool
  `team_memory_set` now takes every workspace memory setting in `from` (read them with
  `team_memory_get`). A `helm rollback` leaves the previous release working: it ignores the new
  keys.

- **Memory item store (KOBE-378).** Migration `0222_memory_version_prune` replaces the trigger
  function that keeps memory item versions immutable: a version may now be deleted only when it
  is not its item's current version and no run used it (the version cap, a Site memory setting,
  default 50, prunes the oldest such versions on each edit, never while a legal hold covers the
  item), and a new guard on the three run-record tables refuses that delete when a run in another
  workspace used the version. The app role gains DELETE on the site-wide version tables. No data
  changes. Default scope limits are now 300 per person per workspace and 50 portable per person
  (1,000 per workspace and per Site); a Site that saved its own limits keeps them. On a
  `helm rollback` the previous release never deletes versions and works unchanged.
- **Memory stewards (KOBE-380).** Migrations `0218_memory_stewards` and
  `0219_memory_stewards_rls` add the `memory_steward` value to the `site_grant` type (Site memory
  stewards) and the empty team table `memory_stewards` (Workspace memory stewards, row-level
  security per team; a steward row goes with its membership). Existing grants are kept. The
  previous release can't read a `memory_steward` grant row (its Site roles grant list and the
  admin tools fail on it): before a `helm rollback` past this release, take every Site memory
  steward grant in **Site roles**, or roll forward instead. The `memory_stewards` table is ignored
  by older releases.
- **Semantic memory tables (KOBE-376).** Migrations `0216_semantic_memory` and
  `0217_semantic_memory_rls` add empty tables for v1.3 Semantic Memory: the team tables
  `semantic_memory_items`, `semantic_memory_item_versions`, `run_memory_items`,
  `run_portable_memory_items` and `run_site_memory_items` (row-level security per team, legal-hold
  guards as for Notes), and the site-wide `portable_memory_items`, `site_memory_items` and their
  `*_versions` tables (full-text and trigram indexes; the `pg_trgm` extension is already present
  since migration 0013). Nothing reads them yet, so the upgrade changes no behaviour and a
  `helm rollback` leaves the previous release working.
- **Thread–file links (KOBE-610).** Migrations `0205_thread_file_links` and
  `0206_thread_file_links_rls` add the team table `thread_file_links` (which workspace files each
  thread read or wrote) and triggers on `workspace_files`, `workspace_moves` and `project_files`
  that follow moves and deletes. New links are recorded from the upgrade on. To link existing
  threads, run the one-time backfill in a server pod after the rollout:
  `kubectl -n <namespace> exec deploy/<release>-server -- node dist/cli/thread-file-links-backfill.js`.
  It reads stored tool calls, attachments and project commits, prints one JSON line
  (`{"threads":…,"links":…,"done":true}`), and is idempotent and resumable: it continues after the
  last thread it finished, `--max <threads>` stops early (exit 1, run again to continue),
  `--pace-ms <ms>` pauses between threads, `--restart` walks everything again (changes nothing
  already recorded).
- **Bifrost v2.5.1 (KOBE-600).** The chart's Bifrost moves from v2.2.5 to v2.5.1 (pinned by
  digest). On its first start it migrates its store on the Bifrost PVC (`config.db`): 76 new
  migrations, 17 of them one-way, among them `move_config_json_vk_limits_to_model_configs`, which
  moves virtual-key rate limits onto model-config tiers (the admin API still reports them on the
  key, so the server's sync sees no change). **Back up the PVC before upgrading** (for example scale
  `<release>-bifrost` to 0 and copy `config.db` out with a helper pod) and keep the copy: a rollback
  is that backup with the v2.2.5 image, not a downgrade in place (the server re-pushes providers,
  keys and virtual keys on its next sync, so a restored store converges). No chart setting
  changes; keep `logs_store.enabled: false` and `client.enable_logging: false`, which keep
  v2.5's new `user_email` / `client_ip` log columns empty.
- **Egress access from the conversation (KOBE-602..605).** Migration `0203_egress_access` adds
  `egress_domains.internal` and `egress_requests.scope` / `internal` (existing requests become team
  scope; nothing else changes). Request access is now offered for every block: off-ceiling hosts go
  to the site admins, who can approve from the card. New chart setting `egressProxy.clusterIngress`
  (off by default; see [Same-cluster hosts](#same-cluster-hosts-internal)). Note
  `egressProxy.allowedInternalCidrs` is broader than `clusterIngress`: it lets every allowlisted host
  reach those ranges; consider replacing it. Deploy server, web and egress-proxy together, since an
  older server refuses requests a newer card offers.
- **Restricted projects removed (KOBE-587).** Every workspace member now reads every project of
  the workspace: migration `0202_restricted_removal` makes restricted projects readable by all,
  drops `projects.visibility` and deletes explicit `reader` rows (owners and editors stay).
  Confidential work belongs in a separate workspace or in a member's My files. Before upgrading,
  list what becomes visible with the read-only dry-run
  `KAIJU_BACKUP_DATABASE_URL=<backup role URL> kaiju projects restricted` (add `--json` for a
  machine-readable list; the backup role of [backup and restore](backup-restore.md) has the
  `BYPASSRLS` it needs) and keep the list with your upgrade record.
- **Ed25519 run and server-call tokens (KOBE-521).** The server now signs run tokens and
  server-call tokens with the `model-gateway` Ed25519 key, and the gateway verifies them with the
  public key it already reads (see [Session-token keys](#session-token-keys)); it no longer holds
  the shared secret they used to be derived from, so a compromised gateway cannot mint them. The
  generated Secret `<release>-sandbox-session-keys` gains `trace-span` (a fresh random value) and
  loses `model-gateway`; the ConfigMap is unchanged. Env: the gateway loses
  `KAIJU_SESSION_KEY_MODEL_GATEWAY` and gains `KAIJU_TRACE_SPAN_KEY` (required; it refuses to start
  if `KAIJU_SESSION_KEY_MODEL_GATEWAY` or any `KAIJU_SESSION_SIGNING_KEY_*` is still set); the
  server loses `KAIJU_SESSION_KEY_MODEL_GATEWAY` and gains `KAIJU_TRACE_SPAN_KEY` (optional). With
  `sandbox.sessionKeysSecret`, add a `trace-span` entry (`openssl rand -base64 36`) before
  upgrading (the same applies to a Secret restored from a backup taken before this release:
  without `trace-span` the gateway pod fails with `CreateContainerConfigError`); the old
  `model-gateway` entry can be deleted afterwards. During the rollout old gateway pods and new
  server pods (or the reverse) disagree on the token format, so model calls are refused (401)
  until both Deployments have rolled, and an old gateway pod that restarts mid-rollout cannot
  start because the Secret no longer has `model-gateway`: restart the gateway and the server
  together (`kubectl rollout restart deploy/<release>-server deploy/<release>-model-gateway`
  if one lags) and expect model calls to fail until both are done. HMAC-era `krt1`/`ksc1`
  tokens are refused once the gateway restarts, so also upgrade while no runs are active: a run
  started before the upgrade carries an old run token, and its model calls are refused (401
  `invalid_run_token`) until it ends; the next run gets an EdDSA token. The budget-reservation
  salt changes with the secret, so holds taken in the minutes before the upgrade stop counting
  until they expire. Span ids exported before and after the upgrade no longer link.
- **Ed25519 session tokens (KOBE-513).** Sandbox session tokens are now signed with per-audience
  Ed25519 keys and the proxies hold public keys only (see
  [Session-token keys](#session-token-keys)). The generated Secret gains `<audience>.key` and
  `<audience>.pub` and loses the old per-audience HMAC keys (`model-gateway` and `approval-hmac`
  stay); a ConfigMap `<release>-sandbox-session-verify-keys` is added. With
  `sandbox.sessionKeysSecret`, add the new keys and set `sandbox.sessionVerifyKeysConfigMap`
  before upgrading: the server and the proxies refuse to start without them. There is no
  compatibility window for HS256 tokens, but a running sandbox whose agent has KOBE-522 recovers
  without a restart: its wire reconnect to an upgraded server pod is refused, and the agent
  trades its bootstrap token for new EdDSA tokens. Until then (the proxies and the gateway may
  restart ahead of the server), its model, MCP and egress calls are refused. Sandboxes
  started from an image without KOBE-522 (a pod keeps its image until it restarts) wait for
  their next scheduled re-trade (at most about 13 minutes); when upgrading from such a release,
  upgrade while no runs are active or stop running sandboxes first.
- **Editable gallery agents (KOBE-494, migration `0177_gallery_agent_customized`).** Site admins
  can edit gallery agents in the Site Console (Gallery agents → Edit, the same two-tab creator
  teams use) and publish new versions. The first edit marks an agent **Customized**: upgrades
  then leave it as edited (the seed reports `skipped_customized`) while recording the newer
  repository generation, and the console offers Compare and Reset to repository. The migration
  adds three nullable columns to `site_agents` (no rewrite, no data change); nothing is
  customized until someone edits. Rolling back to an earlier release is safe, but that release's
  seed overwrites customized agents with its own definition when that definition is newer.
- **Skill evals (KOBE-325, migrations `0143_skill_drafts_thread_skill_test_skill_evals_eval_judge_eval_cap` and `0146_skill_evals_rls`).** Members can run
  a skill's eval suite: each case runs in its own short-lived sandbox in the team namespace
  (template and warm pool `kaiju-skill-eval`, claims `e-<thread id>`, PriorityClass and quota
  `kaiju-skill-eval`), beside the member's own sandbox; members' pods keep `teamQuota`
  (`kaiju-team-member-quota`). What the migrations do: new tables and columns, a `slot` column and
  checks on `sandbox_commands` / `sandbox_run_leases` (with a trigger that keeps every command and
  lease on its thread's own sandbox), hold triggers, and a re-validated `sandbox_commands` kind
  check (a full scan of that small table while the upgrade holds its lock). The previous release
  keeps connecting sandboxes, sending commands and leasing runs, and `helm rollback` is safe for
  members' own work. **This upgrade only (and a rollback from it): start skill evals after every
  Kaiju deployment has rolled** (`kubectl rollout status deploy -l
app.kubernetes.io/instance=<release>`; server, model gateway, MCP proxy and egress proxy). Until
  then a previous-release component can break evals, never anything else: its model gateway, MCP
  proxy and egress proxy refuse an eval sandbox's tokens; its server can deliver an eval's stop or
  steer to the member's own sandbox (same member, same team), interrupt an eval's run as lost,
  fail `eval.prepare` / `eval.snapshot`, or, for a few milliseconds, stall its own command
  delivery on an eval's `run.start`. Kaiju does not detect a rollout in progress. Before a
  `helm rollback`, cancel running evals; any eval sandbox left behind deletes itself at its
  shutdown time (the case's wall clock plus 5 minutes).
  **Eval spend and the team eval cap (KOBE-327 / KOBE-326, migrations `0143` (its eval cap part),
  `0147_run_usage_eval_kinds`, `0148_eval_cap_reserve`) have the same wait:** until every model gateway pod runs this
  release, an eval sandbox's calls that reach a previous-release gateway are billed as kind `run`
  and are not held against the team eval cap (budgets still apply), and its judge calls
  (`eval_judge`) are refused, which fails the judged cases. Nothing else changes for members' own
  runs; `helm rollback` keeps the new columns, which the previous release ignores.
- **MCP Apps templates and visibility (KOBE-433 to KOBE-435, migrations `0152_connector_ui_resources`
  to `0156_connector_pin_version`).** Kaiju pins the `ui://` templates connector tools name and a
  tool's `_meta.ui.visibility`; a tool visible only to apps is never offered to or callable by
  agents. The migrations only add a site-wide table and columns. **During the rollout**, any mix
  of old and new pods is safe for app-only tools: a new server refuses them itself; a new MCP
  proxy that gets an allow from a previous-release server (which does not know visibility, and
  may still list such a tool in a run's catalog) checks the connector's own `tools/list` in the
  same session and refuses the call before it reaches the tool. A previous-release MCP proxy
  refuses the new server's template probe; the server then checks tools without templates and
  shows site admins "App templates not checked for changes" (`proxy_outdated`) until the proxy
  has rolled. **A `helm rollback` below this release** puts back a previous-release server and
  proxy together: app-only tools are then offered to and callable by agents again (as before MCP
  Apps), and templates are not checked. The new table and columns are ignored and kept. Before a
  rollback, disable (or remove from teams) every connector whose tools the registry review shows
  as visible to "apps only".
- **MCP Apps in the conversation (KOBE-438, migrations `0157_thread_app_results` and
  `0158_thread_app_results_rls`).** When the model calls a tool that opens an approved app
  template, the MCP proxy reports the upstream's full result to the server (internal port, with
  a signed ticket from the server's allow) and the tool card renders the app from it. The
  migrations add a new team table (RLS, legal-hold guards) and touch no existing table. **During
  the rollout**, any mix of pods is safe: a previous-release proxy ignores the ticket (nothing is
  stored, so those cards show text), and a previous-release server never sends one. Stored
  results count toward the team's storage quota. **A `helm rollback`** leaves the table in
  place, unused; the cards show text.
- **Agents freeze their skill versions (KOBE-318, migrations `0139_agent_skill_manifest` and
  `0140_agent_skill_manifest_backfill`).** A published team agent version now runs the exact team
  skill versions it named at publish, not the newest approved one: approving a newer version
  changes the agent at its next publish (the agent builder says "Skill update available"). A
  publish freezes each named team skill's newest version that can load and leaves out, with a
  warning, one that has none. Every existing team agent version is frozen at the versions it
  resolved to on upgrade day, so nothing changes on upgrade; the Job log says how many
  (`kobe: … team agent versions frozen at … local skill versions`). A skill whose only versions
  were pending review on upgrade day is not frozen: once approved, it reaches the agent at its
  next publish. Catalog skills (Kaiju's included) still follow the team's install; personal and
  gallery agents freeze nothing. A frozen version that is later blocklisted, suspended by a rescan
  or no longer approved is left out of runs with a notice until the agent is published again.
  The backfill holds `team_agent_versions`, `team_skills`, `team_skill_reviews` and
  `team_skill_installs` for its length, so run starts wait meanwhile (about 4 s for 20,000 agent
  versions naming 8 skills each over 40,000 review rows, measured on a dev server). Server pods of
  the previous release can't publish team agents (they answer 500) from the end of the Job until
  Helm replaces them; run starts and reads keep working.
  **Rolling back across this release and Kaiju skills (KOBE-317, migrations 0137–0140) is
  unsupported:** after a `helm rollback` the previous release can't publish team agents and ignores
  the freeze. Take a `kaiju backup` first. To go back, reinstall the previous release and restore
  that backup (changes made after the upgrade are lost).
- **Skill packages (KOBE-310, migration `0131_skill_store`).** Additive: a site-wide
  `skill_hash_checks` table and a nullable `package_storage_key` on the skill version tables, so
  the previous release keeps working and `helm rollback` is safe. After the upgrade the servers check, in the background (at start and every 10 minutes, one replica at a time), each stored skill version against the package contract
  ([skill packages](skill-package.md#identity-one-hash-per-payload)) and logs
  `skills: stored hashes checked against the package contract` with the counts: `aliased` versions
  held `evals/` or `kaiju.skill.yaml` (they share one blocklist identity with their runtime
  payload), `legacy` ones use paths today's rules refuse (they keep running, but can't be
  promoted or exported until re-saved), `unreadable` ones are retried at the next start. Uploads
  from now on refuse such paths (`reserved_path`, `path_conflict`, `unsafe_path`), and a
  package's `evals/` and `kaiju.skill.yaml` no longer reach the sandbox.
- **Skill version numbers (KOBE-308, migrations `0129_skill_semver` and
  `0130_skill_semver_backfill`).** Every team and personal skill version gets a semver: version
  n uploaded before becomes `0.n.0` (with `seq` n), and the Job log says how many
  (`kobe: … skill versions numbered 0.<n>.0`). New uploads take the next minor unless the
  uploader gives a higher number. Team skills set to "Offer to all agents" get the access mode
  `default_on`, the others `available`. No row is removed or renumbered. Server pods of the
  previous release can't store skill uploads once the Job has run (a version without a semver is
  refused), from the end of the Job until Helm replaces them, and for as long as a `helm rollback`
  keeps the previous release running; run starts and reads keep working. A team admin who turns
  "Offer to all agents" on or off on a rolled-back release leaves the access mode behind. Since
  KOBE-316 the access mode is set directly (Team console, a skill's Access selector), and an
  offer written alone reads as On by default; after upgrading again, check that skill's Access.
- **Members' own skill choices (KOBE-316, migration `0136_member_personal_enablements`).**
  Members turn each personal skill on or off per team (`member_skill_enablements` gains
  `personal_skill_id`; no row means on, so nothing changes on upgrade). Team skills get the access
  mode selector in place of "Offer to all agents"; Builders set Available, On by default and
  Hidden, Team admins also Required. Two team switches, "Members may add catalog skills for
  themselves" and "Builders may install catalog skills", are on by default (migration 0135).
- **Personal skill tables (KOBE-307, migration `0128_personal_skills_rename`).** Personal skills
  are no longer named after the Site: `site_skills`, `site_skill_versions` and `site_skill_scans`
  become `personal_skills`, `personal_skill_versions` and `personal_skill_scans`, with their
  constraints and the trigger `personal_skill_versions_immutable`. Everything is renamed in place
  (catalog only: no table is rewritten, no row copied, no audit row changed). Server pods of the
  previous release fail run starts and skill uploads and lists on the renamed tables from the end
  of the migration Job until Helm replaces them, so expect errors for that short window. Queries,
  dashboards or scripts of your own that read `site_skill*` tables must use the new names. A
  backup taken before this release restores only on the release it was taken with
  ([backup and restore](backup-restore.md#limits)).
  **This upgrade cannot be undone with `helm rollback`:** the previous release fails on the
  renamed tables. Take a `kaiju backup` first. To go back, reinstall the previous release and
  restore that backup (changes made after the upgrade are lost).
- **Site names in the database (KOBE-256, migration `0091_site_rename`).** The `install_*` tables
  become `site_*` (`site_settings`, `site_roles`, `site_agents`, …), with their constraints,
  indexes and triggers; the types `install_role` and `install_agent_scope` become `site_role` and
  `site_agent_scope`, `threads.install_agent_id` becomes `site_agent_id`, and the functions
  `break_glass_is_install_admin` and `kobe_install_limits_guard` become `break_glass_is_site_admin`
  and `kobe_site_limits_guard`. Everything is renamed in place (catalog only: no table is
  rewritten, no row copied). The site's budget alerts and the break-glass notifications to site
  admins switch to the stored names `site` and `site_admin`; runs stopped by the site budget
  before the upgrade keep `install` as their stop scope. Server, scheduler and gateway pods of the
  previous release fail on the renamed tables from the end of the migration Job until Helm
  replaces them, so expect errors for that short window; so does a `kaiju` CLI of the previous
  release: use the CLI of the release you run. Queries, dashboards or scripts of your own that read
  `install_*` tables must use the new names. A backup taken before this release restores only on
  the release it was taken with ([backup and restore](backup-restore.md#limits)).
  **This upgrade cannot be undone with `helm rollback`:** the previous release fails on the
  renamed tables. Take a `kaiju backup` first. To go back, reinstall the previous release and
  restore that backup (changes made after the upgrade are lost).
  SIEM: new `policy.rule.*`, `models.budget.*` and `run.budget_stopped` audit events say
  `scope: "site"` (rows recorded before keep `"install"`); update rules that match `"install"`.
  Bifrost: the model-gateway sync renames the customer `kobe-install` to `kobe-site` in place
  (teams and virtual keys stay; KOBE-265), first removing an empty `kobe-site` an earlier build
  of this release may have created.
- **One gallery agent, Kaiju (KOBE-254).** The gallery now holds one general-purpose agent, Kaiju
  (key `kaiju`), preselected for new chats. It pins no model, narrows no tool and asks for every
  connector the team enables (`connectors: all`): team policy, the approval floor, connector
  exposure and drift, and each person's own connector accounts still decide. At its first start
  the server archives the five earlier gallery agents (Assistant, Code Helper, Data Analyst,
  Document Drafter, Researcher), audited as `agent.archived` by the system. Nothing is deleted:
  their threads stay readable and team forks keep working, but no new thread can start on them,
  and a restart does not bring them back. They are archived only once Kaiju is seeded and
  published; if that fails, the five stay until a later start succeeds. After upgrading:
  - **Schedules** on the five stop: each occurrence is skipped (`agent_unavailable`). Kaiju is not
    put in their place automatically, because it can use more tools and connectors than the agent
    the schedule was made with. Their owners re-create them on Kaiju (or another agent) themselves.
  - **Team suspensions** of the five do not carry over to Kaiju, which is a new agent. A team admin
    who suspended one of them should review Kaiju in the team's agent inventory and suspend it
    there if the team should not use it.
  - **Rolling back** to an older release restores the five and archives Kaiju; the older release
    cannot read Kaiju's versions or any agent using `connectors: all`.
- **One approval floor (migration `0024_approval_floor_unify`).** The minimum approval mode is
  site-wide only (spec D6), stored as `site_settings['policy.approval_floor']`. The older key
  `policy.approval_mode_floor` is folded into it (the stricter value wins), and team floors
  (`teams.settings.approval_mode_floor`) are removed. Each team whose floor was stricter than
  `auto` is named in a notice (`kobe: dropped team approval floor <mode> of team <id>`): such a
  team is looser after the upgrade. Restore its strictness with team ask rules (an `ask` rule on
  `*` asks for every tool, like `ask-all`).
- **Approval key (KOBE-37).** Tool-call approvals are signed with `KAIJU_APPROVAL_KEY`, which the
  chart generates as `approval-hmac` in the sandbox session-keys Secret. If you pre-create that
  Secret (`sandbox.sessionKeysSecret`), add an `approval-hmac` key (at least 32 random characters).
  Without it the server starts, logs `KAIJU_APPROVAL_KEY is not set`, and denies every tool call
  that needs approval. See [approvals](approvals.md).

- **Model gateway (KOBE-40).** Sandboxes now reach models through the new `model-gateway` shim
  (image `kaiju-model-gateway`), and `sandbox.modelGatewayAccess` defaults to `true`. Bifrost moves
  to v2.2.5 (pinned by digest), gets a 1 Gi PVC by default (`bifrost.persistence.enabled`), a
  `Recreate` strategy, a config file and its admin password; only the shim and the server may reach
  it. Existing Bifrost state is replaced by Kaiju's on the first sync. Sandboxes pick up the shim's
  address when their pods are next created (hibernate/wake or restart).

- **Retention indexes (KOBE-18, migration `*_retention_rls`).** Two indexes are added with a
  plain `CREATE INDEX` (migrations run in one transaction), which blocks writes to `threads` and
  `thread_entries` while it scans them. On a large site, build them first, outside the upgrade,
  then upgrade (the migration skips existing indexes):

  ```sql
  CREATE INDEX CONCURRENTLY IF NOT EXISTS threads_retention_idx
    ON threads (team_id, last_activity_at) WHERE deleted_at IS NULL;
  CREATE INDEX CONCURRENTLY IF NOT EXISTS thread_entries_blob_ref_idx
    ON thread_entries (team_id, blob_ref) WHERE blob_ref IS NOT NULL;
  ```

  A `CONCURRENTLY` build that fails or is cancelled leaves an **INVALID** index behind, and
  `IF NOT EXISTS` would then skip it, leaving the upgrade without a usable index. Before upgrading,
  check and drop any such leftover (then build it again, or let the migration build it):

  ```sql
  SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
   WHERE NOT i.indisvalid
     AND c.relname IN ('threads_retention_idx', 'thread_entries_blob_ref_idx');
  DROP INDEX CONCURRENTLY IF EXISTS threads_retention_idx;        -- only if listed above
  DROP INDEX CONCURRENTLY IF EXISTS thread_entries_blob_ref_idx;  -- only if listed above
  ```

- **Schedule fire index (KOBE-172, migration `*_schedules_rls`).** A unique index on `events` is
  added with a plain `CREATE UNIQUE INDEX` (migrations run in one transaction), which blocks writes
  to `events` while it scans. On a large site, build it first, then upgrade (the migration skips
  an existing index):

  ```sql
  CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS events_schedule_fire_uniq
    ON events (team_id, (lower(ref->>'schedule_id')), due_at) WHERE kind = 'schedule.fire';
  ```

  As above, a failed `CONCURRENTLY` build leaves an INVALID index: check `pg_index.indisvalid` for
  `events_schedule_fire_uniq` and `DROP INDEX CONCURRENTLY IF EXISTS` it before upgrading.

- **Memory replay index (KOBE-229, migration `*_memory_versions_tool_call_idx`).** An index on
  `memory_doc_versions` is added with a plain `CREATE INDEX`, which blocks new memory writes while
  it scans that table (one small row per memory write, so usually brief). On a large site, build it
  first, then upgrade (the migration skips an existing index):

  ```sql
  CREATE INDEX CONCURRENTLY IF NOT EXISTS memory_doc_versions_tool_call_idx
    ON memory_doc_versions (team_id, run_id, tool_call_id)
    WHERE run_id IS NOT NULL AND tool_call_id IS NOT NULL;
  ```

  As above, check `pg_index.indisvalid` for `memory_doc_versions_tool_call_idx` and
  `DROP INDEX CONCURRENTLY IF EXISTS` an invalid leftover before upgrading.

- **Scheduler indexes (KOBE-252, migration `*_events_schedule_latest`).** On a large site, run
  this before upgrading (the migration then skips what exists):

  ```sql
  ALTER TABLE events ADD COLUMN IF NOT EXISTS schedule_id uuid;
  CREATE INDEX CONCURRENTLY IF NOT EXISTS events_schedule_latest_idx
    ON events (team_id, schedule_id, created_at DESC)
    WHERE kind IN ('schedule.fire', 'schedule.skip');
  CREATE INDEX CONCURRENTLY IF NOT EXISTS runs_schedule_live_idx
    ON runs (team_id, thread_id)
    WHERE trigger = 'schedule' AND status IN ('queued', 'running', 'waiting_approval');
  ```

  Without it, the upgrade builds both indexes with a plain `CREATE INDEX` inside the migration's
  single transaction. That transaction has already altered `events` (a new column and a
  `NOT VALID` check), which takes an ACCESS EXCLUSIVE lock held until commit, so **reads and
  writes of `events`** wait for the whole `events` index build, and writes to `runs` wait for the
  `runs` build. The previous release keeps serving during the upgrade, so the site stalls that long.

  As above, check `pg_index.indisvalid` for both indexes and `DROP INDEX CONCURRENTLY IF EXISTS`
  an invalid leftover before upgrading.

  A later migration (`*_runs_live_idx`, KOBE-1089) builds `runs_live_idx` concurrently and then
  drops `runs_schedule_live_idx` concurrently: the new index of all live runs serves the same reads.

- **Skill usage index (KOBE-297, migrations `*_skills_reach` and `*_runs_skill_uses_idx`).** The
  first adds three columns (catalog-only), but its ACCESS EXCLUSIVE lock on `runs` is held until
  the upgrade commits, so while the second builds `runs_skill_uses_idx` with a plain
  `CREATE INDEX`, **reads and writes of `runs`** wait. The index can't be built beforehand (its
  column is new in this release); the build is one sequential read of `runs` and the index starts
  empty. On a large site, upgrade in a quiet window. A later re-run (or a failed build) can use:

  ```sql
  CREATE INDEX CONCURRENTLY IF NOT EXISTS runs_skill_uses_idx
    ON runs (team_id, created_at) WHERE jsonb_array_length(skills_used) > 0;
  ```

  As above, check `pg_index.indisvalid` for `runs_skill_uses_idx` and `DROP INDEX CONCURRENTLY IF
EXISTS` an invalid leftover.

- **Archived threads index (KOBE-220, migrations `*_thread_project_moves` and
  `*_thread_project_moves_checks`).** The first adds `threads.project_moves` (catalog-only), but
  its ACCESS EXCLUSIVE lock on `threads` is held until the upgrade commits, so while the second
  builds `threads_owner_archived_idx` with a plain `CREATE INDEX`, **reads and writes of
  `threads`** wait (its CHECK is `NOT VALID`: no scan). The index's columns already exist, so on a
  large site build it first, then upgrade (the migration skips an existing index):

  ```sql
  CREATE INDEX CONCURRENTLY IF NOT EXISTS threads_owner_archived_idx
    ON threads (team_id, owner_user_id, archived_at DESC NULLS LAST, id DESC NULLS LAST)
    WHERE archived_at IS NOT NULL AND deleted_at IS NULL;
  ```

  As above, check `pg_index.indisvalid` for `threads_owner_archived_idx` and
  `DROP INDEX CONCURRENTLY IF EXISTS` an invalid leftover before upgrading.

- **Shared with me index (KOBE-221, migrations `*_thread_share_team` and
  `*_thread_share_team_checks`).** The first adds `threads.shared_to_team` (catalog-only), but its
  ACCESS EXCLUSIVE lock on `threads` is held until the upgrade commits, so while the second builds
  `threads_team_shared_idx` with a plain `CREATE INDEX`, **reads and writes of `threads`** wait
  (its CHECK is `NOT VALID`: no scan). The index can't be built beforehand (its column is new in
  this release); the build is one sequential read of `threads` and the index starts empty. On a
  large site, upgrade in a quiet window. A later re-run (or a failed build) can use:

  ```sql
  CREATE INDEX CONCURRENTLY IF NOT EXISTS threads_team_shared_idx
    ON threads (team_id, last_activity_at DESC, id DESC)
    WHERE shared_to_team AND deleted_at IS NULL;
  ```

  As above, check `pg_index.indisvalid` for `threads_team_shared_idx` and
  `DROP INDEX CONCURRENTLY IF EXISTS` an invalid leftover.

- **Thread folders index (KOBE-534, migrations `*_thread_folders` and `*_thread_folders_rls`).**
  The first adds `threads.folder_id` (catalog-only), but its ACCESS EXCLUSIVE lock on `threads` is
  held until the upgrade commits, so while the second validates `threads_folder_fk` and builds
  `threads_folder_idx` with a plain `CREATE INDEX IF NOT EXISTS`, **reads and writes of `threads`**
  wait (its CHECK is `NOT VALID`: no scan). The column is new in this release, so the index can't
  be built before the first upgrade; each step is one sequential read of `threads` and the index
  starts empty. On a large site, upgrade in a quiet window. A later re-run (or a failed build) can
  build it CONCURRENTLY first, and the migration then skips it:

  ```sql
  CREATE INDEX CONCURRENTLY IF NOT EXISTS threads_folder_idx
    ON threads (team_id, folder_id, last_activity_at DESC, id DESC)
    WHERE folder_id IS NOT NULL AND deleted_at IS NULL;
  ```

  As above, check `pg_index.indisvalid` for `threads_folder_idx` and
  `DROP INDEX CONCURRENTLY IF EXISTS` an invalid leftover.

- **Dormant-volume reclaim (KOBE-733, off by default).** `sandbox.hibernation.reclaim.enabled:
true` lets the hibernation sweep delete a sandbox hibernated for `dormantDays` (default 30) with
  its claim and workspace volume, freeing the team's PVC and storage quota and the Longhorn replica.
  Only a volume proven covered by its object-store copy is reclaimed. The proof comes from the
  agent's shutdown when the sandbox hibernates: after every Pi, tool process and kernel has stopped,
  the agent pushes, re-scans, and only when nothing is local-only calls `POST flushed` on the sync
  API with its last wire connection; the server records it only if that connection is the one the
  hibernation closed and no upload is reserved. Any later upload or manifest change, and any wake,
  clears it; no proof (a killed pod, a failed push, an older sandbox image) keeps the volume. Local
  only, and so blocking: symlinks, special files, names the sync refuses, files over
  `sandbox.workspaceSync.maxFileSize`, unreadable files. Not restored by design: `.venv`,
  `node_modules`, `__pycache__`, empty folders and `.kaiju/` (Pi sessions, rebuilt from Postgres).
  The proof also needs a quiet sandbox: no kill or reclaim failed during the agent's life, and
  `/proc` shows no process but the agent's own; agents without Pi identities never send it, and the
  server refuses one that does not say it runs them. Each proof is audited (`sandbox.volume_proof`,
  accepted or refused). The reaper also refuses content marked lost in storage, waiting commands and
  legal holds; a wake that comes while the old PVC is still terminating waits for it (≤ 60 s). Of
  file modes only the executable bit is restored. There is no k3d end-to-end test of
  wake-after-reclaim yet. Files downloaded or changed since the last check are re-hashed inside the
  15 s shutdown flush; beyond a few GB of such files the proof times out and the volume is simply
  kept. Needs
  `sandbox.workspaceSync.enabled` and `s3.*` (otherwise the server logs a warning and reclaims
  nothing). Each reclaim is audited as `sandbox.volume_reclaimed`. The server needs `get` on
  `resourcequotas` in team namespaces (chart RBAC) to report a full quota.
- **Retention job (KOBE-18).** One server replica at a time runs the nightly retention pass under
  a session-level advisory lock, so the server needs a direct (or session-mode pooled) Postgres
  connection; transaction-mode poolers break session locks. `KAIJU_RETENTION_HOUR_UTC` (0-23,
  default 3) sets the hour.
- **Retention sweeps (KOBE-741).** The nightly pass also deletes rows of tables that would
  otherwise grow for ever, each past its own period (chart `retention.sweeps`; `enabled: false`
  keeps a table for ever):

  | Value                                | Default   | What goes                                                                                                                                             |
  | ------------------------------------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `retention.sweeps.events`            | 30 days   | Processed and failed events (schedule fires and skips, egress blocks); never pending work, a scheduled event or a schedule's latest fire/skip         |
  | `retention.sweeps.readNotifications` | 180 days  | Notifications read that long ago; unread ones stay                                                                                                    |
  | `retention.sweeps.runUsage`          | 13 months | Model usage rows (one per model call; the Usage pages read them, so they show at most this far back); budgets count the daily rollups, which are kept |
  | `retention.sweeps.evalHistory`       | 12 months | Finished agent evals, except each agent's latest and those that published a version                                                                   |

  Ranges: events 2-3650 days, notifications 1-3650 days, usage 4-120 months (the usage ledger
  refuses deletes of rows younger than 90 days whatever is set), evals 1-120 months. Rows of a
  member under a legal hold are kept (events, which name no member, are all kept while any hold is
  active in the team). Each team is swept in batches of 1000 rows, at most 50 batches per table per
  night; a large backlog after an upgrade clears over several nights. Every batch is audited
  (`retention.table_swept`, counts only). The audit log is never swept: plan its growth (about one
  row per audited action) with your Postgres storage. Conversations are not affected: their
  history is in `thread_entries`, kept by the team's retention period. Migration
  `*_retention_sweep_indexes` builds two partial indexes concurrently (no write lock) for the
  sweeps.

## Backup and restore

`kaiju backup` / `kaiju restore` cover Postgres and an S3 object manifest; see
[backup-restore.md](backup-restore.md). Keep copies of the Secrets you create above (and every
Secret the chart generates, listed in [backup-restore.md](backup-restore.md#secrets)) in your secret
store: backups never contain them. Losing the envelope key makes every stored credential unreadable;
losing the model keys Secret makes every model provider key unreadable.

To recover a site from a backup (full steps in
[backup-restore.md](backup-restore.md#restore-onto-a-fresh-cluster)):

1. Recreate every Secret of the [Secrets table](backup-restore.md#secrets) from your secret store
   under new names.
2. Install the Kaiju version the backup was taken with, pointing each one's values key
   (`auth.existingSecret`, `envelope.keySecret`, `bifrost.keysSecret`, ...) at it, with the same public URL and the same bucket (or a copy). **Skip
   first-run setup** ([First run](#first-run-to-the-first-chat)): the restore refuses a site with
   users. The server's start seeds the gallery agents; the restore replaces those.
3. Stop the writers: `kubectl -n kaiju scale deploy/kaiju-server deploy/kaiju-scheduler --replicas=0`.
4. Run `kaiju restore --from <backup>` as the owner role (`KAIJU_DB_MIGRATE_URL`), and check the
   printed fingerprint against the one recorded at backup time.
5. If the backup is older than the bucket or the cluster, set `retention.paused: true` first; then
   scale back up. Users sign in again.

## Local development cluster

`scripts/dev-cluster.sh` creates a k3d cluster with gVisor and the agent-sandbox controller
(it works against a local or remote Docker engine, e.g. `DOCKER_HOST=ssh://user@host`).
