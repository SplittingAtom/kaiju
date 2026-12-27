#!/usr/bin/env bash
# Installs gVisor on one k3s node and registers it with k3s' containerd (run as root on EVERY node,
# one node at a time). Then, once per cluster: `kubectl apply -f charts/kaiju/runtimeclass-gvisor.yaml`.
# Idempotent. Restarting k3s does not stop running pods.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "run as root (sudo $0)" >&2; exit 1; fi

# Pinned so every node runs the same gVisor; bump deliberately (also in scripts/dev-cluster.sh).
RUNSC_VERSION="${RUNSC_VERSION:-20261123.2}"
DROPIN_DIR=/var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.d
SERVICE=k3s
systemctl list-unit-files k3s-agent.service >/dev/null 2>&1 && systemctl is-enabled -q k3s-agent && SERVICE=k3s-agent

# The apt repository only carries the newest release, so a pinned version comes from the release
# tarball instead. Releases ship only gvisor.tar.zstd (+ .sha512): runsc is a launcher that needs
# gvisor-bin/ next to it, and the shim (containerd task API v3) needs containerd >= 2.0 (k3s >= 1.34).
# runsc runs with --oci-seccomp on by default; nothing to configure here.
BIN_DIR="${BIN_DIR:-/usr/bin}"
case "$(uname -m)" in x86_64|aarch64) arch=$(uname -m) ;; *) echo "unsupported architecture $(uname -m)" >&2; exit 1 ;; esac
base="https://storage.googleapis.com/gvisor/releases/release/${RUNSC_VERSION}/${arch}"

if [[ "$("$BIN_DIR/runsc" --version 2>/dev/null | head -1)" == "runsc version release-${RUNSC_VERSION}" && -d "$BIN_DIR/gvisor-bin" && -x "$BIN_DIR/containerd-shim-runsc-v1" ]]; then
  echo "ok: runsc ${RUNSC_VERSION} already installed"
else
  echo "==> installing runsc ${RUNSC_VERSION} from the release tarball"
  command -v zstd >/dev/null || DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y -qq zstd
  work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
  curl -fsSL --retry 5 --retry-all-errors -o "$work/gvisor.tar.zstd" "$base/gvisor.tar.zstd"
  curl -fsSL --retry 5 --retry-all-errors -o "$work/gvisor.tar.zstd.sha512" "$base/gvisor.tar.zstd.sha512"
  (cd "$work" && sha512sum -c gvisor.tar.zstd.sha512 >/dev/null) || { echo "gVisor checksum mismatch" >&2; exit 1; }
  mkdir "$work/x"
  zstd -dc "$work/gvisor.tar.zstd" | tar -x -C "$work/x"
  # Files are replaced via rename so running sandboxes keep their old binary until restarted.
  rm -rf "$BIN_DIR/gvisor-bin.new"; cp -a "$work/x/gvisor-bin" "$BIN_DIR/gvisor-bin.new"
  install -m 0755 "$work/x/runsc" "$BIN_DIR/runsc.new"
  install -m 0755 "$work/x/containerd-shim-runsc-v1" "$BIN_DIR/containerd-shim-runsc-v1.new"
  rm -rf "$BIN_DIR/gvisor-bin"; mv "$BIN_DIR/gvisor-bin.new" "$BIN_DIR/gvisor-bin"
  mv "$BIN_DIR/runsc.new" "$BIN_DIR/runsc"
  mv "$BIN_DIR/containerd-shim-runsc-v1.new" "$BIN_DIR/containerd-shim-runsc-v1"
fi
"$BIN_DIR/runsc" --version | head -1

echo "==> registering the runsc runtime with k3s containerd (drop-in, k3s config untouched)"
mkdir -p "$DROPIN_DIR"
desired=$'[plugins.\'io.containerd.cri.v1.runtime\'.containerd.runtimes.runsc]\n  runtime_type = "io.containerd.runsc.v1"'
# (Pipelines into `grep -q` are avoided throughout: pipefail + SIGPIPE gives false failures.)
cri_info() { k3s crictl info 2>/dev/null || true; }
if [[ "$(cat "$DROPIN_DIR/10-gvisor.toml" 2>/dev/null)" == "$desired" ]] && grep -q runsc <<<"$(cri_info)"; then
  echo "ok: runsc runtime already registered on $(hostname); no restart needed"
  exit 0
fi
printf '%s\n' "$desired" > "$DROPIN_DIR/10-gvisor.toml"

echo "==> restarting $SERVICE"
systemctl restart "$SERVICE"
for _ in $(seq 1 30); do systemctl is-active -q "$SERVICE" && break; sleep 2; done
grep -q runsc <<<"$(cri_info)" && echo "ok: runsc runtime registered on $(hostname)" || {
  echo "runsc not visible in containerd config; check: journalctl -u $SERVICE" >&2; exit 1; }
