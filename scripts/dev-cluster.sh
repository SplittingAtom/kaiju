#!/usr/bin/env bash
# Creates a local k3d cluster that meets Kaiju's prerequisites: gVisor (RuntimeClass "gvisor",
# handler runsc) and the agent-sandbox controller. Used by the dev loop and CI e2e.
# Works with a local or remote Docker engine (DOCKER_HOST=ssh://...): binaries are copied into the
# node containers rather than bind-mounted.
#   NO_GVISOR=1 creates the cluster without gVisor (to prove the chart refuses to install).
#   KAIJU_DOCKERHUB_MIRROR=http://host:port makes the nodes pull docker.io images through that
#   pull-through cache (self-hosted CI: ci/runners/dockerhub-mirror.yaml); an https:// URL names a
#   public mirror (GitHub-hosted CI: https://mirror.gcr.io); unset, they pull from Docker Hub.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=lib/retry.sh
source scripts/lib/retry.sh

CLUSTER="${KAIJU_CLUSTER:-kaiju}"
K3S_IMAGE="${K3S_IMAGE:-rancher/k3s:v1.34.6-k3s1}"
# Single node by default (k3d nodes are inotify-hungry); set KAIJU_AGENTS=1 to add an agent.
AGENTS="${KAIJU_AGENTS:-0}"
# Local registry for Tilt (discovered via the local-registry-hosting ConfigMap k3d creates).
REGISTRY_PORT="${KAIJU_REGISTRY_PORT:-5005}"
GVISOR_RELEASE="${GVISOR_RELEASE:-20261123.2}"
K3D="${K3D:-k3d}"
KUBECTL="${KUBECTL:-kubectl}"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/kaiju/gvisor-${GVISOR_RELEASE}"
# Downloads retry transient failures (a 502 from the release host must not fail a CI run).
CURL=(curl -fsSL --retry 5 --retry-all-errors --retry-delay 3 --connect-timeout 20)

fetch_gvisor() { # arch: x86_64 | aarch64 — releases ship only a checksummed gvisor.tar.zstd
  local arch="$1" dir="$CACHE/$1" base="https://storage.googleapis.com/gvisor/releases/release/${GVISOR_RELEASE}/$1"
  if [[ ! -x "$dir/runsc" || ! -x "$dir/containerd-shim-runsc-v1" || ! -d "$dir/gvisor-bin" ]]; then
    # Explicit `|| return`: errexit does not apply inside command substitution on bash 3.2 (macOS).
    mkdir -p "$dir" || return 1
    "${CURL[@]}" -o "$dir/gvisor.tar.zstd" "$base/gvisor.tar.zstd" || return 1
    "${CURL[@]}" -o "$dir/gvisor.tar.zstd.sha512" "$base/gvisor.tar.zstd.sha512" || return 1
    (cd "$dir" && { sha512sum -c gvisor.tar.zstd.sha512 2>/dev/null || shasum -a 512 -c gvisor.tar.zstd.sha512; } >/dev/null) || return 1
    # runsc needs its gvisor-bin/ sidecars next to it (sentry, gofer, ...).
    # (needs zstd; the release no longer ships a bzip2 tarball.)
    command -v zstd >/dev/null || { echo "zstd is required to unpack the gVisor release" >&2; return 1; }
    zstd -dc "$dir/gvisor.tar.zstd" | tar -x -C "$dir" || return 1
    rm -f "$dir/gvisor.tar.zstd"
  fi
  echo "$dir"
}

# k3s nodes are inotify-hungry; low host limits make containerd's CRI plugin fail on restart
# ("too many open files"). The limit is host-wide, so read it through a throwaway container.
inotify=$(docker run --rm busybox:1.37 cat /proc/sys/fs/inotify/max_user_instances 2>/dev/null || echo 0)
if [[ "$inotify" =~ ^[0-9]+$ && "$inotify" -lt 512 ]]; then
  echo "warning: docker host fs.inotify.max_user_instances=${inotify}; k3d needs >= 512" >&2
  echo "         (on the docker host: sudo sysctl -w fs.inotify.max_user_instances=512)" >&2
fi

# The k3s nodes resolve names with their own cluster DNS, so a mirror named by a Service of the
# outer cluster is resolved here and handed to containerd as an address. containerd still falls
# back to Docker Hub when the mirror fails, so a bad mirror slows pulls but breaks nothing.
registry_args=()
if [[ "${KAIJU_DOCKERHUB_MIRROR:-}" == https://* ]]; then
  # A public mirror: the nodes resolve it themselves (containerd still tries Docker Hub last).
  registries=$(mktemp)
  printf 'mirrors:\n  docker.io:\n    endpoint:\n      - "%s"\n' "${KAIJU_DOCKERHUB_MIRROR%/}" >"$registries"
  registry_args=(--registry-config "$registries")
  echo "==> docker.io pulls in the cluster try ${KAIJU_DOCKERHUB_MIRROR} first"
elif [[ -n "${KAIJU_DOCKERHUB_MIRROR:-}" ]]; then
  mirror="${KAIJU_DOCKERHUB_MIRROR#*://}"
  mirror="${mirror%%/*}"
  mirror_ip=$(getent hosts "${mirror%:*}" 2>/dev/null | awk '{ print $1; exit }' || true)
  if [[ -n "$mirror_ip" ]]; then
    registries=$(mktemp)
    printf 'mirrors:\n  docker.io:\n    endpoint:\n      - "http://%s:%s"\n' "$mirror_ip" "${mirror##*:}" >"$registries"
    registry_args=(--registry-config "$registries")
    echo "==> docker.io pulls in the cluster go through ${mirror} (${mirror_ip})"
  else
    echo "warning: KAIJU_DOCKERHUB_MIRROR host ${mirror%:*} does not resolve; pulling from Docker Hub" >&2
  fi
fi

if "$K3D" cluster get "$CLUSTER" >/dev/null 2>&1; then
  echo "==> k3d cluster '${CLUSTER}' exists; reusing it"
  running=$(docker ps --format '{{.Names}}')
  grep -qx "${CLUSTER}-registry" <<<"$running" \
    || echo "warning: no local registry ${CLUSTER}-registry (cluster predates it); Tilt needs it — recreate with: k3d cluster delete ${CLUSTER}" >&2
else
  echo "==> creating k3d cluster '${CLUSTER}' (${K3S_IMAGE})"
  # A failed create leaves a half-made cluster (and its registry): remove both before the next try.
  create_cluster() {
    "$K3D" cluster create "$CLUSTER" --image "$K3S_IMAGE" --agents "$AGENTS" --wait \
      --registry-create "${CLUSTER}-registry:127.0.0.1:${REGISTRY_PORT}" \
      ${registry_args[@]+"${registry_args[@]}"} \
      --k3s-arg "--disable=metrics-server@server:*" >/dev/null && return 0
    "$K3D" cluster delete "$CLUSTER" >/dev/null 2>&1 || true
    docker rm -f "${CLUSTER}-registry" >/dev/null 2>&1 || true
    return 1
  }
  retry 3 10 create_cluster
fi
"$K3D" kubeconfig merge "$CLUSTER" --kubeconfig-switch-context >/dev/null

k3d_nodes() {
  for role in server agent; do
    docker ps --filter "label=k3d.cluster=${CLUSTER}" --filter "label=k3d.role=${role}" --format '{{.Names}}'
  done
}

has_gvisor() {
  docker exec "$1" sh -c 'test -x /bin/runsc && test -d /bin/gvisor-bin &&
    test -f /var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.d/10-gvisor.toml'
}

install_gvisor() { # node...
  local dropin node arch dir
  dropin=$(mktemp)
  printf '%s\n' "[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runsc]" '  runtime_type = "io.containerd.runsc.v1"' >"$dropin"
  for node in "$@"; do
    arch=$(docker exec "$node" uname -m)
    dir=$(fetch_gvisor "$arch") || { echo "failed to fetch gVisor ${GVISOR_RELEASE} for ${arch}" >&2; exit 1; }
    docker cp "$dir/runsc" "$node:/bin/runsc"
    docker cp "$dir/containerd-shim-runsc-v1" "$node:/bin/containerd-shim-runsc-v1"
    docker exec "$node" mkdir -p /bin/gvisor-bin
    docker cp "$dir/gvisor-bin/." "$node:/bin/gvisor-bin/"
    docker exec "$node" mkdir -p /var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.d
    docker cp "$dropin" "$node:/var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.d/10-gvisor.toml"
  done
  rm -f "$dropin"
  # KOBE-980: Docker sometimes misses a node's exit event ("tried to kill container, but did not
  # receive an exit event"); restarting again (or starting the stopped node) recovers.
  retry 3 10 docker restart "$@" >/dev/null
  echo "==> waiting for nodes after restart"
  for _ in $(seq 1 60); do $KUBECTL get nodes >/dev/null 2>&1 && break; sleep 2; done
  $KUBECTL wait --for=condition=Ready nodes --all --timeout=300s >/dev/null
}

if [[ "${NO_GVISOR:-0}" != "1" ]]; then
  missing=()
  while IFS= read -r node; do
    [[ -n "$node" ]] && ! has_gvisor "$node" && missing+=("$node")
  done < <(k3d_nodes)
  if [[ ${#missing[@]} -gt 0 ]]; then
    echo "==> installing gVisor ${GVISOR_RELEASE} into ${missing[*]}"
    install_gvisor "${missing[@]}"
  else
    echo "==> gVisor already installed on every node"
  fi
  $KUBECTL apply -f charts/kaiju/runtimeclass-gvisor.yaml >/dev/null

  echo "==> smoke-testing gVisor"
  # A fresh cluster creates the default service account a few seconds after the API answers;
  # a pod created before that is refused (serviceaccount "default" not found).
  for _ in $(seq 60); do $KUBECTL get serviceaccount default >/dev/null 2>&1 && break; sleep 1; done
  smoke="gvisor-smoke-$RANDOM"
  $KUBECTL run "$smoke" --image=busybox:1.37 --restart=Never \
    --overrides='{"spec":{"runtimeClassName":"gvisor"}}' -- dmesg >/dev/null
  $KUBECTL wait --for=jsonpath='{.status.phase}'=Succeeded "pod/$smoke" --timeout=120s >/dev/null
  # Capture first: `kubectl logs | grep -q` can SIGPIPE kubectl and trip pipefail.
  smoke_log=$($KUBECTL logs "$smoke")
  if grep -q "Starting gVisor" <<<"$smoke_log"; then echo "ok: pods run under gVisor"; else
    echo "gVisor smoke test failed" >&2; echo "$smoke_log" >&2; exit 1; fi
  $KUBECTL delete pod "$smoke" --wait=false >/dev/null
fi

log=$(mktemp)
if KUBECTL="$KUBECTL" scripts/install-agent-sandbox.sh >"$log" 2>&1; then echo "ok: agent-sandbox controller ready"; else
  cat "$log" >&2; rm -f "$log"; exit 1; fi
rm -f "$log"
echo "Cluster '${CLUSTER}' is ready (context k3d-${CLUSTER})."
